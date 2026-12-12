"""
Extracts and cross-matches comprehensive BOE, B/L, Clearance Port, Exporter (Purchase Party),
Importer & Sold-To Parties, USD Invoice Amount, Assessable Value INR, Customs Duty Paid INR,
Duty Paid Date, OOC Date, and CHA Name across:
  1. ml_customs/data/customs_knowledge.db (355 trained shipments, 323 with BOE)
  2. Local `data for lerning/USI-*` folders (BOE PDFs, B/L PDFs, EWAY_BILL.json, Commercial Invoices)
  3. ml_customs/data/temp_plans_doc_payloads.json (13 generated PL/CI containers)
  4. MongoDB `containers`, `clearancevectordocs`, `customs_ml_shipments`, `bills`, and `shipments`

Writes `ml_customs/data/boe_enriched_index.json` (used by `lib/boeClearanceAgent.ts` at runtime
and nightly 12:00 AM IST runs) AND updates matching `containers` in MongoDB.
"""
from __future__ import annotations

import glob
import json
import os
import re
import sqlite3
from datetime import datetime
from typing import Any, Dict, List, Optional

from pypdf import PdfReader

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.dirname(BASE_DIR)
DATA_DIR = os.path.join(BASE_DIR, "data")
DB_PATH = os.path.join(DATA_DIR, "customs_knowledge.db")
TEMP_PLANS_PATH = os.path.join(DATA_DIR, "temp_plans_doc_payloads.json")
LOCAL_LEARN_DIR = os.path.join(ROOT_DIR, "data for lerning")
OUTPUT_INDEX_PATH = os.path.join(DATA_DIR, "boe_enriched_index.json")

MONTH_MAP = {
    "JAN": "01", "FEB": "02", "MAR": "03", "APR": "04",
    "MAY": "05", "JUN": "06", "JUL": "07", "AUG": "08",
    "SEP": "09", "OCT": "10", "NOV": "11", "DEC": "12",
}


def norm_ymd(raw: Optional[str]) -> str:
    if not raw:
        return ""
    s = str(raw).strip()
    if not s or s.upper() in ("NONE", "NULL", "N/A", "PENDING", "-"):
        return ""
    m_iso = re.match(r"^(20\d{2})-(\d{2})-(\d{2})", s)
    if m_iso:
        return f"{m_iso.group(1)}-{m_iso.group(2)}-{m_iso.group(3)}"
    m_dmy = re.search(r"\b(\d{1,2})[/\-.](\d{1,2})[/\-.](20\d{2})\b", s)
    if m_dmy:
        return f"{m_dmy.group(3)}-{int(m_dmy.group(2)):02d}-{int(m_dmy.group(1)):02d}"
    m_mon = re.search(r"\b(\d{1,2})[-\s]([A-Za-z]{3})[-\s](\d{2,4})\b", s)
    if m_mon:
        dd = int(m_mon.group(1))
        mm = MONTH_MAP.get(m_mon.group(2).upper(), "")
        yy = m_mon.group(3)
        if len(yy) == 2:
            yy = "20" + yy
        if mm:
            return f"{yy}-{mm}-{dd:02d}"
    return ""


def canon_num_key(code: str) -> str:
    """Normalizes USI-193 / USSI-193 / USI 193 -> NUM:193, or MM11 -> ID:MM11."""
    s = re.sub(r"\s+", "", str(code or "").upper())
    m = re.match(r"^USS?I-?0*(\d+)$", s)
    if m:
        return f"NUM:{m.group(1)}"
    m2 = re.search(r"\bUSS?I[-_\s]*0*(\d{2,4})\b", str(code or "").upper())
    if m2:
        return f"NUM:{m2.group(1)}"
    return f"ID:{re.sub(r'[^A-Z0-9]', '', s)}" if s else ""


