"""Multi-sheet Excel + embedded image parser outputting layout-preserved Markdown chunks.

Strict rules followed:
- NEVER uses `pandas.read_excel()`.
- Uses `openpyxl` with full merged-cell unmerging (propagating top-left values across merged ranges)
  and optional `docling` integration if installed.
- Extracts embedded Excel images (`sheet._images`) and standalone images into `./uploads/images/`,
  runs PaddleOCR (or a configured OpenAI-compatible Vision model endpoint), and appends OCR text
  to that sheet's context.
- Processes one sheet at a time and chunks sheets with >50 data rows while keeping detected
  header rows attached to every chunk.
"""
from __future__ import annotations

import base64
import hashlib
import io
import logging
import os
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, List, Optional, Sequence, Tuple

import openpyxl
from openpyxl.worksheet.worksheet import Worksheet
from PIL import Image

logger = logging.getLogger(__name__)

DEFAULT_MAX_ROWS_PER_CHUNK = 50
DEFAULT_IMAGE_UPLOAD_DIR = Path("./uploads/images")
IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tiff"}

_HEADER_SIGNAL_RE = re.compile(
    r"(item|desc|product|commodity|goods|mark|marka|ctn|carton|qty|quantity|pcs|unit|uqc|"
    r"weight|gross|net|g\.?w\.?|n\.?w\.?|cbm|vol|volume|price|rate|amount|hsn|hs\s*code|receipt|date|model|material|"
    r"品名|商品|货物|唛头|箱数|件数|数量|单位|毛重|净重|体积|单价|金额|型号|材质)",
    re.IGNORECASE,
)


@dataclass
class SheetChunk:
    """One self-contained Markdown chunk of a worksheet (with headers + OCR context attached)."""

    source_file: str
    sheet_name: str
    chunk_index: int
    total_chunks: int
    header_row_indices: List[int]
    row_start: int
    row_end: int
    markdown: str
    image_paths: List[str] = field(default_factory=list)
    ocr_text: str = ""


@dataclass
class ParsedSheet:
    """All chunks, extracted images, OCR text, and full raw Markdown snapshot for one sheet."""

    source_file: str
    sheet_name: str
    chunks: List[SheetChunk]
    raw_markdown_snapshot: str
    image_paths: List[str] = field(default_factory=list)
    ocr_text: str = ""


def _clean_cell(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).replace("\r\n", " ").replace("\n", " ").replace("\r", " ")
    text = re.sub(r"\s+", " ", text).strip()
    return text.replace("|", "/")


def _unmerge_and_materialize_grid(sheet: Worksheet, max_cols: int = 40) -> List[List[str]]:
    """Unmerge all merged cell ranges in memory and propagate the top-left value across the span."""
    merged_ranges = list(sheet.merged_cells.ranges)
    for cell_range in merged_ranges:
        min_col, min_row, max_col, max_row = cell_range.bounds
        top_left_val = sheet.cell(row=min_row, column=min_col).value
        sheet.unmerge_cells(str(cell_range))
        for r in range(min_row, max_row + 1):
            for c in range(min_col, min(max_col, max_cols) + 1):
                sheet.cell(row=r, column=c).value = top_left_val

    eff_max_col = min(sheet.max_column or 0, max_cols)
    grid: List[List[str]] = []
    for r in range(1, (sheet.max_row or 0) + 1):
        row_vals = [_clean_cell(sheet.cell(row=r, column=c).value) for c in range(1, eff_max_col + 1)]
        # Trim trailing empty cells
        while row_vals and not row_vals[-1]:
            row_vals.pop()
        if any(row_vals):
            grid.append(row_vals)
    return grid


