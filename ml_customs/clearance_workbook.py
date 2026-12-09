"""Learn header layouts and normalize every worksheet into PL/CI summary workbooks.

Usage:
  py -m ml_customs.clearance_workbook "C:\\Users\\USER\\Desktop\\rama"
  py -m ml_customs.clearance_workbook workbook.xlsx --output-dir "C:\\temp\\PL_CI"

Each non-summary worksheet is parsed independently. A semantic mapping is learned
and cached for the same header signature; ambiguous layouts can be mapped by
Instructor against Ollama or configured Gemini/NVIDIA/xAI/Groq APIs.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

import pandas as pd
from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from pydantic import ValidationError

from .clearance_schema import CANONICAL_FIELDS, HeaderMapping, PackingListItem, SheetSummary, WorkbookExtraction
from .semantic_schema_matcher import map_headers


SUPPORTED = {".xlsx", ".xlsm"}
DEFAULT_MODEL_DATA = Path(__file__).resolve().parent / "data"
TEMPLATE_PATH = Path(os.getenv("CLEARANCE_TEMPLATES_PATH", DEFAULT_MODEL_DATA / "clearance_schema_templates.json"))


def _maybe_load_dotenv() -> None:
    try:
        from dotenv import load_dotenv

        load_dotenv(Path(__file__).resolve().parent.parent / ".env", override=False)
    except ImportError:
        env_path = Path(__file__).resolve().parent.parent / ".env"
        try:
            for line in env_path.read_text(encoding="utf-8").splitlines():
                stripped = line.strip()
                if not stripped or stripped.startswith("#") or "=" not in stripped:
                    continue
                key, value = stripped.split("=", 1)
                key, value = key.strip(), value.strip()
                if key and key not in os.environ:
                    if len(value) >= 2 and value[0] == value[-1] and value[0] in {'"', "'"}:
                        value = value[1:-1]
                    os.environ[key] = value
        except OSError:
            pass


def _cell_text(value: Any) -> str:
    if value is None or (isinstance(value, float) and pd.isna(value)):
        return ""
    return re.sub(r"\s+", " ", str(value)).strip()


def _number(value: Any) -> float:
    if value is None or (isinstance(value, float) and pd.isna(value)):
        return 0.0
    if isinstance(value, (int, float)):
        return float(value) if pd.notna(value) else 0.0
    raw = str(value).strip().replace(",", "").replace("￥", "").replace("¥", "")
    raw = re.sub(r"[^0-9.()\-]", "", raw)
    if raw.startswith("(") and raw.endswith(")"):
        raw = "-" + raw[1:-1]
    try:
        result = float(raw)
        return result if pd.notna(result) else 0.0
    except (TypeError, ValueError):
        return 0.0


def _header_signature(headers: Sequence[str]) -> str:
    normalized = "|".join(re.sub(r"\s+", " ", str(h or "")).strip().lower() for h in headers)
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest()


def _load_templates() -> Dict[str, Dict[str, Any]]:
    try:
        return json.loads(TEMPLATE_PATH.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}


def _save_templates(templates: Dict[str, Dict[str, Any]]) -> None:
    TEMPLATE_PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp = TEMPLATE_PATH.with_suffix(".tmp")
    tmp.write_text(json.dumps(templates, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(TEMPLATE_PATH)


def _candidate_header(df: pd.DataFrame) -> Tuple[int, List[str], Dict[str, Optional[int]], float]:
    best: Tuple[int, List[str], Dict[str, Optional[int]], float, float] = (-1, [], {}, 0.0, 0.0)
    limit = min(30, len(df))
    header_terms = re.compile(
        r"stock.?status|warehouse|receipt|date|quantity|qty|ctn|carton|weight|volume|cbm|commodity|"
        r"packaging|mark|plate|phone|delivery|description|product|unit|amount|price|model|"
        r"库存|仓库|收货|日期|数量|件数|箱数|重量|体积|品名|商品|包装|唛头|材质|型号|单价|金额",
        re.IGNORECASE,
    )
    for row_index in range(limit):
        cells = [_cell_text(x) for x in df.iloc[row_index].tolist()]
        # Bilingual/multi-row headers are often split across adjacent rows.
        combined = cells[:]
        if row_index + 1 < len(df):
            below = [_cell_text(x) for x in df.iloc[row_index + 1].tolist()]
            combined = [" ".join(filter(None, (a, b))).strip() for a, b in zip(cells, below)]
        columns, confidence = map_headers(combined)
        populated = sum(index is not None for index in columns.values())
        nonempty = [x for x in cells if x]
        numeric_count = sum(bool(re.fullmatch(r"[+\-()\d.,/% ]+", x)) for x in nonempty)
        numeric_ratio = numeric_count / max(1, len(nonempty))
        signal_count = sum(bool(header_terms.search(x)) for x in cells)
        score = populated + (2.5 if columns.get("description") is not None else 0) + (
            1.0 if columns.get("ctn") is not None or columns.get("qty") is not None else 0
        ) + confidence + (signal_count * 1.5) - (numeric_ratio * 5.0)
        if score > best[4]:
            best = (row_index, combined, columns, confidence, score)
    row_index, headers, columns, confidence, _ = best

    # Some warehouse export sheets contain the English item name under a mislabelled
    # PHONE column, while COMMODITY is Chinese, QUANTITY means cartons, and WEIGHT is gross.
    # Infer this only when the sheet's surrounding headers and actual cell values agree.
    raw_headers = [_cell_text(x) for x in df.iloc[row_index].tolist()] if row_index >= 0 else headers
    normalized = [re.sub(r"[^a-z0-9]+", "", str(x or "").lower()) for x in raw_headers]
    sheet_context = {"stockstatus", "warehouse", "receipt"}.issubset(set(normalized))
    if sheet_context:
        commodity_col = next((i for i, h in enumerate(normalized) if h in {"commodity", "productname"}), None)
        phone_col = next((i for i, h in enumerate(normalized) if h in {"phone", "telephone", "contact"}), None)
        quantity_col = next((i for i, h in enumerate(normalized) if h in {"quantity", "qty", "ctn", "ctns"}), None)
        weight_col = next((i for i, h in enumerate(normalized) if h in {"weight", "grossweight", "gw"}), None)
        volume_col = next((i for i, h in enumerate(normalized) if h.startswith("volume")), None)
        if commodity_col is not None:
            columns["chinese_name"] = commodity_col
        if phone_col is not None:
            examples = [_cell_text(df.iat[r, phone_col]) for r in range(row_index + 1, min(len(df), row_index + 13))]
            descriptions = [x for x in examples if re.search(r"[A-Za-z]{3,}", x) and not re.fullmatch(r"[+\d\s().-]{7,}", x)]
            if descriptions and len(descriptions) / max(1, len([x for x in examples if x])) >= 0.6:
                columns["description"] = phone_col
        if quantity_col is not None:
            columns["ctn"] = quantity_col
            # Do not call a carton count a total unit/PCS quantity.
            if columns.get("qty") == quantity_col:
                columns["qty"] = None
        if weight_col is not None:
            columns["gross_wt_kg"] = weight_col
        if volume_col is not None:
            columns["cbm"] = volume_col
        confidence = max(confidence, 0.72 if columns.get("description") is not None else 0.55)

    return row_index, headers, columns, confidence


def _get_mapping(sheet_name: str, df: pd.DataFrame, templates: Dict[str, Dict[str, Any]], allow_ai: bool) -> Tuple[HeaderMapping, List[str]]:
    header_row, headers, columns, confidence = _candidate_header(df)
    signature = _header_signature(headers)
    cached = templates.get(signature)
    if cached:
        try:
            mapping = HeaderMapping.model_validate(cached)
            return mapping, headers
        except ValidationError:
            templates.pop(signature, None)

    # If the row appears to be a title, the nearest likely column header is usually below it.
    if allow_ai and (confidence < 0.48 or columns.get("description") is None):
        from .llm_understanding import infer_mapping_with_llm

        sample = [[_cell_text(x)[:100] for x in row] for row in df.head(18).values.tolist()]
        inferred = infer_mapping_with_llm(sheet_name, sample)
        if inferred and inferred.confidence >= confidence:
            header_row, columns, confidence = inferred.header_row, inferred.columns, inferred.confidence
            headers = [_cell_text(x) for x in df.iloc[header_row].tolist()]

    mapping = HeaderMapping(header_row=header_row, columns=columns, confidence=confidence)
    if confidence >= 0.45 and mapping.columns.get("description") is not None:
        templates[signature] = mapping.model_dump()
    return mapping, headers


def _read_items(sheet_name: str, df: pd.DataFrame, mapping: HeaderMapping) -> Tuple[List[PackingListItem], str]:
    cols = mapping.columns
    desc_idx = cols.get("description")
    cn_idx = cols.get("chinese_name")
    if desc_idx is None and cn_idx is None:
        return [], "Could not identify a product-description column."

    def value(row: Sequence[Any], field: str) -> Any:
        idx = cols.get(field)
        return row[idx] if idx is not None and idx < len(row) else None

    out: List[PackingListItem] = []
    for idx in range(mapping.header_row + 1, len(df)):
        row = df.iloc[idx].tolist()
        description = _cell_text(value(row, "description"))
        chinese_name = _cell_text(value(row, "chinese_name"))
        if not description and not chinese_name:
            continue
        if re.search(r"\b(total|subtotal|合计|总计)\b", description, re.IGNORECASE):
            continue

        ctn = max(0.0, _number(value(row, "ctn")))
        qpc = max(0.0, _number(value(row, "qty_per_ctn")))
        qty = max(0.0, _number(value(row, "qty")))
        if not qty and ctn and qpc:
            qty = ctn * qpc
        price = max(0.0, _number(value(row, "unit_price_usd")))
        amount = max(0.0, _number(value(row, "amount_usd")))
        if not amount and price and qty:
            amount = price * qty
        raw_unit = _cell_text(value(row, "uqc"))
        unit = raw_unit or (
            "KGS" if cols.get("net_wt_kg") is not None
            else "PCS" if cols.get("qty") is not None
            else "CTN" if cols.get("ctn") is not None
            else "PCS"
        )
        reasons = []
        if not description:
            reasons.append("English description missing; Chinese name retained")
        if not ctn and not qty:
            reasons.append("both cartons and quantity are missing")
        if mapping.columns.get("ctn") is None:
            reasons.append("carton column not mapped")
        if not price and not amount:
            reasons.append("USD unit price/amount missing; invoice value needs confirmation")
        try:
            item = PackingListItem(
                source_sheet=sheet_name,
                source_row=idx + 1,
                mark=_cell_text(value(row, "mark")) or sheet_name,
                receipt=_cell_text(value(row, "receipt")),
                description=description or chinese_name,
                chinese_name=chinese_name,
                material=_cell_text(value(row, "material")),
                model_no=_cell_text(value(row, "model_no")),
                ctn=ctn,
                qty_per_ctn=qpc,
                qty=qty,
                uqc=unit,
                net_wt_kg=max(0.0, _number(value(row, "net_wt_kg"))),
                gross_wt_kg=max(0.0, _number(value(row, "gross_wt_kg"))),
                cbm=max(0.0, _number(value(row, "cbm"))),
                unit_price_usd=price,
                amount_usd=amount,
                hsn_code=_cell_text(value(row, "hsn_code")),
                needs_review=bool(reasons),
                review_reason="; ".join(reasons),
            )
            out.append(item)
        except ValidationError as exc:
            print(f"[clearance] {sheet_name} row {idx + 1} failed validation: {exc}")

    warning = "" if out else "No item rows were extracted; review the sheet header mapping."
    if mapping.confidence < 0.45:
        warning = (warning + " " if warning else "") + f"Low header-mapping confidence ({mapping.confidence:.2f})."
    return out, warning


def _sheet_summary(name: str, items: List[PackingListItem], confidence: float, warning: str) -> SheetSummary:
    return SheetSummary(
        sheet_name=name,
        item_count=len(items),
        marka_names=sorted({x.mark for x in items if x.mark}),
        total_ctn=sum(x.ctn for x in items),
        total_qty=sum(x.qty for x in items),
        total_net_wt_kg=sum(x.net_wt_kg for x in items),
        total_gross_wt_kg=sum(x.gross_wt_kg for x in items),
        total_cbm=sum(x.cbm for x in items),
        total_amount_usd=sum(x.amount_usd for x in items),
        confidence=confidence,
        needs_review=bool(warning) or any(x.needs_review for x in items),
        review_reason=warning,
    )


def extract_workbook(path: Path, allow_ai: bool = True) -> WorkbookExtraction:
    templates = _load_templates()
    items: List[PackingListItem] = []
    summaries: List[SheetSummary] = []
    try:
        sheets = pd.read_excel(path, sheet_name=None, header=None, dtype=object, engine="openpyxl")
    except Exception as exc:
        raise RuntimeError(f"Unable to read workbook {path.name}: {exc}") from exc

    learned = False
    for sheet_name, frame in sheets.items():
        if frame.empty:
            continue
        mapping, _headers = _get_mapping(sheet_name, frame, templates, allow_ai)
        previous_size = len(templates)
        sheet_items, warning = _read_items(sheet_name, frame, mapping)
        learned |= len(templates) > previous_size
        summary = _sheet_summary(sheet_name, sheet_items, mapping.confidence, warning)
        items.extend(sheet_items)
        summaries.append(summary)

    if learned:
        _save_templates(templates)
    return WorkbookExtraction(
        source_file=path.name,
        packing_list_items=items,
        sheet_summaries=summaries,
        total_ctn=sum(x.ctn for x in items),
        total_qty=sum(x.qty for x in items),
        total_net_wt_kg=sum(x.net_wt_kg for x in items),
        total_gross_wt_kg=sum(x.gross_wt_kg for x in items),
        total_cbm=sum(x.cbm for x in items),
        total_amount_usd=sum(x.amount_usd for x in items),
        review_sheets=[x.sheet_name for x in summaries if x.needs_review],
    )


def _style_sheet(ws, widths: Sequence[int]) -> None:
    ws.freeze_panes = "A2"
    ws.auto_filter.ref = ws.dimensions
    for cell in ws[1]:
        cell.fill = PatternFill("solid", fgColor="17365D")
        cell.font = Font(color="FFFFFF", bold=True)
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    for index, width in enumerate(widths, start=1):
        ws.column_dimensions[get_column_letter(index)].width = width
    for row in ws.iter_rows(min_row=2):
        for cell in row:
            cell.alignment = Alignment(vertical="top", wrap_text=True)


def write_outputs(extraction: WorkbookExtraction, output_dir: Path) -> List[Path]:
    output_dir.mkdir(parents=True, exist_ok=True)
    stem = Path(extraction.source_file).stem
    path = output_dir / f"{stem}_PL_CI.xlsx"
    wb = Workbook()
    pl = wb.active
    pl.title = "DETAILED PACKING LIST"
    pl.append(["SR.NO", "MARK", "DISCRIPTION", "UNIT", "NET", "TOTAL CTN", "BILLING QTY", "TOTAL QTY IN PCS"])
    for serial, item in enumerate(extraction.packing_list_items, 1):
        unit = item.uqc
        total_pcs = item.qty
        billing_qty = item.net_wt_kg if unit == "KGS" else item.qty
        pl.append([serial, item.mark, item.description, unit, item.net_wt_kg, item.ctn, billing_qty, total_pcs])
    pl.append(["", "", "TOTAL", "", extraction.total_net_wt_kg, extraction.total_ctn,
               sum((x.net_wt_kg if x.uqc == "KGS" else x.qty) for x in extraction.packing_list_items),
               extraction.total_qty])
    _style_sheet(pl, [9, 22, 48, 10, 14, 12, 15, 18])

    ci = wb.create_sheet("COMMERCIAL INVOICE")
    ci.append(["S.NO.", "PRODUCT NAME", "NET WT", "UNIT", "QUANTITY", "PER UNIT", "AMOUNT"])
    for serial, item in enumerate(extraction.packing_list_items, 1):
        quantity = item.net_wt_kg if item.uqc == "KGS" else item.qty
        amount = item.amount_usd or (quantity * item.unit_price_usd)
        ci.append([serial, item.description, item.net_wt_kg, item.uqc, quantity, item.unit_price_usd, amount])
    ci.append(["", "TOTAL", extraction.total_net_wt_kg, "", "", "", extraction.total_amount_usd])
    _style_sheet(ci, [9, 48, 14, 10, 15, 14, 16])

    summary = wb.create_sheet("SHEET SUMMARY")
    summary.append(["SOURCE SHEET", "MARKA(S)", "ITEMS", "TOTAL CTN", "TOTAL QTY", "NET WT KG", "GROSS WT KG", "CBM", "AMOUNT USD", "CONFIDENCE", "REVIEW"])
    for entry in extraction.sheet_summaries:
        summary.append([entry.sheet_name, ", ".join(entry.marka_names), entry.item_count, entry.total_ctn,
                        entry.total_qty, entry.total_net_wt_kg, entry.total_gross_wt_kg, entry.total_cbm,
                        entry.total_amount_usd, entry.confidence, entry.review_reason])
    _style_sheet(summary, [30, 35, 10, 12, 14, 14, 15, 12, 15, 13, 50])

    review = wb.create_sheet("REVIEW ITEMS")
    review.append(["SOURCE SHEET", "SOURCE ROW", "MARK", "DESCRIPTION", "CTN", "QTY", "REASON"])
    for item in extraction.packing_list_items:
        if item.needs_review:
            review.append([item.source_sheet, item.source_row, item.mark, item.description, item.ctn, item.qty, item.review_reason])
    for sheet_name in extraction.review_sheets:
        sheet_summary = next((x for x in extraction.sheet_summaries if x.sheet_name == sheet_name), None)
        if sheet_summary and not sheet_summary.item_count:
            review.append([sheet_name, "", "", "", "", "", sheet_summary.review_reason])
    _style_sheet(review, [30, 12, 24, 48, 12, 12, 50])
    wb.save(path)
    return [path]


def _workbooks(source: Path, output: Path) -> Iterable[Path]:
    if source.is_file():
        if source.suffix.lower() not in SUPPORTED or source.name.startswith("~$"):
            raise ValueError(f"Unsupported workbook: {source}")
        return [source]
    if not source.is_dir():
        raise FileNotFoundError(f"Input path does not exist: {source}")
    result = []
    for path in sorted(source.rglob("*")):
        if not path.is_file() or path.suffix.lower() not in SUPPORTED or path.name.startswith("~$"):
            continue
        try:
            path.relative_to(output)
            continue
        except ValueError:
            pass
        result.append(path)
    return result


def main() -> int:
    _maybe_load_dotenv()
    parser = argparse.ArgumentParser(description="Normalize multi-sheet supplier workbooks into PL/CI summaries.")
    parser.add_argument("input", help="Excel workbook or folder, e.g. C:\\Users\\USER\\Desktop\\rama")
    parser.add_argument("--output-dir", help="Output folder; defaults to <input folder>/Generated_PL_CI_PYTHON")
    parser.add_argument("--no-ai", action="store_true", help="Use semantic matching only; do not call Instructor providers")
    args = parser.parse_args()

    source = Path(args.input).expanduser().resolve()
    output = Path(args.output_dir).expanduser().resolve() if args.output_dir else (
        source.parent / "Generated_PL_CI_PYTHON" if source.is_file() else source / "Generated_PL_CI_PYTHON"
    )
    try:
        files = list(_workbooks(source, output))
        if not files:
            raise FileNotFoundError(f"No Excel workbooks found in {source}")
        succeeded = 0
        for workbook in files:
            try:
                extracted = extract_workbook(workbook, allow_ai=not args.no_ai)
                written = write_outputs(extracted, output)
                succeeded += 1
                print(json.dumps({
                    "source": str(workbook),
                    "output": [str(x) for x in written],
                    "worksheets": len(extracted.sheet_summaries),
                    "items": len(extracted.packing_list_items),
                    "markas": sorted({x.mark for x in extracted.packing_list_items if x.mark}),
                    "total_ctn": extracted.total_ctn,
                    "total_qty": extracted.total_qty,
                    "total_net_wt_kg": extracted.total_net_wt_kg,
                    "total_gross_wt_kg": extracted.total_gross_wt_kg,
                    "total_cbm": extracted.total_cbm,
                    "total_amount_usd": extracted.total_amount_usd,
                    "review_sheets": extracted.review_sheets,
                }, ensure_ascii=False))
            except Exception as exc:
                print(json.dumps({"source": str(workbook), "error": str(exc)}, ensure_ascii=False), file=sys.stderr)
        print(f"Processed {succeeded}/{len(files)} workbooks. Outputs: {output}")
        return 0 if succeeded == len(files) else 1
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