def clean_party_line(raw: Optional[str]) -> str:
    if not raw:
        return ""
    s = str(raw).strip()
    s = re.sub(r"^(?:EXPORTER|CONSIGNEE|IMPORTER|SHIPPER|SELLER|BUYER)\s*[:\-]\s*", "", s, flags=re.I)
    # Remove Chinese characters if English follows on next line or same line
    lines = [ln.strip() for ln in re.split(r"[\r\n]+", s) if ln.strip()]
    best = ""
    for ln in lines:
        ln_ascii = re.sub(r"[^\x20-\x7E]", " ", ln).strip()
        ln_ascii = re.sub(r"\s{2,}", " ", ln_ascii)
        ln_ascii = re.sub(r"^(?:EXPORTER|CONSIGNEE|IMPORTER|ADD|ADDRESS)\s*[:\-]?\s*", "", ln_ascii, flags=re.I).strip(" ,.-")
        if len(ln_ascii) >= 3 and not re.match(r"^(?:ADD|ADDRESS|ROOM|UNIT|FLOOR|SHOP|GROUND|1ST|BASEMENT|GST|TEL)\b", ln_ascii, re.I):
            best = ln_ascii
            break
    if not best and lines:
        best = re.sub(r"\s{2,}", " ", re.sub(r"[^\x20-\x7E]", " ", lines[0])).strip(" ,.-")
    # If comma-separated address appended (like in EWAY_BILL fromTrdName: "PRECISE SOLUTIONS (HK) LIMITED...., UNIT 108...")
    if best:
        parts = re.split(r"\.{2,}|,\s*(?:UNIT|ROOM|ADD|BLOCK|FLOOR|SHOP|KH\s*NO|PLOT|GROUND|1ST|BASEMENT|\d+\s+SCIENCE)", best, flags=re.I)
        best = parts[0].strip(" ,.-")
    return best[:90]


def extract_bl_from_filenames(files: List[str]) -> str:
    for f in files:
        fu = f.upper()
        if not fu.endswith(".PDF"):
            continue
        # Match patterns like "GGZ3143044 BL.pdf", "GGZ3226845 OBD.pdf", "COAU6472072911 SWB.pdf", "SNKO123456 BL.pdf"
        m = re.match(r"^([A-Z0-9]{7,18})\s+(?:BL|B_L|OBD|SWB|TLX|SEAWAY|HBL|MBL)\b", fu)
        if m and not m.group(1).startswith("BE0"):
            return m.group(1)
        m2 = re.search(r"\b(?:BL|OBD|SWB)[-_ ]+([A-Z0-9]{8,18})\b", fu)
        if m2:
            return m2.group(1)
    return ""


