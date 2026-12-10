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
        # Prefer the single row when it is already a clean header (the row below is usually data).
        single_cols, single_conf = map_headers(cells)
        columns, confidence = map_headers(combined)
        if sum(i is not None for i in single_cols.values()) >= sum(i is not None for i in columns.values()):
            columns, confidence, combined = single_cols, single_conf, cells[:]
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


NOISE_ROW = re.compile(r"\b(total|sub\s*total|grand\s*total|summary|remark|remarks|note|notes|signature|bank|tel|fax|email)\b|合计|总计|小计|备注|汇总", re.IGNORECASE)


def _clean_description(text: str) -> str:
    """Strip numbering, stray symbols and repeated spaces from an item name."""
    text = re.sub(r"^\s*\d{1,3}\s*[.)、:：-]\s+", "", text)
    text = re.sub(r"[\u3000\t_*#~^|]+", " ", text)
    text = re.sub(r"\s{2,}", " ", text).strip(" -,;:/")
    return text


def _is_noise_row(row: Sequence[Any], description: str, header_texts: set, numbers: Sequence[float]) -> bool:
    cells = [_cell_text(x) for x in row]
    nonempty = [c for c in cells if c]
    if not nonempty:
        return True
    # Total / remark / footer rows (checked on every cell, not just the description).
    if any(NOISE_ROW.search(c) for c in nonempty if len(c) < 40):
        return True
    # Header row repeated in the middle of the sheet.
    if description and description.lower() in header_texts:
        return True
    # Description is just a number/date/symbol, or the row has no quantity data at all.
    if description and not re.search(r"[A-Za-z\u4e00-\u9fff]{2,}", description):
        return True
    if not any(n > 0 for n in numbers):
        return True
    return False


def _read_items(sheet_name: str, df: pd.DataFrame, mapping: HeaderMapping) -> Tuple[List[PackingListItem], str]:
    cols = mapping.columns
    desc_idx = cols.get("description")
    cn_idx = cols.get("chinese_name")
    if desc_idx is None and cn_idx is None:
        return [], "Could not identify a product-description column."

    def value(row: Sequence[Any], field: str) -> Any:
        idx = cols.get(field)
        return row[idx] if idx is not None and idx < len(row) else None

    header_texts = {_cell_text(x).lower() for x in df.iloc[mapping.header_row].tolist() if _cell_text(x)}
    out: List[PackingListItem] = []
    for idx in range(mapping.header_row + 1, len(df)):
        row = df.iloc[idx].tolist()
        description = _clean_description(_cell_text(value(row, "description")))
        chinese_name = _cell_text(value(row, "chinese_name"))
        if not description and not chinese_name:
            continue
        numbers = [_number(value(row, f)) for f in ("ctn", "qty", "net_wt_kg", "gross_wt_kg", "cbm")]
        if _is_noise_row(row, description or chinese_name, header_texts, numbers):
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
        net_wt = max(0.0, _number(value(row, "net_wt_kg")))
        gross_wt = max(0.0, _number(value(row, "gross_wt_kg")))
        if net_wt and gross_wt and net_wt > gross_wt:
            net_wt, gross_wt = gross_wt, net_wt  # columns were swapped/mislabelled
            reasons.append("net weight was above gross weight; values swapped")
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
                net_wt_kg=net_wt,
                gross_wt_kg=gross_wt,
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


CJK = re.compile(r"[\u4e00-\u9fff]")
TRANSLATION_PATH = DEFAULT_MODEL_DATA / "item_name_translations.json"


