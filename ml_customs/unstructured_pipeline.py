"""End-to-end Unstructured-to-Structured Clearance Pipeline:

  [Multi-Sheet Excel / Images / Raw Text]
          |
          +--> Stage 1A: Excel Parser (openpyxl/pandas) -> Sheet-to-Markdown/JSON chunks
          +--> Stage 1B: Image OCR / Vision (PaddleOCR / RapidOCR / VLM) -> Layout + text
          |
          v
  Stage 2: Own Trained Customs Language Model (USI-CLM v1)
           + Local LLM / Balanced Gateway with Pydantic / Outlines (100% valid JSON)
          |
          v
  Stage 3: Validation & Normalization Layer
           (ISO dates, clean numbers, UQC units, NW<=GW, English names, item vectors)
          |
          v
  Stage 4: MongoDB Persistence
           (Clean structured `clearancevectordocs` + `customs_ml_vectors` + raw `clearance_ingestion_audits`)
           + Packing List & Commercial Invoice Excel export

Usage:
  py -m ml_customs.unstructured_pipeline "workbook.xlsx" --container USI-211 --save-mongo
  py -m ml_customs.unstructured_pipeline "packing_photo.jpg" --container USI-211
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import pandas as pd
from pydantic import BaseModel, ConfigDict, Field, field_validator

from .clearance_schema import PackingListItem, SheetSummary, WorkbookExtraction
from .clearance_workbook import (
    CJK,
    NOISE_ROW,
    _cell_text,
    _clean_description,
    _maybe_load_dotenv,
    _number,
    _output_sheet_meta,
    _declared_pl_rows,
    extract_workbook,
    reconcile,
    write_outputs,
)
from .sheet_model import PORTABLE_MODEL_PATH, load_model

DATA_DIR = Path(__file__).resolve().parent / "data"
LOCAL_AUDIT_PATH = DATA_DIR / "clearance_ingestion_audits.jsonl"
EXCEL_EXTS = {".xlsx", ".xlsm", ".xls"}
IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".bmp"}


# ------------------------------------------------------------------ Pydantic Schemas (100% valid JSON)
class RawSheetChunk(BaseModel):
    source_file: str
    sheet_name: str
    chunk_type: str  # "excel_sheet" | "image_ocr" | "raw_text"
    row_count: int = 0
    col_count: int = 0
    markdown_table: str = ""
    json_rows: List[List[str]] = Field(default_factory=list)
    ocr_engine: str = ""


class StructuredLineItem(BaseModel):
    model_config = ConfigDict(extra="ignore")

    receipt: str = ""
    mark: str = ""
    description: str = ""
    chinese_name: str = ""
    material: str = ""
    model_no: str = ""
    hsn_code: str = ""
    uqc: str = "PCS"
    ctn: float = Field(default=0.0, ge=0.0)
    qty_per_ctn: float = Field(default=0.0, ge=0.0)
    qty: float = Field(default=0.0, ge=0.0)
    net_wt_kg: float = Field(default=0.0, ge=0.0)
    gross_wt_kg: float = Field(default=0.0, ge=0.0)
    cbm: float = Field(default=0.0, ge=0.0)
    unit_price_usd: float = Field(default=0.0, ge=0.0)
    amount_usd: float = Field(default=0.0, ge=0.0)
    invoice_date: str = ""

    @field_validator("uqc", mode="before")
    @classmethod
    def _norm_uqc(cls, value: Any) -> str:
        raw = str(value or "PCS").strip().upper()
        if any(k in raw for k in ("DOZ", "打")):
            return "DOZ"
        if any(k in raw for k in ("KG", "公斤", "千克")):
            return "KGS"
        return "PCS"


class StructuredChunkExtraction(BaseModel):
    model_config = ConfigDict(extra="forbid")

    items: List[StructuredLineItem] = Field(default_factory=list)
    detected_date: str = ""
    detected_mark: str = ""
    notes: str = ""


class PipelineResult(BaseModel):
    source_files: List[str]
    container_no: str
    extraction_engine: str
    chunks_count: int
    items: List[PackingListItem]
    shipment_meta: Dict[str, str] = Field(default_factory=dict)
    validation_repairs: List[str] = Field(default_factory=list)
    reconciliation: List[Dict[str, Any]] = Field(default_factory=list)
    vector_payload: Dict[str, Any] = Field(default_factory=dict)
    mongo_status: Dict[str, Any] = Field(default_factory=dict)
    output_files: List[str] = Field(default_factory=list)


# ------------------------------------------------------------------ Stage 1A: Excel -> Markdown/JSON chunks
def parse_excel_to_chunks(path: Path) -> Tuple[List[RawSheetChunk], Dict[str, str], List[Dict[str, str]]]:
    """Convert every worksheet of an Excel workbook into Markdown + JSON chunks."""
    sheets = pd.read_excel(path, sheet_name=None, header=None, dtype=object, engine="openpyxl")
    chunks: List[RawSheetChunk] = []
    shipment_meta: Dict[str, str] = {}
    declared_rows: List[Dict[str, str]] = []

    for sheet_name, df in sheets.items():
        if df.empty:
            continue
        meta = _output_sheet_meta(df)
        if meta is not None:
            for k, v in meta.items():
                shipment_meta.setdefault(k, v)
            declared_rows.extend(_declared_pl_rows(df))
            continue

        json_rows: List[List[str]] = []
        for idx in range(min(len(df), 250)):
            row = [_cell_text(x)[:120] for x in df.iloc[idx].tolist()[:24]]
            if any(row):
                json_rows.append(row)
        if not json_rows:
            continue

        md_lines = [f"### Sheet: {sheet_name}"]
        max_cols = max(len(r) for r in json_rows[:40])
        for i, row in enumerate(json_rows[:40]):
            padded = row + [""] * (max_cols - len(row))
            md_lines.append("| " + " | ".join(c.replace("|", "/") for c in padded) + " |")
            if i == 0:
                md_lines.append("| " + " | ".join("---" for _ in range(max_cols)) + " |")

        chunks.append(
            RawSheetChunk(
                source_file=path.name,
                sheet_name=sheet_name,
                chunk_type="excel_sheet",
                row_count=len(json_rows),
                col_count=max_cols,
                markdown_table="\n".join(md_lines),
                json_rows=json_rows,
            )
        )
    return chunks, shipment_meta, declared_rows


# ------------------------------------------------------------------ Stage 1B: Image OCR / Vision VLM
def extract_image_ocr_chunk(path: Path, allow_vlm: bool = True) -> RawSheetChunk:
    """Extract layout + text from a packing-list/invoice image via PaddleOCR, RapidOCR, or Vision VLM."""
    # 1. Try PaddleOCR locally (zero network)
    try:
        from paddleocr import PaddleOCR  # type: ignore

        ocr = PaddleOCR(use_angle_cls=True, lang="ch", show_log=False)
        res = ocr.ocr(str(path), cls=True)
        lines: List[str] = []
        for page in res or []:
            for entry in page or []:
                txt = str(entry[1][0]).strip() if entry and len(entry) > 1 else ""
                if txt:
                    lines.append(txt)
        if lines:
            return RawSheetChunk(
                source_file=path.name,
                sheet_name=path.stem,
                chunk_type="image_ocr",
                row_count=len(lines),
                col_count=1,
                markdown_table="\n".join(lines),
                json_rows=[[ln] for ln in lines],
                ocr_engine="paddleocr",
            )
    except Exception:
        pass

    # 2. Try RapidOCR locally (zero network)
    try:
        from rapidocr_onnxruntime import RapidOCR  # type: ignore

        engine = RapidOCR()
        result, _ = engine(str(path))
        lines = [str(r[1]).strip() for r in (result or []) if r and len(r) > 1 and str(r[1]).strip()]
        if lines:
            return RawSheetChunk(
                source_file=path.name,
                sheet_name=path.stem,
                chunk_type="image_ocr",
                row_count=len(lines),
                col_count=1,
                markdown_table="\n".join(lines),
                json_rows=[[ln] for ln in lines],
                ocr_engine="rapidocr",
            )
    except Exception:
        pass

    # 3. Vision LLM fallback (OpenAI / Gemini / Ollama VLM via 99%-capped balancer)
    if allow_vlm:
        vlm_text, engine_name = _extract_image_with_vlm(path)
        if vlm_text:
            lines = [ln.strip() for ln in vlm_text.splitlines() if ln.strip()]
            return RawSheetChunk(
                source_file=path.name,
                sheet_name=path.stem,
                chunk_type="image_ocr",
                row_count=len(lines),
                col_count=1,
                markdown_table=vlm_text,
                json_rows=[[ln] for ln in lines],
                ocr_engine=engine_name,
            )

    return RawSheetChunk(
        source_file=path.name,
        sheet_name=path.stem,
        chunk_type="image_ocr",
        markdown_table="",
        ocr_engine="none",
    )


def _extract_image_with_vlm(path: Path) -> Tuple[str, str]:
    from openai import OpenAI
    from .llm_balancer import pick_and_reserve, report_failure

    mime = "image/png" if path.suffix.lower() == ".png" else "image/jpeg"
    b64 = base64.b64encode(path.read_bytes()).decode("ascii")
    data_url = f"data:{mime};base64,{b64}"

    candidates: List[Tuple[str, str, str]] = []
    if os.getenv("OLLAMA_VLM_MODEL"):
        candidates.append(("ollama", os.getenv("OLLAMA_BASE_URL", "http://localhost:11434/v1"), os.getenv("OLLAMA_VLM_MODEL", "qwen2.5vl")))
    if os.getenv("OPENAI_API_KEY"):
        candidates.append(("openai", "https://api.openai.com/v1", os.getenv("OPENAI_VISION_MODEL", "gpt-4o-mini")))
    if os.getenv("GEMINI_API_KEY"):
        candidates.append(("gemini", "https://generativelanguage.googleapis.com/v1beta/openai/", os.getenv("GEMINI_MODEL", "gemini-2.5-flash")))

    prompt = (
        "Read this China-to-India cargo packing list / invoice / product image and output a clean Markdown table "
        "preserving all columns (Mark, Item Name in English + Chinese, CTN, Qty/CTN, Total Qty, Unit, Net Wt KG, Gross Wt KG, CBM, Price USD, Amount USD). "
        "Do not invent numbers."
    )
    tried: set = set()
    while candidates:
        choice = pick_and_reserve(candidates, skip=tried)
        if choice is None:
            break
        provider, base_url, model = choice
        tried.add(provider)
        key = {
            "openai": os.getenv("OPENAI_API_KEY"),
            "gemini": os.getenv("GEMINI_API_KEY"),
            "ollama": os.getenv("OLLAMA_API_KEY", "ollama"),
        }.get(provider, "")
        try:
            client = OpenAI(base_url=base_url, api_key=key, timeout=60.0)
            resp = client.chat.completions.create(
                model=model,
                temperature=0,
                max_tokens=1600,
                messages=[
                    {
                        "role": "user",
                        "content": [
                            {"type": "text", "text": prompt},
                            {"type": "image_url", "image_url": {"url": data_url}},
                        ],
                    }
                ],
            )
            txt = (resp.choices[0].message.content or "").strip()
            if txt:
                return txt, f"vlm:{provider}:{model}"
        except Exception as exc:
            print(f"[pipeline] VLM {provider} unavailable: {exc}")
            report_failure(provider)
    return "", "none"


# ------------------------------------------------------------------ Stage 2: Local LLM + Pydantic JSON enforcement
def extract_chunk_with_structured_llm(chunk: RawSheetChunk) -> Optional[StructuredChunkExtraction]:
    """Force 100% valid Pydantic JSON extraction via Local Ollama / Outlines / Balanced Gateway."""
    import instructor
    from openai import OpenAI
    from .llm_balancer import pick_and_reserve, report_failure
    from .llm_understanding import _providers

    if not chunk.markdown_table.strip():
        return None

    system_msg = (
        "You convert unstructured Chinese/English supplier packing lists, receipts, or OCR tables into clean "
        "Indian Customs Packing List & Commercial Invoice JSON rows. "
        "Every item description MUST be clean UPPERCASE English (keep original Chinese in chinese_name). "
        "Skip totals, subtotals, headers, bank info, and empty rows. Do not invent missing numbers."
    )
    user_msg = f"Source: {chunk.source_file} :: {chunk.sheet_name}\n\n{chunk.markdown_table[:12000]}"

    tried: set = set()
    while True:
        choice = pick_and_reserve(_providers(), skip=tried)
        if choice is None:
            return None
        provider, base_url, model = choice
        tried.add(provider)
        api_key = {
            "openai": os.getenv("OPENAI_API_KEY"),
            "xai": os.getenv("XAI_API_KEY") or os.getenv("GROK_API_KEY"),
            "nvidia": os.getenv("NVIDIA_API_KEY"),
            "gemini": os.getenv("GEMINI_API_KEY"),
            "groq": os.getenv("GROQ_API_KEY"),
            "ollama": os.getenv("OLLAMA_API_KEY", "ollama"),
        }.get(provider, "")
        try:
            if provider == "ollama":
                from ollama import Client as OllamaClient

                OllamaClient(host=base_url.removesuffix("/v1"), timeout=6).list()
            client = instructor.from_openai(OpenAI(base_url=base_url, api_key=api_key, timeout=60.0), mode=instructor.Mode.JSON)
            return client.chat.completions.create(
                model=model,
                response_model=StructuredChunkExtraction,
                temperature=0,
                messages=[
                    {"role": "system", "content": system_msg},
                    {"role": "user", "content": user_msg},
                ],
            )
        except Exception as exc:
            print(f"[pipeline] structured LLM {provider} failed: {exc}")
            report_failure(provider)


# ------------------------------------------------------------------ Stage 3: Validation, Normalization & Vectors
def _load_portable_lexicon() -> Tuple[Dict[str, Dict[str, Any]], Dict[str, float]]:
    try:
        data = json.loads(PORTABLE_MODEL_PATH.read_text(encoding="utf-8"))
        return data.get("bilingualLexicon", {}), data.get("tokenIdf", {})
    except (OSError, json.JSONDecodeError):
        return {}, {}


def normalize_iso_date(raw: str) -> str:
    s = _cell_text(raw)
    if not s:
        return ""
    m = re.search(r"(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})", s)
    if m:
        return f"{int(m.group(1)):04d}-{int(m.group(2)):02d}-{int(m.group(3)):02d}"
    m2 = re.search(r"(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})", s)
    if m2:
        return f"{int(m2.group(3)):04d}-{int(m2.group(2)):02d}-{int(m2.group(1)):02d}"
    return s


def validate_and_normalize_items(
    items: List[PackingListItem],
    shipment_meta: Dict[str, str],
) -> Tuple[List[PackingListItem], List[str]]:
    """Strict validation & normalization layer: dates, numbers, UQC, NW<=GW, local bilingual lexicon."""
    lexicon, _ = _load_portable_lexicon()
    repairs: List[str] = []

    if shipment_meta.get("date"):
        norm_dt = normalize_iso_date(shipment_meta["date"])
        if norm_dt != shipment_meta["date"]:
            repairs.append(f"Normalized invoice date '{shipment_meta['date']}' -> '{norm_dt}'")
            shipment_meta["date"] = norm_dt

    cleaned: List[PackingListItem] = []
    for item in items:
        desc = _clean_description(item.description)
        if not desc or NOISE_ROW.search(desc):
            repairs.append(f"Dropped noise row from {item.source_sheet}#{item.source_row}: '{item.description}'")
            continue

        # Local bilingual lookup (0 API calls)
        if CJK.search(desc) and desc in lexicon:
            entry = lexicon[desc]
            item.chinese_name = item.chinese_name or desc
            desc = entry["en"]
            if not item.hsn_code and entry.get("hsn"):
                item.hsn_code = entry["hsn"]
            if not item.material and entry.get("mat"):
                item.material = entry["mat"]
            repairs.append(f"Local USI-CLM lexicon translated '{item.chinese_name}' -> '{desc}'")

        item.description = desc.upper() if not CJK.search(desc) else desc
        item.ctn = round(max(0.0, float(item.ctn or 0.0)), 3)
        item.qty_per_ctn = round(max(0.0, float(item.qty_per_ctn or 0.0)), 3)
        item.qty = round(max(0.0, float(item.qty or 0.0)), 3)
        if item.qty == 0 and item.ctn > 0 and item.qty_per_ctn > 0:
            item.qty = round(item.ctn * item.qty_per_ctn, 3)
        item.net_wt_kg = round(max(0.0, float(item.net_wt_kg or 0.0)), 3)
        item.gross_wt_kg = round(max(0.0, float(item.gross_wt_kg or 0.0)), 3)
        if item.net_wt_kg > 0 and item.gross_wt_kg > 0 and item.net_wt_kg > item.gross_wt_kg:
            item.net_wt_kg, item.gross_wt_kg = item.gross_wt_kg, item.net_wt_kg
            repairs.append(f"Swapped NW>GW on {item.source_sheet}#{item.source_row} ({item.description})")
        item.cbm = round(max(0.0, float(item.cbm or 0.0)), 4)
        item.unit_price_usd = round(max(0.0, float(item.unit_price_usd or 0.0)), 4)
        if item.amount_usd == 0 and item.unit_price_usd > 0:
            bill_qty = item.net_wt_kg if item.uqc == "KGS" and item.net_wt_kg > 0 else item.qty
            item.amount_usd = round(bill_qty * item.unit_price_usd, 2)
        else:
            item.amount_usd = round(max(0.0, float(item.amount_usd or 0.0)), 2)
        cleaned.append(item)
    return cleaned, repairs


def build_vector_payload(container_no: str, items: Sequence[PackingListItem]) -> Dict[str, Any]:
    """Build ClearanceVectorDoc-compatible semantic vector payload using learned token IDF."""
    _, token_idf = _load_portable_lexicon()
    semantic_parts = [container_no] + [
        f"{it.mark} {it.description} {it.chinese_name} {it.material} {it.hsn_code}"
        for it in items
    ]
    semantic_text = re.sub(r"\s+", " ", " ".join(semantic_parts)).strip()

    counts: Dict[str, int] = {}
    for tok in re.findall(r"[A-Z0-9]{2,}|[\u4e00-\u9fff]{2,}", semantic_text.upper()):
        counts[tok] = counts.get(tok, 0) + 1
    scored = {tok: tf * token_idf.get(tok, 1.5) for tok, tf in counts.items()}
    top = sorted(scored.items(), key=lambda kv: -kv[1])[:64]
    max_w = max((w for _, w in top), default=1.0)
    token_weights = {k: round(w / max_w, 4) for k, w in top}

    total_ctn = sum(x.ctn for x in items)
    total_qty = sum(x.qty for x in items)
    total_nw = sum(x.net_wt_kg for x in items)
    total_gw = sum(x.gross_wt_kg for x in items)
    total_cbm = sum(x.cbm for x in items)
    total_usd = sum(x.amount_usd for x in items)
    hsn_set = {x.hsn_code for x in items if x.hsn_code}

    return {
        "semanticText": semantic_text[:8000],
        "tokenWeights": token_weights,
        "featureVector": [
            len(items),
            round(total_ctn),
            round(total_qty),
            round(total_nw, 2),
            round(total_gw, 2),
            round(total_cbm, 3),
            round(total_usd, 2),
            len(hsn_set),
            0,
            round(total_gw / total_cbm, 1) if total_cbm > 0 else 0.0,
        ],
        "totalCtn": round(total_ctn),
        "totalQty": round(total_qty),
        "totalNetWtKg": round(total_nw, 2),
        "totalGrossWtKg": round(total_gw, 2),
        "totalCbm": round(total_cbm, 3),
        "totalUsd": round(total_usd, 2),
        "uniqueHsnCount": len(hsn_set),
        "updatedAt": datetime.now(timezone.utc).isoformat(),
    }


# ------------------------------------------------------------------ Stage 4: MongoDB (Clean + Raw Audit Trail)
def save_to_mongodb(
    container_no: str,
    source_files: List[Path],
    chunks: List[RawSheetChunk],
    items: List[PackingListItem],
    shipment_meta: Dict[str, str],
    vector_payload: Dict[str, Any],
    repairs: List[str],
    reconciliation: List[Dict[str, Any]],
    engine_name: str,
) -> Dict[str, Any]:
    now = datetime.now(timezone.utc)
    clean_container = (container_no or shipment_meta.get("container_no") or source_files[0].stem).strip().upper()

    file_hashes = {
        p.name: hashlib.sha256(p.read_bytes()).hexdigest()[:16]
        for p in source_files if p.exists() and p.is_file()
    }
    web_items = [
        {
            "sno": idx,
            "receipt": it.receipt,
            "mark": it.mark,
            "originalDescription": it.chinese_name or it.description,
            "description": it.description,
            "chineseName": it.chinese_name,
            "material": it.material,
            "modelNo": it.model_no,
            "hsnCode": it.hsn_code,
            "uqc": it.uqc,
            "ctn": it.ctn,
            "qtyPerCtn": it.qty_per_ctn,
            "qty": it.qty,
            "netWtKg": it.net_wt_kg,
            "grossWtKg": it.gross_wt_kg,
            "cbm": it.cbm,
            "unitPriceUsd": it.unit_price_usd,
            "bisRNumber": "",
            "sourceTag": f"{it.source_sheet}#{it.source_row}",
        }
        for idx, it in enumerate(items, start=1)
    ]

    audit_record = {
        "containerNo": clean_container,
        "ingestedAt": now.isoformat(),
        "extractionEngine": engine_name,
        "sourceFiles": [{"fileName": k, "sha256Prefix": v} for k, v in file_hashes.items()],
        "chunksCount": len(chunks),
        "rawChunks": [
            {
                "sourceFile": c.source_file,
                "sheetName": c.sheet_name,
                "chunkType": c.chunk_type,
                "ocrEngine": c.ocr_engine,
                "rowCount": c.row_count,
                "markdownPreview": c.markdown_table[:4000],
            }
            for c in chunks
        ],
        "validationRepairs": repairs[:200],
        "reconciliation": reconciliation,
        "extractedItemCount": len(web_items),
        "totals": {
            "ctn": vector_payload["totalCtn"],
            "qty": vector_payload["totalQty"],
            "netWtKg": vector_payload["totalNetWtKg"],
            "grossWtKg": vector_payload["totalGrossWtKg"],
            "cbm": vector_payload["totalCbm"],
            "usd": vector_payload["totalUsd"],
        },
    }

    # Always write local JSONL audit backup so zero ingestion history is ever lost.
    LOCAL_AUDIT_PATH.parent.mkdir(parents=True, exist_ok=True)
    with LOCAL_AUDIT_PATH.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(audit_record, ensure_ascii=False) + "\n")

    try:
        from .mongo_sync import get_mongo_db

        client, db = get_mongo_db(timeout_ms=6000)
        if db is None:
            return {"saved": False, "reason": "MONGO_URI not configured", "localAudit": str(LOCAL_AUDIT_PATH)}
        try:
            from ml_customs.crypto_utils import encrypt_doc_fields, encrypt_json, encrypt_string

            enc_web_items = [encrypt_doc_fields(dict(it)) if isinstance(it, dict) else it for it in web_items]
            # 1. Clean structured collection (`clearancevectordocs` — matches Mongoose ClearanceVectorDoc, E2EE encrypted)
            db["clearancevectordocs"].update_one(
                {"containerNo": clean_container},
                {
                    "$set": {
                        "containerNo": clean_container,
                        "status": "Draft",
                        "isDelivered": False,
                        "header": encrypt_json({
                            "invoiceNo": shipment_meta.get("invoice_no", ""),
                            "invoiceDate": shipment_meta.get("date", ""),
                            "blNo": shipment_meta.get("bl_no", ""),
                            "vessel": shipment_meta.get("vessel", ""),
                            "exporterText": shipment_meta.get("exporter", ""),
                            "consigneeText": shipment_meta.get("consignee", ""),
                            "portOfDischarge": shipment_meta.get("port", ""),
                        }),
                        "items": enc_web_items,
                        "vectorData": encrypt_json(vector_payload),
                        "updatedBy": "usi_clm_pipeline",
                        "updatedAt": now,
                    },
                    "$inc": {"revisionCount": 1},
                    "$setOnInsert": {"createdAt": now},
                },
                upsert=True,
            )
            # 2. Vector store mirror (`customs_ml_vectors`, E2EE encrypted)
            db["customs_ml_vectors"].update_one(
                {"recordType": "clearance_container_vector", "containerNo": clean_container},
                {
                    "$set": {
                        "recordType": "clearance_container_vector",
                        "containerNo": clean_container,
                        "itemCount": len(web_items),
                        "semanticText": encrypt_string(str(vector_payload.get("semanticText") or "")),
                        "tokenWeights": encrypt_json(vector_payload.get("tokenWeights")),
                        "featureVector": encrypt_json(vector_payload.get("featureVector")),
                        "totals": encrypt_json(audit_record.get("totals")),
                        "updatedAt": now,
                    }
                },
                upsert=True,
            )
            # 3. Raw audit trail (`clearance_ingestion_audits`, E2EE encrypted)
            db["clearance_ingestion_audits"].insert_one({**encrypt_doc_fields(audit_record), "ingestedAt": now})
            return {
                "saved": True,
                "containerNo": clean_container,
                "collections": ["clearancevectordocs", "customs_ml_vectors", "clearance_ingestion_audits"],
                "localAudit": str(LOCAL_AUDIT_PATH),
            }
        finally:
            if client is not None:
                client.close()
    except ImportError:
        return {"saved": False, "reason": "pymongo not installed (pip install pymongo)", "localAudit": str(LOCAL_AUDIT_PATH)}
    except Exception as exc:
        return {"saved": False, "reason": str(exc), "localAudit": str(LOCAL_AUDIT_PATH)}


# ------------------------------------------------------------------ Orchestrator
def run_pipeline(
    inputs: Sequence[Path],
    container_no: str = "",
    output_dir: Optional[Path] = None,
    allow_ai: bool = True,
    save_mongo: bool = False,
    consignee: Optional[Dict[str, str]] = None,
    container_totals: Optional[Dict[str, float]] = None,
) -> PipelineResult:
    all_chunks: List[RawSheetChunk] = []
    all_items: List[PackingListItem] = []
    all_summaries: List[SheetSummary] = []
    shipment_meta: Dict[str, str] = {}
    declared_items: List[Dict[str, str]] = []
    engines_used: List[str] = []

    for src in inputs:
        ext = src.suffix.lower()
        if ext in EXCEL_EXTS:
            chunks, meta, decl = parse_excel_to_chunks(src)
            all_chunks.extend(chunks)
            for k, v in meta.items():
                shipment_meta.setdefault(k, v)
            declared_items.extend(decl)
            extracted = extract_workbook(src, allow_ai=allow_ai)
            all_items.extend(extracted.packing_list_items)
            all_summaries.extend(extracted.sheet_summaries)
            engines_used.append("usi_clm_excel" if load_model() is not None else "semantic_excel")
        elif ext in IMAGE_EXTS:
            chunk = extract_image_ocr_chunk(src, allow_vlm=allow_ai)
            all_chunks.append(chunk)
            engines_used.append(f"image_{chunk.ocr_engine}")
            if chunk.markdown_table and allow_ai:
                structured = extract_chunk_with_structured_llm(chunk)
                if structured:
                    for idx, row in enumerate(structured.items, start=1):
                        all_items.append(
                            PackingListItem(
                                source_sheet=src.name,
                                source_row=idx,
                                mark=row.mark or structured.detected_mark or src.stem,
                                receipt=row.receipt,
                                description=row.description or row.chinese_name,
                                chinese_name=row.chinese_name,
                                material=row.material,
                                model_no=row.model_no,
                                ctn=row.ctn,
                                qty_per_ctn=row.qty_per_ctn,
                                qty=row.qty,
                                uqc=row.uqc,
                                net_wt_kg=row.net_wt_kg,
                                gross_wt_kg=row.gross_wt_kg,
                                cbm=row.cbm,
                                unit_price_usd=row.unit_price_usd,
                                amount_usd=row.amount_usd,
                                hsn_code=row.hsn_code,
                            )
                        )
                    engines_used.append("pydantic_llm")

    clean_items, repairs = validate_and_normalize_items(all_items, shipment_meta)
    final_container = (container_no or shipment_meta.get("container_no") or inputs[0].stem).strip().upper()

    combined = WorkbookExtraction(
        source_file=inputs[0].name,
        packing_list_items=clean_items,
        sheet_summaries=all_summaries,
        total_ctn=sum(x.ctn for x in clean_items),
        total_qty=sum(x.qty for x in clean_items),
        total_net_wt_kg=sum(x.net_wt_kg for x in clean_items),
        total_gross_wt_kg=sum(x.gross_wt_kg for x in clean_items),
        total_cbm=sum(x.cbm for x in clean_items),
        total_amount_usd=sum(x.amount_usd for x in clean_items),
        review_sheets=[x.sheet_name for x in all_summaries if x.needs_review],
        shipment_meta=shipment_meta,
        declared_items=declared_items,
        declared_totals={k: v for k, v in (container_totals or {}).items() if v > 0},
    )
    recon = reconcile(combined)
    vec_payload = build_vector_payload(final_container, clean_items)

    out_files: List[str] = []
    if output_dir is not None:
        out_files = [str(p) for p in write_outputs(combined, output_dir, consignee=consignee)]

    mongo_status: Dict[str, Any] = {"saved": False, "reason": "skipped (pass --save-mongo to write to MongoDB)"}
    if save_mongo:
        mongo_status = save_to_mongodb(
            final_container,
            list(inputs),
            all_chunks,
            clean_items,
            shipment_meta,
            vec_payload,
            repairs,
            recon,
            "+".join(dict.fromkeys(engines_used)) or "none",
        )

    return PipelineResult(
        source_files=[str(p) for p in inputs],
        container_no=final_container,
        extraction_engine="+".join(dict.fromkeys(engines_used)) or "none",
        chunks_count=len(all_chunks),
        items=clean_items,
        shipment_meta=shipment_meta,
        validation_repairs=repairs,
        reconciliation=recon,
        vector_payload=vec_payload,
        mongo_status=mongo_status,
        output_files=out_files,
    )


def main() -> int:
    _maybe_load_dotenv()
    parser = argparse.ArgumentParser(description="Unstructured Excel/Image -> USI-CLM/LLM+Pydantic -> Validate -> MongoDB + PL/CI")
    parser.add_argument("inputs", nargs="+", help="One or more .xlsx/.xlsm or image files")
    parser.add_argument("--container", default="", help="Container / shipment number")
    parser.add_argument("--output-dir", default="", help="Optional output folder for PL/CI Excel")
    parser.add_argument("--save-mongo", action="store_true", help="Write clean structured collection + raw audit trail to MongoDB")
    parser.add_argument("--no-ai", action="store_true", help="Offline mode: use trained USI-CLM model + local OCR only")
    parser.add_argument("--customer", default="")
    parser.add_argument("--port", default="")
    args = parser.parse_args()

    paths = [Path(p).expanduser().resolve() for p in args.inputs]
    out_dir = Path(args.output_dir).expanduser().resolve() if args.output_dir else None
    res = run_pipeline(
        paths,
        container_no=args.container,
        output_dir=out_dir,
        allow_ai=not args.no_ai,
        save_mongo=args.save_mongo,
        consignee={"name": args.customer, "port": args.port},
    )
    print(json.dumps({
        "container_no": res.container_no,
        "engine": res.extraction_engine,
        "chunks": res.chunks_count,
        "items": len(res.items),
        "repairs": len(res.validation_repairs),
        "totals": res.vector_payload.get("featureVector"),
        "reconciliation": res.reconciliation,
        "mongo": res.mongo_status,
        "outputs": res.output_files,
    }, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