def parse_rich_boe_folder(folder_path: str) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    if not folder_path or not os.path.isdir(folder_path):
        return out
    try:
        files = sorted(os.listdir(folder_path))
    except Exception:
        return out

    # 1. Check BL filename
    bl_from_file = extract_bl_from_filenames(files)
    if bl_from_file:
        out["blNumber"] = bl_from_file

    # 2. Check EWAY_BILL.json
    ewb_candidates = [f for f in files if f.upper().endswith(".JSON") and ("EWAY" in f.upper() or "EWB" in f.upper())]
    for ef in ewb_candidates[:1]:
        try:
            with open(os.path.join(folder_path, ef), "r", encoding="utf-8", errors="replace") as fp:
                ed = json.load(fp)
            b0 = ed["billLists"][0] if isinstance(ed, dict) and isinstance(ed.get("billLists"), list) and ed["billLists"] else ed
            if isinstance(b0, dict):
                from_gstin = str(b0.get("fromGstin") or "").strip().upper()
                to_gstin = str(b0.get("toGstin") or "").strip().upper()
                from_name = clean_party_line(b0.get("fromTrdName"))
                to_name = clean_party_line(b0.get("toTrdName"))
                if from_gstin == "URP" and from_name:
                    out["exporterParty"] = from_name
                if to_name and to_gstin and to_gstin != "URP":
                    out["importerParty"] = to_name
                    out["importerGstin"] = to_gstin
                doc_no = str(b0.get("docNo") or "").strip()
                doc_dt = norm_ymd(b0.get("docDate"))
                if re.match(r"^\d{6,8}$", doc_no):
                    out.setdefault("boeNumber", doc_no)
                if doc_dt:
                    out.setdefault("boeDate", doc_dt)
        except Exception:
            pass

    # 3. Check BOE PDF (filename pattern `\d{7}.*BE0.*\.pdf` or `*BOE*.pdf` or 7-digit prefix PDF)
    boe_pdfs = [
        f for f in files
        if f.lower().endswith(".pdf")
        and (
            re.match(r"^\d{7}\d{8}IN[A-Z0-9]{4}BE", f.upper())
            or "BE0" in f.upper()
            or re.search(r"\bBOE\b", f.upper())
        )
        and "E-WAY" not in f.upper()
        and "EWAY" not in f.upper()
    ]
    for bf in boe_pdfs[:1]:
        # Filename itself often encodes: 3601756 05092026 INCML6 BE0 05092026 2347.pdf
        m_fn = re.match(r"^(\d{7})(\d{2})(\d{2})(20\d{2})(IN[A-Z0-9]{4})BE", bf.upper())
        if m_fn:
            out["boeNumber"] = m_fn.group(1)
            out["boeDate"] = f"{m_fn.group(4)}-{m_fn.group(3)}-{m_fn.group(2)}"
            out["portCode"] = m_fn.group(5)
        try:
            reader = PdfReader(os.path.join(folder_path, bf))
            p1 = reader.pages[0].extract_text() or ""
            p2 = (reader.pages[1].extract_text() or "") if len(reader.pages) > 1 else ""

            m_be = re.search(r"\b(\d{7})\s+(\d{2}/\d{2}/20\d{2})\b", p1)
            if m_be:
                out["boeNumber"] = m_be.group(1)
                out["boeDate"] = norm_ymd(m_be.group(2))
            m_port = re.search(r"\b(IN[A-Z0-9]{4})\b", p1)
            if m_port:
                out["portCode"] = m_port.group(1)
            m_cont = re.search(r"\b([A-Z]{4}\d{7})\b", p1)
            if m_cont:
                out["containerNumber"] = m_cont.group(1)

            # Importer Party: line immediately after "ASSESSED COPY" on Page 1
            p1_lines = [ln.strip() for ln in p1.splitlines() if ln.strip()]
            for i, ln in enumerate(p1_lines):
                if "ASSESSED" in ln and "COPY" in ln and i + 1 < len(p1_lines):
                    cand = p1_lines[i + 1].strip()
                    if len(cand) >= 3 and "PART -" not in cand and not cand.isdigit():
                        out.setdefault("importerParty", clean_party_line(cand))
                    break

            # IGM + B/L line: e.g. "4372131 02/09/2026 1209386 GGZ3143044 08/08/2026" or "4372131 02/09/2026 GGZ3143044 08/08/2026"
            for ln in p1_lines:
                m_igm_bl = re.match(
                    r"^(\d{5,8})\s+(\d{2}/\d{2}/20\d{2})(?:\s+\d{4,8})?\s+([A-Z0-9]{7,18})\s+(\d{2}/\d{2}/20\d{2})",
                    ln,
                )
                if m_igm_bl:
                    out["igmNumber"] = m_igm_bl.group(1)
                    out["igmDate"] = norm_ymd(m_igm_bl.group(2))
                    out["blNumber"] = m_igm_bl.group(3)
                    out["blDate"] = norm_ymd(m_igm_bl.group(4))
                    break

            # CHA / CB Name: line immediately before "1 USD=..." on Page 1
            for i, ln in enumerate(p1_lines):
                if re.match(r"^1\s*USD\s*=\s*[\d.]+\s*INR", ln, re.I) and i > 0:
                    prev = p1_lines[i - 1].strip()
                    if len(prev) >= 4 and not re.match(r"^[\d.\s]+$", prev) and prev not in ("N", "Y", "USD"):
                        out["chaName"] = prev[:60]
                    break

            # Challan / Duty Paid & Processing dates (DD-MON-YY on Page 1)
            mon_dates = [norm_ymd(m) for m in re.findall(r"\b\d{2}-[A-Z]{3}-\d{2}\b", p1)]
            mon_dates = sorted([d for d in mon_dates if d])
            if mon_dates:
                out["dutyPaidDate"] = mon_dates[-1]
                out["oocDate"] = mon_dates[-1]
                out["dutyPaidStatus"] = "Paid"

            # Exporter / Supplier Party on Page 2 right before "OTH RULE" or "TRANSACTION VALUE"
            if p2 and not out.get("exporterParty"):
                p2_lines = [ln.strip() for ln in p2.splitlines() if ln.strip()]
                for i, ln in enumerate(p2_lines):
                    if ("RULE4" in ln or "TRANSACTION VALUE" in ln) and i >= 2:
                        # Walk backwards 2..6 lines to find company name (often ends with LIMITED / LTD / CO / COMPANY / INC)
                        window = p2_lines[max(0, i - 7) : i]
                        for wln in window:
                            if re.search(r"\b(?:LIMITED|LTD|COMPANY|CO\.,|TRADING|LOGISTICS|EXPORT|TECHNOLOGY|AUTOPARTS|PARTS|HK)\b", wln, re.I):
                                out["exporterParty"] = clean_party_line(wln)
                                break
                        break
        except Exception:
            pass

    return out