def _detect_header_indices(grid: Sequence[Sequence[str]], scan_limit: int = 20) -> Tuple[List[int], List[int]]:
    """Return (preamble_row_indices, header_row_indices) inside the non-empty grid.

    Preamble rows (e.g. company title, invoice no, container no, date) appear above the header.
    Header rows may span 1 or 2 adjacent rows (e.g. merged group header + sub-header).
    """
    if not grid:
        return [], []

    best_idx = 0
    best_score = -1.0
    limit = min(scan_limit, len(grid))

    for idx in range(limit):
        row = grid[idx]
        nonempty = [c for c in row if c]
        if not nonempty:
            continue
        unique_nonempty = set(nonempty)
        signal_hits = sum(1 for c in nonempty if _HEADER_SIGNAL_RE.search(c))
        numeric_hits = sum(1 for c in nonempty if re.fullmatch(r"[\d.,$¥￥₹%\-+/ ]+", c))
        numeric_ratio = numeric_hits / len(nonempty)
        # Penalize full-width merged title banners where every cell has the identical string
        is_banner = len(unique_nonempty) == 1 and len(nonempty) >= 2
        score = (signal_hits * 3.0) + (len(unique_nonempty) * 0.5) - (numeric_ratio * 6.0) - (5.0 if is_banner else 0.0)
        if score > best_score:
            best_score = score
            best_idx = idx

    header_indices = [best_idx]
    # Check if the row immediately above is a merged multi-column group header (e.g. "WEIGHT" over "NET" | "GROSS")
    if best_idx > 0:
        above = grid[best_idx - 1]
        above_nonempty = [c for c in above if c]
        if above_nonempty:
            above_unique = set(above_nonempty)
            above_signals = sum(1 for c in above_unique if _HEADER_SIGNAL_RE.search(c))
            if len(above_unique) >= 2 and above_signals >= 1 and len(above_nonempty) >= 2:
                # Ensure it's not a key-value metadata row like "Invoice No | INV-123"
                looks_kv = len(above_unique) == 2 and any(re.search(r"\d{3,}", c) for c in above_unique)
                if not looks_kv:
                    header_indices = [best_idx - 1, best_idx]

    # Also check if row immediately below is a sub-header (e.g. bilingual Chinese/English split row)
    last_hdr = header_indices[-1]
    if last_hdr + 1 < len(grid) and len(header_indices) == 1:
        below = grid[last_hdr + 1]
        below_nonempty = [c for c in below if c]
        if below_nonempty:
            below_numeric = sum(1 for c in below_nonempty if re.fullmatch(r"[\d.,$¥￥₹%\-+/ ]+", c))
            below_signals = sum(1 for c in below_nonempty if _HEADER_SIGNAL_RE.search(c))
            if below_numeric == 0 and below_signals >= 2:
                header_indices.append(last_hdr + 1)

    first_hdr = header_indices[0]
    preamble_indices = list(range(0, first_hdr))
    return preamble_indices, header_indices


def _rows_to_markdown_table(
    preamble_rows: Sequence[Sequence[str]],
    header_rows: Sequence[Sequence[str]],
    data_rows: Sequence[Sequence[str]],
    sheet_name: str,
    chunk_label: str = "",
    ocr_text: str = "",
) -> str:
    """Format preamble metadata + header rows + data rows + OCR text into clean Markdown."""
    lines: List[str] = [f"## Sheet: {sheet_name}{f' ({chunk_label})' if chunk_label else ''}"]

    if preamble_rows:
        lines.append("\n### Sheet Metadata / Title Block")
        for row in preamble_rows:
            # Deduplicate consecutive identical cells caused by unmerging a title banner
            compact: List[str] = []
            for cell in row:
                if cell and (not compact or compact[-1] != cell):
                    compact.append(cell)
            if compact:
                lines.append("- " + " | ".join(compact))

    all_table_rows = list(header_rows) + list(data_rows)
    if all_table_rows:
        max_cols = max(len(r) for r in all_table_rows)
        # Collapse multi-row headers into a single Markdown table header while preserving group context
        if len(header_rows) > 1:
            merged_header: List[str] = []
            for c in range(max_cols):
                parts: List[str] = []
                for hr in header_rows:
                    val = hr[c] if c < len(hr) else ""
                    if val and val not in parts:
                        parts.append(val)
                merged_header.append(" / ".join(parts) if parts else f"Col_{c + 1}")
        elif len(header_rows) == 1:
            merged_header = [
                (header_rows[0][c] if c < len(header_rows[0]) and header_rows[0][c] else f"Col_{c + 1}")
                for c in range(max_cols)
            ]
        else:
            merged_header = [f"Col_{c + 1}" for c in range(max_cols)]

        lines.append("\n### Table Data")
        lines.append("| " + " | ".join(merged_header) + " |")
        lines.append("| " + " | ".join("---" for _ in range(max_cols)) + " |")
        for dr in data_rows:
            padded = [(dr[c] if c < len(dr) else "") for c in range(max_cols)]
            lines.append("| " + " | ".join(padded) + " |")

    if ocr_text.strip():
        lines.append("\n### Embedded Image OCR Context")
        lines.append(ocr_text.strip())

    return "\n".join(lines)