def _english_names(extraction: WorkbookExtraction, allow_ai: bool) -> None:
    """Make every item description English; translations are cached so the model learns them."""
    try:
        cache: Dict[str, str] = json.loads(TRANSLATION_PATH.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        cache = {}
    missing = sorted({x.description for x in extraction.packing_list_items if CJK.search(x.description) and x.description not in cache})
    if missing and allow_ai:
        from .llm_understanding import translate_item_names

        for start in range(0, len(missing), 40):
            cache.update(translate_item_names(missing[start:start + 40]))
        TRANSLATION_PATH.parent.mkdir(parents=True, exist_ok=True)
        TRANSLATION_PATH.write_text(json.dumps(cache, ensure_ascii=False, indent=2), encoding="utf-8")
    for item in extraction.packing_list_items:
        if not CJK.search(item.description):
            continue
        english = cache.get(item.description)
        if english and not CJK.search(english):
            item.chinese_name = item.chinese_name or item.description
            item.description = english
        else:
            item.needs_review = True
            item.review_reason = (item.review_reason + "; " if item.review_reason else "") + "English item name needed (Chinese only)"


OUTPUT_SHEET_TITLE = re.compile(r"^\s*(detailed\s+packing\s+list|packing\s+list|commercial\s+invoice|invoice)\s*$", re.IGNORECASE)


def _output_sheet_meta(df: pd.DataFrame) -> Optional[Dict[str, str]]:
    """If the sheet is an already-made PL/CI document (not source data), return its header details."""
    top = df.head(16)
    cells = [(r, c, _cell_text(top.iat[r, c])) for r in range(len(top)) for c in range(top.shape[1])]
    if not any(OUTPUT_SHEET_TITLE.match(t) for _, _, t in cells if t):
        return None
    meta: Dict[str, str] = {}
    labels = {"invoice no": "invoice_no", "container no": "container_no", "bl no": "bl_no", "vessel": "vessel",
              "port of discharged": "port", "port of discharge": "port", "date": "date",
              "number of cartons": "cartons", "total cartons": "cartons", "gross weight": "gross_weight",
              "total gross weight": "gross_weight", "cbm": "cbm", "total cbm": "cbm", "volume": "cbm",
              "total volume": "cbm", "measurement": "cbm"}
    for r, c, text in cells:
        key = labels.get(re.sub(r"[.:\s]+$", "", text.lower()))
        if key and key not in meta:
            nxt = next((_cell_text(top.iat[r, k]) for k in range(c + 1, top.shape[1]) if _cell_text(top.iat[r, k])), "")
            if nxt:
                meta[key] = nxt
        if text.upper().startswith("CONSIGNEE:"):
            full = str(top.iat[r, c]).split(":", 1)[1].strip()  # raw cell keeps its line breaks
            gst = re.search(r"GST(?:IN)?\s*[:\-]?\s*([0-9A-Z]{15})", full, re.IGNORECASE)
            if gst:
                meta["gstin"] = gst.group(1).upper()
                full = full.replace(gst.group(0), "")
            lines = [ln.strip() for ln in full.split("\n") if ln.strip()]
            meta["consignee"] = lines[0] if lines else full
            meta["consignee_address"] = ", ".join(lines[1:])
        if "EXPORTER:" in text.upper() and "exporter" not in meta:
            tail = re.split(r"EXPORTER:", text, flags=re.IGNORECASE)[1]
            meta["exporter"] = tail.split("ADDRESS")[0].strip().replace("\n", " ")
    return meta


def _declared_pl_marks(df: pd.DataFrame) -> Dict[str, float]:
    """Cartons per MARK as written in an already-made packing list sheet."""
    for r in range(min(30, len(df))):
        heads = [_cell_text(x).lower() for x in df.iloc[r].tolist()]
        if "mark" in heads and any(h in {"total ctn", "ctn", "ctns", "cartons"} for h in heads):
            mark_col = heads.index("mark")
            ctn_col = next(i for i, h in enumerate(heads) if h in {"total ctn", "ctn", "ctns", "cartons"})
            out: Dict[str, float] = {}
            for i in range(r + 1, len(df)):
                mark = _cell_text(df.iat[i, mark_col])
                if mark and not NOISE_ROW.search(mark):
                    out[mark] = out.get(mark, 0.0) + _number(df.iat[i, ctn_col])
            return out
    return {}


def _declared_pl_rows(df: pd.DataFrame) -> List[Dict[str, str]]:
    """Rows (mark, description, ctn) of an already-made packing list sheet."""
    for r in range(min(30, len(df))):
        heads = [_cell_text(x).lower() for x in df.iloc[r].tolist()]
        ctn_names = {"total ctn", "ctn", "ctns", "cartons"}
        if "mark" in heads and any(h in ctn_names for h in heads):
            mark_col = heads.index("mark")
            ctn_col = next(i for i, h in enumerate(heads) if h in ctn_names)
            desc_col = next((i for i, h in enumerate(heads) if h in {"discription", "description", "product name", "item"}), None)
            out: List[Dict[str, str]] = []
            for i in range(r + 1, len(df)):
                mark = _cell_text(df.iat[i, mark_col])
                if mark and not NOISE_ROW.search(mark):
                    out.append({"mark": mark, "ctn": str(_number(df.iat[i, ctn_col])),
                                "description": _cell_text(df.iat[i, desc_col]) if desc_col is not None else ""})
            return out
    return []


def extract_workbook(path: Path, allow_ai: bool = True) -> WorkbookExtraction:
    templates = _load_templates()
    items: List[PackingListItem] = []
    summaries: List[SheetSummary] = []
    try:
        sheets = pd.read_excel(path, sheet_name=None, header=None, dtype=object, engine="openpyxl")
    except Exception as exc:
        raise RuntimeError(f"Unable to read workbook {path.name}: {exc}") from exc

    learned = False
    skipped: List[str] = []
    shipment_meta: Dict[str, str] = {}
    declared_rows: List[Dict[str, str]] = []
    for sheet_name, frame in sheets.items():
        if frame.empty:
            continue
        # Already-generated PL/CI sheets would double count the real data; read only their header details.
        meta = _output_sheet_meta(frame)
        if meta is not None:
            skipped.append(sheet_name)
            declared_rows.extend(_declared_pl_rows(frame))
            for k, v in meta.items():
                shipment_meta.setdefault(k, v)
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
    result = WorkbookExtraction(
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
        skipped_sheets=skipped,
        shipment_meta=shipment_meta,
        declared_items=declared_rows,
    )
    _english_names(result, allow_ai)
    return result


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


RED = PatternFill("solid", fgColor="FFC7CE")
GREEN = PatternFill("solid", fgColor="C6EFCE")
YELLOW = PatternFill("solid", fgColor="FFEB9C")


def _declared_totals(extraction: WorkbookExtraction) -> Dict[str, float]:
    """Container / client figures: those typed on the command line win over ones found in the workbook."""
    meta = extraction.shipment_meta
    found = {"ctn": _number(meta.get("cartons")), "cbm": _number(meta.get("cbm")), "gross_wt_kg": _number(meta.get("gross_weight"))}
    out = {k: v for k, v in found.items() if v > 0}
    out.update({k: v for k, v in extraction.declared_totals.items() if v > 0})
    return out


def reconcile(extraction: WorkbookExtraction, tolerance_pct: float = 0.5) -> List[Dict[str, Any]]:
    """Compare packing-list totals with the container/client figures. CTN must match exactly."""
    declared = _declared_totals(extraction)
    actual = {"ctn": extraction.total_ctn, "cbm": extraction.total_cbm, "gross_wt_kg": extraction.total_gross_wt_kg}
    labels = {"ctn": "CARTONS (CTN)", "cbm": "VOLUME (CBM)", "gross_wt_kg": "GROSS WEIGHT (KG)"}
    rows = []
    for key in ("ctn", "cbm", "gross_wt_kg"):
        want, have = declared.get(key), actual[key]
        if want is None:
            rows.append({"field": labels[key], "container": None, "packing": have, "diff": None, "status": "NOT PROVIDED"})
            continue
        diff = have - want
        limit = 0.0 if key == "ctn" else abs(want) * tolerance_pct / 100.0
        rows.append({"field": labels[key], "container": want, "packing": have, "diff": diff,
                     "status": "MATCH" if abs(diff) <= limit + 1e-9 else "MISMATCH"})
    return rows


def _tokens(text: str) -> set:
    return {t[:-1] if len(t) > 3 and t.endswith("s") else t for t in re.findall(r"[a-z0-9]+", text.lower())}


def match_names(extraction: WorkbookExtraction) -> List[Dict[str, Any]]:
    """For every receipt/loading-list item find the packing-list item name of the same nature."""
    import difflib

    declared = extraction.declared_items
    rows = []
    for item in extraction.packing_list_items:
        best, best_score = None, 0.0
        a = _tokens(item.description)
        for cand in declared:
            b = _tokens(cand["description"])
            jaccard = len(a & b) / max(1, len(a | b))
            ratio = difflib.SequenceMatcher(None, item.description.lower(), cand["description"].lower()).ratio()
            score = 0.6 * jaccard + 0.4 * ratio
            if cand["mark"].strip().lower() == item.mark.strip().lower():
                score += 0.15  # same marka is a strong hint
            if score > best_score:
                best, best_score = cand, score
        status = "NO PACKING LIST" if not declared else ("MATCH" if best_score >= 0.75 else "SIMILAR" if best_score >= 0.45 else "NO MATCH")
        rows.append({"item": item, "match": best["description"] if best and best_score >= 0.45 else "",
                     "mark": best["mark"] if best and best_score >= 0.45 else "", "score": round(min(best_score, 1.0), 2), "status": status})
    return rows


def write_outputs(extraction: WorkbookExtraction, output_dir: Path, consignee: Optional[Dict[str, str]] = None,
                  tolerance_pct: float = 0.5) -> List[Path]:
    output_dir.mkdir(parents=True, exist_ok=True)
    stem = Path(extraction.source_file).stem
    path = output_dir / f"{stem}_PL_CI.xlsx"
    consignee = dict(consignee or {})
    meta = extraction.shipment_meta
    # Details found inside the workbook fill whatever the user did not pass on the command line.
    consignee.setdefault("name", "")
    for key, meta_key in (("name", "consignee"), ("address", "consignee_address"), ("gstin", "gstin"), ("port", "port"), ("invoice_no", "invoice_no")):
        if not consignee.get(key) and meta.get(meta_key):
            consignee[key] = meta[meta_key]
    default_customer = consignee.get("name", "")

    def customer_of(item) -> str:
        # One Indian customer for the whole shipment, else the Marka identifies the customer.
        return default_customer or item.mark

    wb = Workbook()
    pl = wb.active
    pl.title = "DETAILED PACKING LIST"
    pl.append(["SR.NO", "MARK", "CUSTOMER (INDIA)", "DISCRIPTION", "UNIT", "NET", "TOTAL CTN", "BILLING QTY", "TOTAL QTY IN PCS", "GROSS WT", "CBM"])
    for serial, item in enumerate(extraction.packing_list_items, 1):
        unit = item.uqc
        total_pcs = item.qty
        billing_qty = item.net_wt_kg if unit == "KGS" else item.qty
        pl.append([serial, item.mark, customer_of(item), item.description, unit, item.net_wt_kg, item.ctn, billing_qty, total_pcs,
                   item.gross_wt_kg, item.cbm])
    pl.append(["", "", "", "TOTAL", "", extraction.total_net_wt_kg, extraction.total_ctn,
               sum((x.net_wt_kg if x.uqc == "KGS" else x.qty) for x in extraction.packing_list_items),
               extraction.total_qty, extraction.total_gross_wt_kg, extraction.total_cbm])
    _style_sheet(pl, [9, 22, 26, 48, 10, 14, 12, 15, 18, 14, 12])

    ci = wb.create_sheet("COMMERCIAL INVOICE")
    ci.append(["S.NO.", "CUSTOMER (INDIA)", "PRODUCT NAME", "NET WT", "UNIT", "QUANTITY", "PER UNIT", "AMOUNT"])
    for serial, item in enumerate(extraction.packing_list_items, 1):
        quantity = item.net_wt_kg if item.uqc == "KGS" else item.qty
        amount = item.amount_usd or (quantity * item.unit_price_usd)
        ci.append([serial, customer_of(item), item.description, item.net_wt_kg, item.uqc, quantity, item.unit_price_usd, amount])
    ci.append(["", "", "TOTAL", extraction.total_net_wt_kg, "", "", "", extraction.total_amount_usd])
    _style_sheet(ci, [9, 26, 48, 14, 10, 15, 14, 16])

    summary = wb.create_sheet("SHEET SUMMARY")
    summary.append(["SOURCE SHEET", "MARKA(S)", "ITEMS", "TOTAL CTN", "TOTAL QTY", "NET WT KG", "GROSS WT KG", "CBM", "AMOUNT USD", "CONFIDENCE", "REVIEW"])
    for entry in extraction.sheet_summaries:
        summary.append([entry.sheet_name, ", ".join(entry.marka_names), entry.item_count, entry.total_ctn,
                        entry.total_qty, entry.total_net_wt_kg, entry.total_gross_wt_kg, entry.total_cbm,
                        entry.total_amount_usd, entry.confidence, entry.review_reason])
    _style_sheet(summary, [30, 35, 10, 12, 14, 14, 15, 12, 15, 13, 50])

    cust = wb.create_sheet("CUSTOMER WISE")
    cust.append(["CUSTOMER / MARKA", "ITEMS", "TOTAL CTN", "TOTAL QTY", "NET WT KG", "GROSS WT KG", "CBM", "AMOUNT USD"])
    groups: Dict[str, List[Any]] = {}
    for item in extraction.packing_list_items:
        groups.setdefault(item.mark or "UNMARKED", []).append(item)
    for mark, rows in groups.items():
        cust.append([mark, len(rows), sum(x.ctn for x in rows), sum(x.qty for x in rows), sum(x.net_wt_kg for x in rows),
                     sum(x.gross_wt_kg for x in rows), sum(x.cbm for x in rows), sum(x.amount_usd for x in rows)])
    _style_sheet(cust, [30, 10, 12, 14, 14, 15, 12, 15])

    info = wb.create_sheet("SHIPMENT INFO")
    info.append(["FIELD", "VALUE"])
    for label, key in (("Consignee / Importer (India)", "name"), ("Address", "address"), ("IEC", "iec"), ("GSTIN", "gstin"),
                       ("Port of Discharge (India)", "port"), ("Invoice No", "invoice_no")):
        info.append([label, consignee.get(key, "")])
    info.append(["Country of Origin", "CHINA"])
    for label, key in (("Exporter", "exporter"), ("Container No", "container_no"), ("BL No", "bl_no"), ("Vessel", "vessel")):
        info.append([label, meta.get(key, "")])
    info.append(["Country of Destination", "INDIA"])
    info.append(["Currency", "USD"])
    _style_sheet(info, [32, 60])

    # ---- Reconciliation: packing list vs container / client figures (mismatches are highlighted red) ----
    checks = reconcile(extraction, tolerance_pct)
    rec = wb.create_sheet("RECONCILIATION")
    rec.append(["CHECK", "CONTAINER / CLIENT", "PACKING LIST", "DIFFERENCE", "STATUS"])
    for row in checks:
        rec.append([row["field"], row["container"], row["packing"], row["diff"], row["status"]])
    _style_sheet(rec, [24, 20, 18, 14, 16])
    fills = {"MATCH": GREEN, "MISMATCH": RED, "NOT PROVIDED": YELLOW}
    for excel_row, row in enumerate(checks, start=2):
        for cell in rec[excel_row]:
            cell.fill = fills[row["status"]]
    total_row = len(extraction.packing_list_items) + 2
    for row, col in zip(checks, (7, 11, 10)):  # TOTAL CTN, CBM, GROSS WT columns of the packing list
        if row["status"] == "MISMATCH":
            pl.cell(row=total_row, column=col).fill = RED
    # Per-marka carton check against the client's own packing list.
    declared_by_mark: Dict[str, float] = {}
    for d in extraction.declared_items:
        declared_by_mark[d["mark"]] = declared_by_mark.get(d["mark"], 0.0) + _number(d["ctn"])
    actual_by_mark: Dict[str, float] = {}
    for item in extraction.packing_list_items:
        actual_by_mark[item.mark] = actual_by_mark.get(item.mark, 0.0) + item.ctn
    if declared_by_mark:
        rec.append([])
        rec.append(["MARKA", "CLIENT PACKING CTN", "OUR PACKING CTN", "DIFFERENCE", "STATUS"])
        for cell in rec[rec.max_row]:
            cell.font = Font(bold=True)
        for mark in sorted(set(declared_by_mark) | set(actual_by_mark)):
            want, have = declared_by_mark.get(mark), actual_by_mark.get(mark, 0.0)
            status = "MISSING IN CLIENT PL" if want is None else "MATCH" if abs(have - want) < 1e-9 else "MISMATCH"
            rec.append([mark, want, have, None if want is None else have - want, status])
            if status != "MATCH":
                for cell in rec[rec.max_row]:
                    cell.fill = RED
                for excel_row, item in enumerate(extraction.packing_list_items, start=2):
                    if item.mark == mark:
                        for cell in pl[excel_row]:
                            cell.fill = RED

    # ---- Receipt / loading-list item names matched to packing-list item names of the same nature ----
    nm = wb.create_sheet("ITEM NAME MATCH")
    nm.append(["SOURCE SHEET", "MARK", "RECEIPT ITEM NAME", "PACKING LIST ITEM NAME", "PL MARK", "SCORE", "STATUS"])
    for entry in match_names(extraction):
        nm.append([entry["item"].source_sheet, entry["item"].mark, entry["item"].description, entry["match"],
                   entry["mark"], entry["score"], entry["status"]])
        nm_fill = GREEN if entry["status"] == "MATCH" else YELLOW if entry["status"] in {"SIMILAR", "NO PACKING LIST"} else RED
        for cell in nm[nm.max_row]:
            cell.fill = nm_fill
    _style_sheet(nm, [22, 22, 40, 40, 20, 9, 18])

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
    parser.add_argument("--customer", default="", help="Indian customer / consignee name (default: use Marka per row)")
    parser.add_argument("--customer-address", default="")
    parser.add_argument("--iec", default="")
    parser.add_argument("--gstin", default="")
    parser.add_argument("--port", default="", help="Indian port of discharge, e.g. Nhava Sheva")
    parser.add_argument("--invoice-no", default="")
    parser.add_argument("--container-ctn", type=float, default=0, help="Cartons in the container / client packing (must match exactly)")
    parser.add_argument("--container-cbm", type=float, default=0, help="Container CBM to reconcile against")
    parser.add_argument("--container-weight", type=float, default=0, help="Container gross weight (kg) to reconcile against")
    parser.add_argument("--tolerance-pct", type=float, default=0.5, help="Allowed CBM/weight difference in percent")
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
                extracted.declared_totals = {
                    k: v for k, v in (("ctn", args.container_ctn), ("cbm", args.container_cbm), ("gross_wt_kg", args.container_weight)) if v > 0}
                checks = reconcile(extracted, args.tolerance_pct)
                written = write_outputs(extracted, output, {"name": args.customer, "address": args.customer_address, "iec": args.iec, "gstin": args.gstin, "port": args.port, "invoice_no": args.invoice_no}, args.tolerance_pct)
                for row in checks:
                    print(f"[reconcile] {row['field']}: container={row['container']} packing={row['packing']:.3f} -> {row['status']}")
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