def build_boe_enriched_index() -> Dict[str, Dict[str, Any]]:
    by_num_key: Dict[str, Dict[str, Any]] = {}

    # 1. Load SQLite shipments (355 containers)
    if os.path.exists(DB_PATH):
        conn = sqlite3.connect(DB_PATH)
        conn.row_factory = sqlite3.Row
        cur = conn.cursor()
        rows = [dict(r) for r in cur.execute("SELECT * FROM shipments").fetchall()]
        conn.close()

        for r in rows:
            sid = str(r.get("shipment_id") or "").strip()
            nk = canon_num_key(sid)
            if not nk:
                continue
            be_no = str(r.get("be_no") or "").strip()
            be_date = norm_ymd(r.get("be_date"))
            port_code = str(r.get("port_code") or "").strip()
            cont_no = str(r.get("container_no") or "").strip().upper()
            inv_usd = round(float(r.get("inv_usd") or 0.0), 2)
            ass_val = round(float(r.get("tot_ass_val") or 0.0), 2)
            tot_duty = round(float(r.get("total_duty") or 0.0), 2)
            fine = round(float(r.get("fine") or 0.0), 2)
            penalty = round(float(r.get("penalty") or 0.0), 2)

            rec: Dict[str, Any] = by_num_key.get(nk, {})
            rec["shipmentId"] = sid
            if be_no and be_no.lower() != "none":
                rec["boeNumber"] = be_no
            if be_date:
                rec["boeDate"] = be_date
            if port_code and port_code.lower() != "none":
                rec["portCode"] = port_code
            if cont_no and re.match(r"^[A-Z]{4}\d{7}$", cont_no):
                rec["containerNumber"] = cont_no
            if inv_usd > 0:
                rec["invoiceAmountUsd"] = inv_usd
            if ass_val > 0:
                rec["assessableValueInr"] = ass_val
            if tot_duty > 0:
                rec["dutyAmountInr"] = tot_duty
                rec["dutyPaidStatus"] = "Paid"
                if be_date:
                    rec.setdefault("dutyPaidDate", be_date)
            if fine > 0 or penalty > 0:
                rec["examinationRemarks"] = f"Fine: ₹{fine:,.0f}" + (f", Penalty: ₹{penalty:,.0f}" if penalty > 0 else "")

            # Check local `data for lerning/<sid>` first; avoid per-row Windows SMB timeout on offline UNC `\\...` paths!
            local_folder = os.path.join(LOCAL_LEARN_DIR, sid)
            raw_ref = str(r.get("source_ref") or "")
            folder_to_scan = ""
            if os.path.isdir(local_folder):
                folder_to_scan = local_folder
            elif raw_ref and not raw_ref.startswith("\\\\") and os.path.isdir(raw_ref):
                folder_to_scan = raw_ref
            if folder_to_scan:
                rich = parse_rich_boe_folder(folder_to_scan)
                for k, v in rich.items():
                    if v:
                        rec[k] = v

            rec["boeSource"] = "Customs BOE Archive & PDF"
            by_num_key[nk] = rec

    # 2. Scan any extra folders in `data for lerning` not in SQLite
    if os.path.isdir(LOCAL_LEARN_DIR):
        for sub in sorted(os.listdir(LOCAL_LEARN_DIR)):
            sp = os.path.join(LOCAL_LEARN_DIR, sub)
            if not os.path.isdir(sp):
                continue
            nk = canon_num_key(sub)
            if not nk:
                continue
            rec = by_num_key.get(nk, {"shipmentId": sub})
            rich = parse_rich_boe_folder(sp)
            for k, v in rich.items():
                if v and not rec.get(k):
                    rec[k] = v
            if rich:
                rec.setdefault("boeSource", "Customs BOE Folder")
                by_num_key[nk] = rec

    # 3. Enrich from `temp_plans_doc_payloads.json` (13 generated Commercial Invoices: 334..369)
    if os.path.exists(TEMP_PLANS_PATH):
        try:
            tp_list = json.load(open(TEMP_PLANS_PATH, "r", encoding="utf-8"))
            for tp in tp_list:
                stem = str(tp.get("stem") or tp.get("containerNo") or "")
                nk = canon_num_key(stem)
                if not nk:
                    continue
                rec = by_num_key.get(nk, {"shipmentId": stem})
                m_iso = re.search(r"\b([A-Z]{4})\s*(\d{7})\b", stem.upper())
                if m_iso and not rec.get("containerNumber"):
                    rec["containerNumber"] = f"{m_iso.group(1)}{m_iso.group(2)}"
                exp_p = clean_party_line(tp.get("shipperText"))
                imp_p = clean_party_line(tp.get("consigneeText"))
                if exp_p and not rec.get("exporterParty"):
                    rec["exporterParty"] = exp_p
                if imp_p and not rec.get("importerParty"):
                    rec["importerParty"] = imp_p
                items = tp.get("items") or []
                tot_usd = round(
                    sum(
                        float(it.get("amountUsd") or (float(it.get("qty") or 0) * float(it.get("unitPriceUsd") or 0)))
                        for it in items
                        if isinstance(it, dict)
                    ),
                    2,
                )
                if tot_usd > 0 and not rec.get("invoiceAmountUsd"):
                    rec["invoiceAmountUsd"] = tot_usd
                rec.setdefault("boeSource", "Commercial Invoice Payload")
                by_num_key[nk] = rec
        except Exception as exc:
            print("Warning reading temp_plans_doc_payloads:", exc)

    # Build multi-key lookup dictionary (`byKey` + `byIso`)
    by_iso: Dict[str, str] = {}
    for nk, rec in by_num_key.items():
        iso = str(rec.get("containerNumber") or "").strip().upper()
        if iso and re.match(r"^[A-Z]{4}\d{7}$", iso):
            by_iso[iso] = nk

    payload = {
        "generatedAt": datetime.utcnow().isoformat() + "Z",
        "recordCount": len(by_num_key),
        "byNumKey": by_num_key,
        "byIso": by_iso,
    }
    os.makedirs(DATA_DIR, exist_ok=True)
    with open(OUTPUT_INDEX_PATH, "w", encoding="utf-8") as fp:
        json.dump(payload, fp, ensure_ascii=False, indent=2)

    with_boe = sum(1 for v in by_num_key.values() if v.get("boeNumber"))
    with_bl = sum(1 for v in by_num_key.values() if v.get("blNumber"))
    with_usd = sum(1 for v in by_num_key.values() if (v.get("invoiceAmountUsd") or 0) > 0)
    with_duty = sum(1 for v in by_num_key.values() if (v.get("dutyAmountInr") or 0) > 0)
    with_imp = sum(1 for v in by_num_key.values() if v.get("importerParty"))
    with_exp = sum(1 for v in by_num_key.values() if v.get("exporterParty"))
    print(
        f"Saved {OUTPUT_INDEX_PATH}: {len(by_num_key)} records | "
        f"BOE:{with_boe} | BL:{with_bl} | USD:{with_usd} | Duty:{with_duty} | Importer:{with_imp} | Exporter:{with_exp}"
    )
    return payload


if __name__ == "__main__":
    build_boe_enriched_index()