def _safe_filename(name: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]+", "_", name).strip("_") or "sheet"


def extract_sheet_images(
    sheet: Worksheet,
    source_file: Path,
    image_output_dir: Path = DEFAULT_IMAGE_UPLOAD_DIR,
) -> List[str]:
    """Extract embedded images from `sheet._images`, save binaries to `./uploads/images/`, return relative paths."""
    raw_images = getattr(sheet, "_images", None) or []
    if not raw_images:
        return []

    image_output_dir.mkdir(parents=True, exist_ok=True)
    file_hash = hashlib.sha256(str(source_file.resolve()).encode("utf-8")).hexdigest()[:10]
    safe_sheet = _safe_filename(sheet.title)
    saved_paths: List[str] = []

    for idx, img_obj in enumerate(raw_images, start=1):
        try:
            img_bytes = img_obj._data() if callable(getattr(img_obj, "_data", None)) else None
            if not img_bytes:
                continue
            ext = (getattr(img_obj, "format", None) or "png").lower().lstrip(".")
            if ext not in {"png", "jpg", "jpeg", "webp", "bmp", "gif"}:
                ext = "png"
            out_name = f"{file_hash}_{safe_sheet}_img{idx}.{ext}"
            out_path = image_output_dir / out_name
            # Validate image bytes via Pillow before writing
            try:
                with Image.open(io.BytesIO(img_bytes)) as pil_img:
                    pil_img.verify()
            except Exception:
                pass
            out_path.write_bytes(img_bytes)
            # Store clean POSIX-style relative path
            saved_paths.append(out_path.as_posix())
        except Exception as exc:
            logger.warning("Failed to extract image #%d from sheet %r: %s", idx, sheet.title, exc)

    return saved_paths


# ------------------------------------------------------------------ OCR / Vision Layer
_PADDLE_OCR_INSTANCE: Any = None
_PADDLE_OCR_CHECKED = False


def _run_paddle_ocr(image_path: Path) -> Optional[str]:
    global _PADDLE_OCR_INSTANCE, _PADDLE_OCR_CHECKED
    if not _PADDLE_OCR_CHECKED:
        _PADDLE_OCR_CHECKED = True
        try:
            from paddleocr import PaddleOCR  # type: ignore

            _PADDLE_OCR_INSTANCE = PaddleOCR(use_angle_cls=True, lang="ch", show_log=False)
        except Exception:
            _PADDLE_OCR_INSTANCE = None
    if _PADDLE_OCR_INSTANCE is None:
        return None
    try:
        result = _PADDLE_OCR_INSTANCE.ocr(str(image_path), cls=True)
        lines: List[str] = []
        for page in result or []:
            for entry in page or []:
                if entry and len(entry) > 1 and entry[1]:
                    txt = str(entry[1][0]).strip()
                    if txt:
                        lines.append(txt)
        return "\n".join(lines) if lines else ""
    except Exception as exc:
        logger.warning("PaddleOCR failed on %s: %s", image_path, exc)
        return None


def _run_vision_endpoint_ocr(image_path: Path) -> Optional[str]:
    """Optional OpenAI-compatible Vision endpoint (Ollama VLM / vLLM / OpenAI) when configured."""
    vision_url = os.getenv("VISION_BASE_URL") or (
        "https://api.openai.com/v1" if os.getenv("OPENAI_API_KEY") and os.getenv("ENABLE_CLOUD_VISION") == "1" else ""
    )
    if not vision_url:
        return None
    vision_model = os.getenv("VISION_MODEL", "qwen2.5vl" if "localhost" in vision_url else "gpt-4o-mini")
    vision_key = os.getenv("VISION_API_KEY") or os.getenv("OPENAI_API_KEY") or "ollama"
    try:
        from openai import OpenAI

        ext = image_path.suffix.lower().lstrip(".")
        mime = "image/png" if ext == "png" else "image/jpeg"
        b64 = base64.b64encode(image_path.read_bytes()).decode("ascii")
        client = OpenAI(base_url=vision_url, api_key=vision_key, timeout=45.0)
        resp = client.chat.completions.create(
            model=vision_model,
            temperature=0,
            max_tokens=1024,
            messages=[
                {
                    "role": "user",
                    "content": [
                        {
                            "type": "text",
                            "text": "Extract all text, tables, marks, item names, quantities, weights, and CBM from this image verbatim.",
                        },
                        {"type": "image_url", "image_url": {"url": f"data:{mime};base64,{b64}"}},
                    ],
                }
            ],
        )
        return (resp.choices[0].message.content or "").strip()
    except Exception as exc:
        logger.warning("Vision endpoint OCR failed on %s: %s", image_path, exc)
        return None


def run_ocr_on_images(
    image_paths: Sequence[str],
    ocr_fn: Optional[Callable[[Path], str]] = None,
) -> str:
    """Run PaddleOCR -> Vision endpoint (or custom injected `ocr_fn` for tests) on extracted images."""
    if not image_paths:
        return ""
    blocks: List[str] = []
    for raw_path in image_paths:
        img_path = Path(raw_path)
        text: Optional[str] = None
        if ocr_fn is not None:
            text = ocr_fn(img_path)
        else:
            text = _run_paddle_ocr(img_path)
            if text is None:
                text = _run_vision_endpoint_ocr(img_path)
        if text and text.strip():
            blocks.append(f"[Image: {img_path.name}]\n{text.strip()}")
    return "\n\n".join(blocks)


def _try_docling_markdown(file_path: Path) -> Optional[str]:
    """Use `docling` if explicitly enabled (`USE_DOCLING=1`) and installed."""
    if os.getenv("USE_DOCLING", "0").lower() not in {"1", "true", "yes"}:
        return None
    try:
        from docling.document_converter import DocumentConverter  # type: ignore

        converter = DocumentConverter()
        result = converter.convert(str(file_path))
        return result.document.export_to_markdown()
    except Exception as exc:
        logger.info("Docling unavailable or failed (%s); using openpyxl unmerge parser.", exc)
        return None


def parse_excel_workbook(
    file_path: Path | str,
    max_rows_per_chunk: int = DEFAULT_MAX_ROWS_PER_CHUNK,
    image_output_dir: Path = DEFAULT_IMAGE_UPLOAD_DIR,
    ocr_fn: Optional[Callable[[Path], str]] = None,
) -> List[ParsedSheet]:
    """Parse an `.xlsx` workbook sheet-by-sheet into layout-preserved Markdown chunks.

    Does NOT use `pandas.read_excel()`. Unmerges merged cells, extracts embedded images into
    `./uploads/images/`, runs OCR, and splits tables > `max_rows_per_chunk` while re-attaching
    detected header rows to every chunk.
    """
    path = Path(file_path)
    if not path.exists():
        raise FileNotFoundError(f"Workbook not found: {path}")

    if path.suffix.lower() in IMAGE_EXTENSIONS:
        return [parse_standalone_image(path, image_output_dir=image_output_dir, ocr_fn=ocr_fn)]

    wb = openpyxl.load_workbook(path, data_only=True)
    parsed_sheets: List[ParsedSheet] = []

    try:
        for sheet_name in wb.sheetnames:
            sheet = wb[sheet_name]
            image_paths = extract_sheet_images(sheet, path, image_output_dir=image_output_dir)
            ocr_text = run_ocr_on_images(image_paths, ocr_fn=ocr_fn)

            grid = _unmerge_and_materialize_grid(sheet)
            if not grid and not ocr_text:
                logger.info("Skipping empty sheet %r in %s", sheet_name, path.name)
                continue

            preamble_idx, header_idx = _detect_header_indices(grid)
            preamble_rows = [grid[i] for i in preamble_idx]
            header_rows = [grid[i] for i in header_idx]
            data_start = (header_idx[-1] + 1) if header_idx else 0
            data_rows = grid[data_start:]

            full_snapshot = _rows_to_markdown_table(
                preamble_rows=preamble_rows,
                header_rows=header_rows,
                data_rows=data_rows,
                sheet_name=sheet_name,
                ocr_text=ocr_text,
            )

            chunks: List[SheetChunk] = []
            if not data_rows:
                chunks.append(
                    SheetChunk(
                        source_file=path.name,
                        sheet_name=sheet_name,
                        chunk_index=0,
                        total_chunks=1,
                        header_row_indices=header_idx,
                        row_start=data_start,
                        row_end=data_start,
                        markdown=full_snapshot,
                        image_paths=image_paths,
                        ocr_text=ocr_text,
                    )
                )
            else:
                step = max(1, max_rows_per_chunk)
                total_chunks = (len(data_rows) + step - 1) // step
                for c_idx in range(total_chunks):
                    start = c_idx * step
                    end = min(len(data_rows), start + step)
                    slice_rows = data_rows[start:end]
                    chunk_md = _rows_to_markdown_table(
                        preamble_rows=preamble_rows,
                        header_rows=header_rows,
                        data_rows=slice_rows,
                        sheet_name=sheet_name,
                        chunk_label=f"chunk {c_idx + 1}/{total_chunks}, rows {start + 1}-{end}",
                        ocr_text=ocr_text if c_idx == 0 else "",
                    )
                    chunks.append(
                        SheetChunk(
                            source_file=path.name,
                            sheet_name=sheet_name,
                            chunk_index=c_idx,
                            total_chunks=total_chunks,
                            header_row_indices=header_idx,
                            row_start=data_start + start,
                            row_end=data_start + end,
                            markdown=chunk_md,
                            image_paths=image_paths if c_idx == 0 else [],
                            ocr_text=ocr_text if c_idx == 0 else "",
                        )
                    )

            parsed_sheets.append(
                ParsedSheet(
                    source_file=path.name,
                    sheet_name=sheet_name,
                    chunks=chunks,
                    raw_markdown_snapshot=full_snapshot,
                    image_paths=image_paths,
                    ocr_text=ocr_text,
                )
            )
    finally:
        wb.close()

    return parsed_sheets


def parse_standalone_image(
    image_path: Path | str,
    image_output_dir: Path = DEFAULT_IMAGE_UPLOAD_DIR,
    ocr_fn: Optional[Callable[[Path], str]] = None,
) -> ParsedSheet:
    """Copy a standalone image into `./uploads/images/`, run OCR, and wrap it as a ParsedSheet."""
    src = Path(image_path)
    image_output_dir.mkdir(parents=True, exist_ok=True)
    file_hash = hashlib.sha256(src.read_bytes()).hexdigest()[:10]
    dst = image_output_dir / f"{file_hash}_{_safe_filename(src.name)}"
    dst.write_bytes(src.read_bytes())
    rel_path = dst.as_posix()

    docling_md = _try_docling_markdown(src)
    ocr_text = docling_md if docling_md else run_ocr_on_images([rel_path], ocr_fn=ocr_fn)
    md = f"## Sheet: {src.stem}\n\n### Standalone Image OCR Context\n{ocr_text}"
    chunk = SheetChunk(
        source_file=src.name,
        sheet_name=src.stem,
        chunk_index=0,
        total_chunks=1,
        header_row_indices=[],
        row_start=0,
        row_end=0,
        markdown=md,
        image_paths=[rel_path],
        ocr_text=ocr_text,
    )
    return ParsedSheet(
        source_file=src.name,
        sheet_name=src.stem,
        chunks=[chunk],
        raw_markdown_snapshot=md,
        image_paths=[rel_path],
        ocr_text=ocr_text,
    )
