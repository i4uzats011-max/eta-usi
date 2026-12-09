"""
Unified Document Parsers for China-to-India Import Shipments.
Parses:
  - Warehouse / Packing List Excel (*.xlsx)
  - Customs Summary Workbook (v2.xlsm / *v2*.xlsm)
  - Indian Customs Bill of Entry (BOE PDF)
  - Bill of Lading (BL / OBD / SWB / TLX PDF)
  - E-Way Bill JSON (EWAY_BILL.json)
  - Commercial Invoice & Packing List PDFs (IN-*.pdf, PL-*.pdf)
  - BIS Certificates & Lab Test Reports (R-*.pdf, *BIS*.pdf, *TEST REPORT*.pdf)
"""
from __future__ import annotations

import json
import os
import re
import zipfile
import xml.etree.ElementTree as ET
from typing import Any, Dict, List, Optional, Tuple

import openpyxl
from pypdf import PdfReader


def parse_num(val: Any, default: float = 0.0) -> float:
    if val is None:
        return default
    if isinstance(val, (int, float)):
        v = float(val)
        return v if v == v and abs(v) != float("inf") else default
    s = str(val).replace(",", "").strip()
    m = re.search(r"[-+]?\d*\.?\d+", s)
    if not m:
        return default
    try:
        v = float(m.group(0))
        return v if v == v and abs(v) != float("inf") else default
    except ValueError:
        return default


def read_json_flex(path: str) -> Dict[str, Any]:
    for enc in ("utf-8", "cp1252", "latin1"):
        try:
            with open(path, "r", encoding=enc) as fp:
                return json.load(fp)
        except Exception:
            continue
    with open(path, "rb") as fp:
        return json.loads(fp.read().decode("utf-8", errors="replace"))


# ---------------------------------------------------------------------------
# 1. Packing / Warehouse Loading Excel Parser
# ---------------------------------------------------------------------------
_HEADER_ALIASES = {
    "warehouse": ["WAREHOUSE", "WH"],
    "date": ["DATE"],
    "receipt": ["RECEIPT", "REC"],
    "mark": ["MARK", "MARK+CTN NO."],
    "item_name": ["ITEM NAME", "ITEM", "DESCRIPTION", "DISCRIPTION", "PRODUCT NAME"],
    "ctn": ["CTN", "CARTON", "CARTONS", "TOTAL CTN"],
    "cbm": ["CBM", "VOLUME"],
    "gross_wt": ["GROSS WEIGHT", "GW", "G.W", "KG", "KGS"],
    "net_wt": ["NET WEIGHT", "NET", "NW", "N.W"],
    "qty": ["QTY", "QUANTITY", "TOTAL QTY IN PCS"],
    "billing_qty": ["BILLING", "BILLIMG", "BILLING QTY"],
    "clearance_rate": ["CLRENCE", "CLRNCE", "CLEARENE", "CLARENCE", "CLRNECE", "CLLRNCE", "CLENCE", "PRICE", "PER UNIT"],
    "amount_usd": ["AMOUNT", "AMOUNTS"],
    "uqc": ["UQC", "UQCC", "UNIT", "UNIT\n(PCS/PAIR/SET)"],
}


def _match_col_map(header_row: Tuple[Any, ...]) -> Dict[str, int]:
    col_map: Dict[str, int] = {}
    upper_vals = [re.sub(r"\s+", " ", str(v or "")).strip().upper() for v in header_row]
    for field, aliases in _HEADER_ALIASES.items():
        for alias in aliases:
            for idx, hv in enumerate(upper_vals):
                if hv == alias and field not in col_map:
                    col_map[field] = idx
                    break
            if field in col_map:
                break
    # Secondary substring fallback
    for idx, hv in enumerate(upper_vals):
        if not hv:
            continue
        if "item_name" not in col_map and ("ITEM" in hv or "DESC" in hv):
            col_map["item_name"] = idx
        elif "clearance_rate" not in col_map and ("CLR" in hv or "CLEAR" in hv or "CLEN" in hv):
            col_map["clearance_rate"] = idx
        elif "billing_qty" not in col_map and "BILL" in hv:
            col_map["billing_qty"] = idx
        elif "gross_wt" not in col_map and ("GROSS" in hv or hv == "GW"):
            col_map["gross_wt"] = idx
        elif "net_wt" not in col_map and ("NET" in hv or hv == "NW"):
            col_map["net_wt"] = idx
        elif "cbm" not in col_map and "CBM" in hv and "/CTN" not in hv:
            col_map["cbm"] = idx
    return col_map


def parse_loading_excel(path: str) -> Dict[str, Any]:
    """Parse raw warehouse loading list & optional Detailed Packing List / Invoice sheets."""
    wb = openpyxl.load_workbook(path, data_only=True, read_only=True)
    items: List[Dict[str, Any]] = []
    invoice_items: List[Dict[str, Any]] = []
    ws = wb[wb.sheetnames[0]]

    col_map: Dict[str, int] = {}
    header_idx = -1
    rows_cache: List[Tuple[Any, ...]] = []
    empty_streak = 0
    for r in ws.iter_rows(max_row=800, max_col=35, values_only=True):
        if any(v is not None and str(v).strip() != "" for v in r):
            rows_cache.append(r)
            empty_streak = 0
        else:
            rows_cache.append(r)
            empty_streak += 1
            if empty_streak >= 30 and len(rows_cache) > 20:
                break
    for r_i, row in enumerate(rows_cache[:15]):
        cm = _match_col_map(row)
        if "item_name" in cm and ("ctn" in cm or "cbm" in cm or "gross_wt" in cm):
            col_map = cm
            header_idx = r_i
            break

    if header_idx >= 0:
        for row in rows_cache[header_idx + 1 :]:
            name_idx = col_map.get("item_name", -1)
            raw_name = str(row[name_idx] or "").strip() if 0 <= name_idx < len(row) else ""
            if not raw_name or raw_name.upper() in ("TOTAL", "GRAND TOTAL", "SUBTOTAL"):
                continue
            def _get(k: str, default: Any = None) -> Any:
                ix = col_map.get(k, -1)
                return row[ix] if 0 <= ix < len(row) else default

            ctn = parse_num(_get("ctn"), 0.0)
            cbm = parse_num(_get("cbm"), 0.0)
            gw = parse_num(_get("gross_wt"), 0.0)
            nw = parse_num(_get("net_wt"), 0.0)
            qty = parse_num(_get("qty"), 0.0)
            billing = parse_num(_get("billing_qty"), qty)
            rate = parse_num(_get("clearance_rate"), 0.0)
            amt = parse_num(_get("amount_usd"), billing * rate if billing and rate else 0.0)
            if ctn == 0 and cbm == 0 and gw == 0 and qty == 0:
                continue
            uqc = str(_get("uqc", "PCS") or "PCS").strip().upper()
            if uqc in ("UQCC", ""):
                uqc = "PCS"
            items.append({
                "warehouse": str(_get("warehouse", "") or "").strip().upper(),
                "receipt": str(_get("receipt", "") or "").strip(),
                "mark": str(_get("mark", "") or "").strip(),
                "item_name": raw_name,
                "ctn": ctn,
                "cbm": cbm,
                "gross_wt": gw,
                "net_wt": nw if nw > 0 else max(0.0, gw - ctn * 1.5),
                "qty": qty if qty > 0 else ctn,
                "billing_qty": billing if billing > 0 else qty,
                "clearance_rate": rate,
                "amount_usd": amt,
                "uqc": uqc,
            })

    # Check if Sheet3 / COMMERCIAL INVOICE exists inside "- Copy.xlsx"
    for sname in wb.sheetnames[1:4]:
        ws2 = wb[sname]
        r2 = list(ws2.iter_rows(max_row=300, max_col=25, values_only=True))
        for ri, row in enumerate(r2[:25]):
            up = [str(v or "").strip().upper() for v in row]
            if any("PRODUCT NAME" in v or "DISCRIPTION" in v for v in up):
                cm2 = _match_col_map(row)
                for dr in r2[ri + 1 :]:
                    ni = cm2.get("item_name", -1)
                    nm = str(dr[ni] or "").strip() if 0 <= ni < len(dr) else ""
                    if not nm or "CTN AS PER" in nm.upper() or "TOTAL" in nm.upper():
                        continue
                    invoice_items.append({
                        "sheet": sname,
                        "item_name": nm,
                        "net_wt": parse_num(dr[cm2["net_wt"]] if "net_wt" in cm2 and cm2["net_wt"] < len(dr) else 0),
                        "ctn": parse_num(dr[cm2["ctn"]] if "ctn" in cm2 and cm2["ctn"] < len(dr) else 0),
                        "qty": parse_num(dr[cm2["qty"]] if "qty" in cm2 and cm2["qty"] < len(dr) else 0),
                        "rate": parse_num(dr[cm2["clearance_rate"]] if "clearance_rate" in cm2 and cm2["clearance_rate"] < len(dr) else 0),
                        "amount_usd": parse_num(dr[cm2["amount_usd"]] if "amount_usd" in cm2 and cm2["amount_usd"] < len(dr) else 0),
                        "uqc": str(dr[cm2["uqc"]] or "PCS").strip().upper() if "uqc" in cm2 and cm2["uqc"] < len(dr) else "PCS",
                    })
                break

    wb.close()
    return {"loading_items": items, "grouped_items": invoice_items}


# ---------------------------------------------------------------------------
# 2. v2.xlsm Customs Workbook Parser (Fast ZIP+XML Reader)
# ---------------------------------------------------------------------------
def _col_letter_to_idx(col: str) -> int:
    idx = 0
    for ch in col:
        idx = idx * 26 + (ord(ch) - 64)
    return idx - 1


def _read_xl_sheet_fast(z: zipfile.ZipFile, sheet_xml_path: str, sst: List[str], max_row: int = 350) -> Dict[int, Dict[int, str]]:
    rows: Dict[int, Dict[int, str]] = {}
    if sheet_xml_path not in z.namelist():
        return rows
    sxml = ET.fromstring(z.read(sheet_xml_path))
    for elem in sxml.iter():
        if elem.tag.endswith("}row"):
            rn = int(elem.attrib.get("r", 0))
            if rn > max_row:
                break
            rd: Dict[int, str] = {}
            for c in elem:
                ref = c.attrib.get("r", "")
                m = re.match(r"([A-Z]+)", ref)
                if not m:
                    continue
                cidx = _col_letter_to_idx(m.group(1))
                t = c.attrib.get("t", "")
                v_el = None
                is_el = None
                for ch in c:
                    if ch.tag.endswith("}v"):
                        v_el = ch
                    elif ch.tag.endswith("}is"):
                        is_el = ch
                val = ""
                if t == "s" and v_el is not None and v_el.text is not None:
                    val = sst[int(v_el.text)]
                elif t == "inlineStr" and is_el is not None:
                    val = "".join(x.text or "" for x in is_el.iter() if x.tag.endswith("}t"))
                elif v_el is not None and v_el.text is not None:
                    val = v_el.text
                if val != "":
                    rd[cidx] = val
            if rd:
                rows[rn] = rd
    return rows


def parse_v2_xlsm(path: str, read_stock: bool = False) -> Dict[str, Any]:
    """Parse customs summary Sheet1 (and optionally stock HSN catalog) from v2.xlsm quickly."""
    v2_items: List[Dict[str, Any]] = []
    stock_entries: List[Dict[str, Any]] = []
    header_info: Dict[str, Any] = {}

    with zipfile.ZipFile(path) as z:
        sst: List[str] = []
        if "xl/sharedStrings.xml" in z.namelist():
            root = ET.fromstring(z.read("xl/sharedStrings.xml"))
            for si in root:
                sst.append("".join(t.text or "" for t in si.iter() if t.tag.endswith("}t")))

        wb_xml = ET.fromstring(z.read("xl/workbook.xml"))
        rels_xml = ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))
        rid_map = {r.attrib["Id"]: r.attrib["Target"] for r in rels_xml}
        sheet_targets: Dict[str, str] = {}
        for s in wb_xml.iter():
            if s.tag.endswith("}sheet"):
                nm = s.attrib["name"]
                rid = s.attrib.get("{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id")
                if rid in rid_map:
                    tgt = rid_map[rid]
                    if not tgt.startswith("xl/"):
                        tgt = "xl/" + tgt.lstrip("/")
                    sheet_targets[nm] = tgt

        s1_path = sheet_targets.get("Sheet1", "xl/worksheets/sheet1.xml")
        rows = _read_xl_sheet_fast(z, s1_path, sst, max_row=300)
        r2 = rows.get(2, {})
        r4 = rows.get(4, {})
        if r2 or r4:
            header_info = {
                "party_name": str(r2.get(1, "")).strip(),
                "effective_ex_rate": parse_num(r2.get(5, 0)),
                "billing_ex_rate": parse_num(r2.get(7, 0)),
                "total_usd": parse_num(r4.get(5, 0)),
                "total_duty": parse_num(r4.get(13, 0)),
                "total_igst": parse_num(r4.get(14, 0)),
                "total_bcd": parse_num(r4.get(15, 0)),
                "total_sws_caidc": parse_num(r4.get(16, 0)),
                "total_ass_val": parse_num(r4.get(17, 0)),
            }

        for rn in sorted(rows.keys()):
            if rn < 6:
                continue
            rd = rows[rn]
            sno = parse_num(rd.get(0), 0)
            name = str(rd.get(1, "")).strip()
            if not name or sno <= 0:
                continue
            v2_items.append({
                "sno": int(sno),
                "item_name": name,
                "uqc": str(rd.get(2, "PCS") or "PCS").strip().upper(),
                "qty": parse_num(rd.get(3), 0.0),
                "unit_price_usd": parse_num(rd.get(4), 0.0),
                "amount_usd": parse_num(rd.get(5), 0.0),
                "hsn_code": re.sub(r"\D", "", str(rd.get(6, "")))[:8],
                "bcd_rate": parse_num(rd.get(8), 0.0),
                "sws_rate": parse_num(rd.get(9), 0.0),
                "igst_rate": parse_num(rd.get(10), 0.0),
                "qty_pcs": parse_num(rd.get(11), 0.0),
                "qty_kgs": parse_num(rd.get(12), 0.0),
                "total_duty": parse_num(rd.get(13), 0.0),
                "igst_amt": parse_num(rd.get(14), 0.0),
                "bcd_amt": parse_num(rd.get(15), 0.0),
                "sws_amt": parse_num(rd.get(16), 0.0),
                "assess_val": parse_num(rd.get(17), 0.0),
            })

        if read_stock and "stock" in sheet_targets:
            st_rows = _read_xl_sheet_fast(z, sheet_targets["stock"], sst, max_row=3000)
            for rn in sorted(st_rows.keys()):
                if rn == 1:
                    continue
                rd = st_rows[rn]
                nm = str(rd.get(0, "")).strip()
                hsn = re.sub(r"\D", "", str(rd.get(3, "")))[:8]
                gst = parse_num(rd.get(4), 18.0)
                uqc = str(rd.get(1, "PCS") or "PCS").strip().upper()
                if nm and len(hsn) >= 4:
                    stock_entries.append({"item_name": nm, "hsn_code": hsn, "gst_rate": gst, "uqc": uqc})

    return {"header": header_info, "items": v2_items, "stock_catalog": stock_entries}


# ---------------------------------------------------------------------------
# 3. Indian Customs BOE PDF Parser (Header + Part II + Part III + Part V)
# ---------------------------------------------------------------------------
def _parse_boe_item_block(block_text: str) -> Optional[Dict[str, Any]]:
    """Parse one item block from BOE Part-III text."""
    lines = [ln.strip() for ln in block_text.splitlines() if ln.strip()]
    # In Part-III, each page has 2 items side-by-side or sequentially in pypdf text.
    # Better: extract directly via regex patterns on the whole Part-III text!
    return None


def parse_boe_pdf(pdf_path: str) -> Dict[str, Any]:
    reader = PdfReader(pdf_path)
    p1 = reader.pages[0].extract_text() or ""
    p2 = (reader.pages[1].extract_text() or "") if len(reader.pages) > 1 else ""
    # Skip last page (Part VI declaration) and extract Part III / Part V selectively
    n_pg = len(reader.pages)
    mid_pages = []
    for idx in range(2, max(2, n_pg - 1)):
        mid_pages.append(reader.pages[idx].extract_text() or "")
    full = "\n".join([p1, p2] + mid_pages)

    header: Dict[str, Any] = {
        "be_no": None,
        "be_date": None,
        "port_code": None,
        "pkgs": 0,
        "gross_wt": 0.0,
        "ex_rate": 0.0,
        "inv_usd": 0.0,
        "tot_ass_val": 0.0,
        "bcd": 0.0,
        "sws": 0.0,
        "igst": 0.0,
        "total_duty": 0.0,
        "interest": 0.0,
        "penalty": 0.0,
        "fine": 0.0,
        "tot_amount": 0.0,
        "assess_flag": "N",
        "exam_flag": "N",
        "pga_exam": False,
        "rms_exam": False,
        "container_no": None,
        "pol": None,
        "importer": None,
        "item_count_hdr": 0,
    }

    m = re.search(r"\b(\d{7})\s+(\d{2}/\d{2}/\d{4})\b", p1)
    if m:
        header["be_no"], header["be_date"] = m.group(1), m.group(2)
    m_port = re.search(r"\b(IN[A-Z0-9]{4})\b", p1)
    if m_port:
        header["port_code"] = m_port.group(1)
    m_ex = re.search(r"1\s*USD\s*=\s*([\d.]+)\s*INR", p1)
    if m_ex:
        header["ex_rate"] = float(m_ex.group(1))
    m_pkg = re.search(r"\b1\s+(\d+)\s+\d+\s+(\d+)\s+([\d.]+)\b", p1)
    if m_pkg:
        header["item_count_hdr"] = int(m_pkg.group(1))
        header["pkgs"] = int(m_pkg.group(2))
        header["gross_wt"] = float(m_pkg.group(3))

    lines = [ln.strip() for ln in p1.splitlines() if ln.strip()]
    for ln in lines:
        m6 = re.match(r"^([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)$", ln)
        if m6:
            header["bcd"] = float(m6.group(1))
            header["sws"] = float(m6.group(3))
            header["igst"] = float(m6.group(4))
            header["tot_ass_val"] = float(m6.group(6))
        m5 = re.match(r"^([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)$", ln)
        if m5 and header["tot_ass_val"] > 0:
            header["total_duty"] = float(m5.group(1))
            header["interest"] = float(m5.group(2))
            header["penalty"] = float(m5.group(3))
            header["fine"] = float(m5.group(4))
            header["tot_amount"] = float(m5.group(5))
        if "FIRST COPY" in ln and ("Land" in ln or "Sea" in ln or "Air" in ln):
            yn = [t for t in ln.split() if t in ("Y", "N")]
            # After 4.KACHA, 5.SEC48, 6.REIMP, 7.ADV_BE, 8.ASSESS, 9.EXAM, 10.HSS, 11.FIRST_CHECK
            # Typical: Land T N N N Y N N N F -> yn = [N, N, N, Y, N, N, N] -> idx 3 is ASSESS, idx 4 is EXAM
            if len(yn) >= 5:
                header["assess_flag"] = yn[3]
                header["exam_flag"] = yn[4]
        minv = re.match(r"^1\s+([A-Z0-9-]+)\s+([\d.]+)$", ln)
        if minv and not minv.group(1).isdigit():
            header["inv_usd"] = float(minv.group(2))
        mc = re.match(r"^1\s+[FL]\s+\S+\s+([A-Z]{4}\d{7})", ln)
        if mc:
            header["container_no"] = mc.group(1)

    if header["inv_usd"] == 0.0:
        m_inv2 = re.search(r"1\s+\S+\s+([\d.]+)\s+USD", full)
        if m_inv2:
            header["inv_usd"] = float(m_inv2.group(1))

    # Extract Part-II Item Details (reliable across all BOEs!)
    p2_items: List[Dict[str, Any]] = []
    if len(reader.pages) >= 2:
        p2 = reader.pages[1].extract_text() or ""
        # Check Part-II invoice value fallback
        # Look for lines after 4.THIRD PARTY or 7.AMOUNT:
        # In pypdf, Part-II puts item descriptions, CTHs, quantities, unit prices, amounts
        # Let's extract CTH list and descriptions carefully from Part-III per page!
    
    # Extract Part-III per-page items! Notice each Part-III page has 1 or 2 items stacked vertically.
    # In pypdf output of Part-III:
    # We have exact columns: CTH (8 digits), Item Description, Assess Value, Total Duty, BCD rate/amt, SWS rate/amt, IGST rate/amt, CAIDC rate/amt
    part3_items: List[Dict[str, Any]] = []
    for txt in mid_pages:
        if "PART - III - DUTIES" not in txt:
            continue
        # Extract the two (or one) items on this page
        # Pattern in pypdf text of Part-III:
        # Lines after "ASSESSED COPY" give:
        #   desc_1 (and desc_2 if 2 items)
        #   sn_1 (and sn_2)
        #   1 (and 1)
        #   cth_1 (and cth_2)
        #   NOEXCISE ...
        plines = [ln.strip() for ln in txt.splitlines() if ln.strip()]
        # Find all 8-digit CTHs on this page (excluding BE no / date / notn)
        cth_idxs = [i for i, ln in enumerate(plines) if re.match(r"^\d{8}$", ln)]
        # Also detect inline single-item format like "1 19 87082100 NOEXCISE CAR SEAT"
        if not cth_idxs:
            for ln in plines:
                mi = re.match(r"^1\s+(\d+)\s+(\d{8})\s+NOEXCISE\s+(.+)$", ln)
                if mi:
                    part3_items.append({
                        "item_sn": int(mi.group(1)),
                        "cth": mi.group(2),
                        "description": mi.group(3).strip(),
                    })
            # Extract numbers for single item on page
            if part3_items and "ASSESS VALUE" in txt:
                pass
            continue

        # In stacked format: find "NOEXCISE" lines count = number of items on page (1 or 2)
        noex_idxs = [i for i, ln in enumerate(plines) if ln == "NOEXCISE"]
        n_on_pg = len(noex_idxs)
        if n_on_pg == 0 or len(cth_idxs) < n_on_pg:
            continue

        # Find "ASSESSED COPY" index to locate descriptions
        ac_idx = next((i for i, ln in enumerate(plines) if "ASSESSED" in ln and "COPY" in ln), -1)
        if ac_idx >= 0 and cth_idxs[0] > ac_idx:
            # Between ac_idx+1 and first item_sn are the item descriptions!
            # And item_sn are integers right before the "1"s and CTHs
            pre_cth = plines[ac_idx + 1 : cth_idxs[0]]
            # Strip trailing n_on_pg * 2 numeric lines (item_sn x n, inv_sn x n)
            desc_lines = pre_cth[: max(0, len(pre_cth) - 2 * n_on_pg)]
            sn_lines = pre_cth[max(0, len(pre_cth) - 2 * n_on_pg) : max(0, len(pre_cth) - n_on_pg)]
            if len(desc_lines) == n_on_pg:
                descs = desc_lines
            elif n_on_pg == 1:
                descs = [" ".join(desc_lines)]
            else:
                # 2 items, maybe 1 wrapped description
                descs = [desc_lines[0], " ".join(desc_lines[1:])] if len(desc_lines) >= 2 else ["UNKNOWN"] * n_on_pg
            for k in range(n_on_pg):
                part3_items.append({
                    "item_sn": int(sn_lines[k]) if k < len(sn_lines) and sn_lines[k].isdigit() else len(part3_items) + 1,
                    "cth": plines[cth_idxs[k]],
                    "description": descs[k].strip(),
                })

    # Check Part-V examination / PGA flags
    p5_idx = full.find("PART - V - OTHER COMPLIANCES")
    if p5_idx >= 0:
        p5_txt = full[p5_idx : p5_idx + 1500]
        if any(k in p5_txt.upper() for k in ["BIS", "WPC", "FSSAI", "PQ", "ADC", "EXAMINE", "OPEN", "100%"]):
            header["pga_exam"] = True

    return {
        "header": header,
        "part3_items": part3_items,
        "full_text_len": len(full),
    }


# ---------------------------------------------------------------------------
# 4. Bill of Lading PDF Parser
# ---------------------------------------------------------------------------
def parse_bl_pdf(pdf_path: str) -> Dict[str, Any]:
    reader = PdfReader(pdf_path)
    full = "\n".join((pg.extract_text() or "") for pg in reader.pages)
    size_m = re.search(r"\b(\d+)\s*[xX*]\s*(40HC|40HQ|40GP|40'HC|40'|20GP|20')\b", full, re.I)
    container_size = None
    if size_m:
        raw_sz = size_m.group(2).upper()
        if "40" in raw_sz:
            container_size = "40HC" if ("HC" in raw_sz or "HQ" in raw_sz or raw_sz == "40'") else "40GP"
        elif "20" in raw_sz:
            container_size = "20GP"

    # Measurement CBM
    cbm = 0.0
    m_cbm = re.search(r"(\d+(?:\.\d+)?)\s*CBM", full, re.I)
    if m_cbm:
        cbm = float(m_cbm.group(1))
    else:
        # Look for triple: gross_wt tare cbm e.g. "7800.000 3850 68.000"
        m_tri = re.search(r"\b(\d{3,6}(?:\.\d+)?)\s+(\d{3,4}(?:\.\d+)?)\s+(\d{1,3}(?:\.\d+)?)\b", full)
        if m_tri:
            c_cand = float(m_tri.group(3))
            if 1.0 <= c_cand <= 160.0:
                cbm = c_cand

    # Gross weight and tare
    gw = 0.0
    tare = 0.0
    m_gw = re.search(r"(\d{3,6}(?:\.\d+)?)\s*KGS", full, re.I)
    if m_gw:
        gw = float(m_gw.group(1))
    m_ctn = re.search(r"(\d+)\s*CARTONS?", full, re.I)
    cartons = int(m_ctn.group(1)) if m_ctn else 0

    return {
        "container_size": container_size,
        "cbm": cbm,
        "gross_wt_kg": gw,
        "tare_kg": tare,
        "cartons": cartons,
    }


# ---------------------------------------------------------------------------
# 5. Compliance PDFs (BIS & Test Report) Parser
# ---------------------------------------------------------------------------
def parse_compliance_pdfs(folder_path: str, files: List[str]) -> Dict[str, Any]:
    bis_r_numbers: set[str] = set()
    bis_standards: set[str] = set()
    bis_docs: List[Dict[str, Any]] = []
    tr_docs: List[Dict[str, Any]] = []

    for f in files:
        fl = f.lower()
        if not fl.endswith(".pdf"):
            continue
        fu = f.upper()
        # Extract R-numbers from filename first
        for rm in re.findall(r"R[- ]?(\d{8})", fu):
            bis_r_numbers.add(f"R-{rm}")

        if "TEST" in fu or "TETS" in fu:
            tr_docs.append({"filename": f, "product_hint": re.sub(r"TEST REPORT.*|TETS REPORT.*", "", fu).strip()})
        elif any(k in fu for k in ["BIS", "RENEW", "CERTIFICATE", "41243272", "41256226", "41162574", "41181595", "41103632", "41200328", "41236144", "41244473", "41051098", "41100730", "41083194"]) or re.match(r"^R[- ]?\d", fu):
            r_in_name = re.findall(r"R[- ]?(\d{8})", fu)
            bis_docs.append({"filename": f, "r_numbers": sorted(set(r_in_name))})

    return {
        "bis_r_numbers": sorted(bis_r_numbers),
        "bis_standards": sorted(bis_standards),
        "bis_docs": bis_docs,
        "test_reports": tr_docs,
    }


# ---------------------------------------------------------------------------
# 6. Full Shipment Folder Parser
# ---------------------------------------------------------------------------
def parse_shipment_folder(folder_path: str, shipment_id: Optional[str] = None, read_stock: bool = False) -> Dict[str, Any]:
    """Parse all available documents inside a single shipment folder."""
    files = sorted(os.listdir(folder_path))
    sid = shipment_id or os.path.basename(os.path.abspath(folder_path))

    # 1. Loading Excel
    xls_cands = [
        f for f in files
        if f.lower().endswith(".xlsx")
        and not f.startswith("~$")
        and not f.upper().startswith("IMAGE")
        and not f.upper().startswith("BOOK")
        and "copy" not in f.lower()
        and not f.startswith("1Book")
        and not f.startswith("rama")
        and not f.startswith("IN-")
        and not f.startswith("PL-")
        and f != "bl.xlsx"
    ]
    if not xls_cands:
        xls_cands = [
            f for f in files
            if f.lower().endswith(".xlsx")
            and not f.startswith("~$")
            and not f.upper().startswith("IMAGE")
            and not f.upper().startswith("BOOK")
        ]

    loading_data: Dict[str, Any] = {"loading_items": [], "grouped_items": []}
    for xc in xls_cands:
        try:
            parsed_x = parse_loading_excel(os.path.join(folder_path, xc))
            if parsed_x["loading_items"] and not loading_data["loading_items"]:
                loading_data["loading_items"] = parsed_x["loading_items"]
            if parsed_x["grouped_items"] and not loading_data["grouped_items"]:
                loading_data["grouped_items"] = parsed_x["grouped_items"]
        except Exception:
            continue

    # Also inspect `- Copy.xlsx` / `PL-*.xlsx` / `IN-*.xlsx` specifically for Customs Packing List & Split/Rename rows
    pl_copy_cands = [
        f for f in files
        if f.lower().endswith(".xlsx")
        and not f.startswith("~$")
        and f not in xls_cands
        and ("copy" in f.lower() or f.upper().startswith("PL-") or f.upper().startswith("IN-"))
    ]
    for pc in pl_copy_cands:
        try:
            parsed_pc = parse_loading_excel(os.path.join(folder_path, pc))
            if parsed_pc["grouped_items"]:
                loading_data["grouped_items"].extend(parsed_pc["grouped_items"])
            elif not loading_data["loading_items"] and parsed_pc["loading_items"]:
                loading_data["loading_items"] = parsed_pc["loading_items"]
        except Exception:
            continue

    # 2. v2.xlsm (check v2.xlsm, v22.xlsm, 1v2.xlsm)
    v2_cands = [f for f in files if f.lower().endswith(".xlsm") and "v2" in f.lower() and not f.startswith("~$")]
    v2_data: Dict[str, Any] = {"header": {}, "items": [], "stock_catalog": []}
    if v2_cands:
        # Prefer exact 'v2.xlsm'
        v2_cands.sort(key=lambda x: (0 if x.lower() == "v2.xlsm" else 1, x))
        try:
            v2_data = parse_v2_xlsm(os.path.join(folder_path, v2_cands[0]), read_stock=read_stock)
        except Exception:
            pass

    # 3. EWAY_BILL.json
    eb_data: Dict[str, Any] = {}
    eb_path = os.path.join(folder_path, "EWAY_BILL.json")
    if os.path.exists(eb_path):
        try:
            eb_raw = read_json_flex(eb_path)
            eb_data = (eb_raw.get("billLists") or [{}])[0]
        except Exception:
            eb_data = {}

    # 4. BOE PDF
    boe_cands = [
        f for f in files
        if f.lower().endswith(".pdf")
        and ("INCML6BE" in f or "RADHE" in f.upper() or "INFINITY" in f.upper() or "BOE" in f.upper() or "SV OVERSEAS" in f.upper() or re.match(r"^\d{7}\b", f))
        and "E-Way" not in f
        and "Way Bill" not in f
    ]
    boe_data: Dict[str, Any] = {"header": {}, "part3_items": []}
    if boe_cands:
        try:
            boe_data = parse_boe_pdf(os.path.join(folder_path, boe_cands[0]))
        except Exception:
            pass

    # 5. BL PDF
    bl_cands = [
        f for f in files
        if f.lower().endswith(".pdf")
        and any(k in f.upper() for k in ["BL", "OBD", "SWB", "TLX", "NGP", "GGZ", "WBL", "MBL", "COPY_", "正本"])
    ]
    bl_data: Dict[str, Any] = {}
    if bl_cands:
        try:
            bl_data = parse_bl_pdf(os.path.join(folder_path, bl_cands[0]))
        except Exception:
            pass

    # 6. Compliance Docs (BIS + Test Reports)
    comp_data = parse_compliance_pdfs(folder_path, files)

    return {
        "shipment_id": sid,
        "loading": loading_data,
        "v2": v2_data,
        "eway_bill": eb_data,
        "boe": boe_data,
        "bl": bl_data,
        "compliance": comp_data,
        "file_count": len(files),
    }


def _normalize_trade_unit(raw_unit: Any) -> str:
    u = re.sub(r"\s+", " ", str(raw_unit or "")).strip().upper()
    if not u or "UNIT" in u or "(PCS/" in u or "单位" in u:
        return "PCS"
    if any(k in u for k in ("打", "DOZ")):
        return "DOZ"
    if any(k in u for k in ("KG", "公斤", "千克", "G.W", "WEIGHT")):
        return "KGS"
    # Indian Customs UQC standard: PCS | KGS | DOZ (map Chinese 套/SET, 对/PAIR, 个/只/支 -> PCS)
    if any(k in u for k in ("套", "SET", "对", "双", "PAIR", "个", "只", "支", "条", "根", "把", "片", "张", "PCS", "PC", "PIECE")):
        return "PCS"
    return u if u in ("KGS", "DOZ") else "PCS"


_HEADER_JUNK_WORDS = {
    "DESCRIPTION", "ENGLISH", "CHINESE", "MATERIAL", "MODEL NO.", "MODEL NO", "MODEL",
    "USE FOR", "MAGNETIC", "BLUETOOTH", "BATTERY", "LOGO", "MARK+CTN NO.", "S,NO.",
    "S.NO.", "S.NO", "PICTURE", "SUPPLIER", "TEL.", "S/O NUMBER", "UNIT", "UNIT (PCS/PAIR/SET)",
    "PRICE", "AMOUNT", "CTN", "QTY/CTN", "QTY", "CBM/CTN", "K.G/CTN", "L", "W", "H", "LHW",
    "TW", "T.CBM", "G.W", "N.W", "SHIPPING MARK", "QUANTITY", "CTNS", "PCS/CTN",
}


def _is_header_junk_val(val: str) -> bool:
    u = re.sub(r"\s+", " ", str(val or "")).strip().upper()
    return (not u) or (u in _HEADER_JUNK_WORDS) or u.startswith("UNIT (PCS") or "CTN NO." in u


# ---------------------------------------------------------------------------
# 7. Fast Multi-Tab Container Loading + Supplier Packing List Parser (temp/1 format)
# ---------------------------------------------------------------------------
def parse_temp_plan_workbook_fast(path: str) -> Dict[str, Any]:
    """
    Stream-parse container plan workbooks (including 50-80MB image-heavy files) in milliseconds
    by reading XML sheets directly and skipping xl/media binary images.
    Extracts:
      - master_loading_items (Tab 1: warehouse receipt summary rows)
      - supplier_packing_items (Per-Marka sub-tabs: full English/CN description, Material, Model No, Use For, Magnetic/BT/Battery/Logo, CTN, Qty/CTN, Qty, Unit, Price, Amount, CBM, Weight)
    """
    master_items: List[Dict[str, Any]] = []
    detail_items: List[Dict[str, Any]] = []

    with zipfile.ZipFile(path) as z:
        media_cnt = sum(1 for n in z.namelist() if n.startswith("xl/media/"))
        sst: List[str] = []
        if "xl/sharedStrings.xml" in z.namelist():
            root = ET.fromstring(z.read("xl/sharedStrings.xml"))
            for si in root:
                sst.append("".join(t.text or "" for t in si.iter() if t.tag.endswith("}t")))

        wb_xml = ET.fromstring(z.read("xl/workbook.xml"))
        rels_xml = ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))
        rid_map = {r.attrib["Id"]: r.attrib["Target"] for r in rels_xml}
        sheets: List[Tuple[str, str]] = []
        for s in wb_xml.iter():
            if s.tag.endswith("}sheet"):
                nm = s.attrib["name"]
                rid = s.attrib.get("{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id")
                if rid in rid_map:
                    tgt = rid_map[rid].lstrip("/")
                    if not tgt.startswith("xl/"):
                        tgt = "xl/" + tgt
                    sheets.append((nm, tgt))

        for s_idx, (sname, spath) in enumerate(sheets):
            rows = _read_xl_sheet_fast(z, spath, sst, max_row=450)
            if not rows:
                continue
            sorted_rns = sorted(rows.keys())

            # Locate header row
            hdr_rn = -1
            hdr_map: Dict[str, int] = {}
            is_supplier_pl = False
            per_ctn_weight_col = -1
            per_ctn_cbm_col = -1
            for rn in sorted_rns[:22]:
                rd = rows[rn]
                up_cells = {cidx: re.sub(r"\s+", " ", str(val or "")).strip().upper() for cidx, val in rd.items()}
                vals_joined = " | ".join(up_cells.values())
                has_desc_col = any(
                    k in vals_joined
                    for k in [
                        "英文品名", "ENGLISH", "USE FOR", "MODEL NO", "产品名称", "产品型号",
                        "DESCRIPTION", "品名/描述", "品名规格", "款号名称", "ITEM", "GOODS", "OEM", "OE 型号",
                    ]
                ) or ("MODEL" in vals_joined and ("QUANTITY" in vals_joined or "CTNS" in vals_joined or "PCS/CTN" in vals_joined))
                has_qty_col = any(
                    k in vals_joined
                    for k in ["CTN", "CBM", "件数", "箱数", "QTY", "CARTON", "数量", "发货数量", "G.W", "WT.", "TW", "BAG"]
                )
                is_master_sheet = (
                    ("WAREHOUSE" in vals_joined or "入仓单" in vals_joined or "仓库" in vals_joined)
                    and ("RECEIPT" in vals_joined or "收货单" in vals_joined)
                )
                if has_desc_col and has_qty_col and not is_master_sheet:
                    is_supplier_pl = True
                    # Merge bilingual row below (common in supplier templates: rn=Chinese, rn+1=English) or above
                    next_rd = rows.get(rn + 1, {})
                    next_up = {cidx: re.sub(r"\s+", " ", str(val or "")).strip().upper() for cidx, val in next_rd.items()}
                    next_joined = " | ".join(next_up.values())
                    has_next_subhdr = any(
                        k in next_joined
                        for k in ("DESCRIPTION", "MODEL NO", "QTY/CTN", "S,NO.", "UNIT", "CTN", "T.CBM", "K.G/CTN")
                    ) and not any(re.match(r"^\d+[\.\)]*$", v) for v in list(next_up.values())[:2])
                    hdr_rn = (rn + 1) if has_next_subhdr else rn
                    prev_rd = rows.get(rn - 1, {})
                    combined_cols: Dict[int, str] = {}
                    all_cidxs = set(up_cells.keys()) | set(prev_rd.keys()) | (set(next_up.keys()) if has_next_subhdr else set())
                    for cidx in all_cidxs:
                        parts = [
                            up_cells.get(cidx, ""),
                            next_up.get(cidx, "") if has_next_subhdr else "",
                            str(prev_rd.get(cidx, "") or "").strip().upper(),
                        ]
                        combined_cols[cidx] = " ".join(p for p in parts if p).strip()

                    for cidx in sorted(combined_cols.keys()):
                        hv = combined_cols[cidx]
                        if not hv:
                            continue
                        if "英文品名" in hv or "DESCRIPTION" in hv or "产品名称" in hv or "品名规格" in hv or "款号名称" in hv or "GOODS" in hv:
                            hdr_map.setdefault("english_name", cidx)
                            if "中文品名" in hv and hdr_map.get("english_name") != cidx:
                                hdr_map.setdefault("chinese_name", cidx)
                        elif "中文品名" in hv or "品名" in hv:
                            if "english_name" not in hdr_map:
                                hdr_map["english_name"] = cidx
                            else:
                                hdr_map.setdefault("chinese_name", cidx)
                        elif "入仓号" in hv or "S/O NUMBER" in hv or "RECEIPT" in hv:
                            hdr_map.setdefault("receipt", cidx)
                        elif "SUPPLIER" in hv or "发货人" in hv:
                            if "TEL" not in hv and "电话" not in hv:
                                hdr_map.setdefault("supplier", cidx)
                        elif "MATERIAL" in hv or "材料" in hv or "材质" in hv or "SPECIFICATION" in hv:
                            hdr_map.setdefault("material", cidx)
                        elif "MODEL" in hv or "产品型号" in hv or "OE 型号" in hv or "型号" in hv:
                            hdr_map.setdefault("model_no", cidx)
                        elif "USE FOR" in hv or "用途" in hv:
                            hdr_map.setdefault("use_for", cidx)
                        elif "MAGNET" in hv or "带磁" in hv:
                            hdr_map.setdefault("magnetic", cidx)
                        elif "BLUETOOTH" in hv or "蓝牙" in hv:
                            hdr_map.setdefault("bluetooth", cidx)
                        elif "BATTERY" in hv or "带电" in hv:
                            hdr_map.setdefault("battery", cidx)
                        elif "LOGO" in hv or "商标" in hv:
                            hdr_map.setdefault("logo", cidx)
                        elif "MARK" in hv or "唛头" in hv or "箱号" in hv:
                            if "箱数" not in hv:
                                hdr_map.setdefault("mark_ctn", cidx)
                        elif "QTY/CTN" in hv or "装箱数" in hv or "QTY/BOX" in hv or "PCS/CTN" in hv or "每箱数量" in hv or "每箱" in hv and ("数量" in hv or "个" in hv):
                            hdr_map.setdefault("qty_per_ctn", cidx)
                        elif hv in ("CTN", "CTNS", "CARTON", "件数 CTN", "CTN 件数", "件数", "箱数", "BAG") or any(k in hv for k in ("TOTAL CTN", "TOTAL BOX", "PACKING CTN", "件数", "箱数", "总包装件数")):
                            if "QTY/CTN" not in hv and "PCS/CTN" not in hv and "CBM/CTN" not in hv and "K.G/CTN" not in hv and "KG/CTN" not in hv:
                                hdr_map.setdefault("ctn", cidx)
                        elif any(k in hv for k in ("总数量", "总支数", "发货数量", "TOTAL QTY", "TOTAL PCS", "ORDER QTY", "QUANTITY")) or hv in ("QTY", "PCS"):
                            if hdr_map.get("qty_per_ctn") != cidx and hdr_map.get("ctn") != cidx:
                                hdr_map.setdefault("qty", cidx)
                        elif "UNIT" in hv or "单位" in hv or "UQC" in hv:
                            hdr_map.setdefault("unit", cidx)
                        elif "PRICE" in hv or "单价" in hv:
                            hdr_map.setdefault("unit_price", cidx)
                        elif "AMOUNT" in hv or "金额" in hv:
                            hdr_map.setdefault("amount", cidx)
                        elif any(k in hv for k in ("T.CBM", "总体积", "TOTAL CBM")):
                            hdr_map["cbm"] = cidx
                        elif "CBM/CTN" in hv or "体积/件" in hv:
                            per_ctn_cbm_col = cidx
                            hdr_map.setdefault("cbm", cidx)
                        elif "CBM" in hv or "体积" in hv or "立方" in hv:
                            hdr_map.setdefault("cbm", cidx)
                        elif any(k in hv for k in ("总毛重", "TOTAL GW", "T.GW")) or hv in ("TW", "GW", "G.W"):
                            hdr_map["gross_wt"] = cidx
                        elif "每箱毛重" in hv or "K.G/CTN" in hv or "KG/CTN" in hv or "重量/件" in hv:
                            per_ctn_weight_col = cidx
                            hdr_map.setdefault("gross_wt", cidx)
                        elif any(k in hv for k in ("K.G", "KG", "WEIGHT", "重量", "G.W", "WT.", "毛重")) and "净重" not in hv and "N.W" not in hv:
                            hdr_map.setdefault("gross_wt", cidx)
                        elif "总净重" in hv or hv in ("N.W", "NW"):
                            hdr_map.setdefault("net_wt", cidx)
                    break
                if is_master_sheet:
                    hdr_rn = rn
                    for cidx, hv in up_cells.items():
                        if hv in ("WAREHOUSE ENTRY", "入仓单") or (hv in ("WAREHOUSE", "仓库") and "warehouse" not in hdr_map):
                            hdr_map["warehouse"] = cidx
                        elif hv in ("RECEIPT", "收货单"):
                            hdr_map["receipt"] = cidx
                        elif hv in ("QUANTITY", "数量"):
                            hdr_map["ctn"] = cidx
                        elif hv in ("WEIGHT", "重量"):
                            hdr_map["gross_wt"] = cidx
                        elif "VOLUME" in hv or "体积" in hv:
                            hdr_map["cbm"] = cidx
                        elif hv in ("COMMODITY", "品名"):
                            hdr_map["commodity"] = cidx
                        elif hv in ("MARK", "唛头"):
                            hdr_map["mark"] = cidx
                        elif hv in ("TYPE", "类型"):
                            hdr_map["cargo_type"] = cidx
                        elif hv in ("CONTAINER NO.", "出仓数量"):
                            hdr_map.setdefault("container_no", cidx)
                    # Handle dynamic warehouse entry column like column D (`363`) holding AS-14/RS-21 when named with container number
                    if "warehouse" in hdr_map:
                        next_rd = rows.get(sorted_rns[min(len(sorted_rns) - 1, sorted_rns.index(rn) + 1)], {})
                        for cidx_n, val_n in next_rd.items():
                            if re.match(r"^(AS-?14|YW-?55|RS-?21|GZ)$", str(val_n or "").strip(), re.I):
                                hdr_map["warehouse"] = cidx_n
                                break
                    break

            if hdr_rn < 0:
                continue

            marka_hint = re.sub(r"[\s\u3000]+[\d０-９]+$", "", sname).replace("\u3000", " ").strip()
            for rn in sorted_rns:
                if rn <= hdr_rn:
                    continue
                rd = rows[rn]
                if not is_supplier_pl:
                    rec = str(rd.get(hdr_map.get("receipt", -1), "") or "").strip()
                    cmd = str(rd.get(hdr_map.get("commodity", -1), "") or "").strip()
                    ctn = parse_num(rd.get(hdr_map.get("ctn", -1)), 0.0)
                    wt = parse_num(rd.get(hdr_map.get("gross_wt", -1)), 0.0)
                    cbm = parse_num(rd.get(hdr_map.get("cbm", -1)), 0.0)
                    if not rec and not cmd:
                        continue
                    if cmd.upper() in ("TOTAL", "GRAND TOTAL", "SUBTOTAL"):
                        continue
                    # Pick English translation if trailing column holds English name
                    eng_guess = ""
                    for cand_c in range(max(hdr_map.values(), default=14) + 1, 22):
                        cv = str(rd.get(cand_c, "") or "").strip()
                        if cv and re.search(r"[A-Za-z]{3,}", cv) and not re.match(r"^(normal|copy|battery|custom|HS\d+)$", cv, re.I):
                            eng_guess = cv
                            break
                    master_items.append({
                        "warehouse": str(rd.get(hdr_map.get("warehouse", -1), "") or "").strip().upper(),
                        "receipt": rec,
                        "mark": str(rd.get(hdr_map.get("mark", -1), "") or "").strip(),
                        "commodity": cmd,
                        "english": eng_guess or cmd,
                        "cargo_type": str(rd.get(hdr_map.get("cargo_type", -1), "normal") or "normal").strip().lower(),
                        "ctn": ctn,
                        "gross_wt": wt,
                        "cbm": cbm,
                    })
                else:
                    eng = str(rd.get(hdr_map.get("english_name", -1), "") or "").strip()
                    cn = str(rd.get(hdr_map.get("chinese_name", -1), "") or "").strip()
                    mod = str(rd.get(hdr_map.get("model_no", -1), "") or "").strip()
                    if _is_header_junk_val(eng):
                        eng = ""
                    if _is_header_junk_val(cn):
                        cn = ""
                    if _is_header_junk_val(mod):
                        mod = ""
                    if not eng and mod:
                        eng = mod
                    if not eng and not cn:
                        for fb_c in (1, 2, 3, 4, 5):
                            fb_v = str(rd.get(fb_c, "") or "").strip()
                            if re.search(r"[A-Za-z\u4e00-\u9fff]{2,}", fb_v) and "DISPIMG" not in fb_v.upper() and not _is_header_junk_val(fb_v):
                                eng = fb_v
                                break
                    if not eng and not cn:
                        continue
                    sno_str = str(rd.get(0, "")).upper()
                    if any(t in eng.upper() for t in ("TOTAL:", "GRAND TOTAL", "小计", "合计")) or "TOTAL" in sno_str:
                        continue
                    ctn_v = parse_num(rd.get(hdr_map.get("ctn", -1)), 0.0)
                    qpc_v = parse_num(rd.get(hdr_map.get("qty_per_ctn", -1)), 0.0)
                    qty_v = parse_num(rd.get(hdr_map.get("qty", -1)), 0.0)
                    if qty_v <= 0 and ctn_v > 0 and qpc_v > 0:
                        qty_v = ctn_v * qpc_v
                    elif qpc_v <= 0 and ctn_v > 0 and qty_v > 0:
                        qpc_v = round(qty_v / ctn_v, 2)
                    gw_v = parse_num(rd.get(hdr_map.get("gross_wt", -1)), 0.0)
                    if per_ctn_weight_col >= 0 and hdr_map.get("gross_wt") == per_ctn_weight_col and ctn_v > 1 and 0 < gw_v < 80:
                        gw_v = round(gw_v * ctn_v, 2)
                    cbm_v = parse_num(rd.get(hdr_map.get("cbm", -1)), 0.0)
                    if per_ctn_cbm_col >= 0 and hdr_map.get("cbm") == per_ctn_cbm_col and ctn_v > 1 and 0 < cbm_v < 0.35:
                        cbm_v = round(cbm_v * ctn_v, 3)

                    mat_v = str(rd.get(hdr_map.get("material", -1), "") or "").strip()
                    use_v = str(rd.get(hdr_map.get("use_for", -1), "") or "").strip()
                    if _is_header_junk_val(mat_v):
                        mat_v = ""
                    if _is_header_junk_val(use_v):
                        use_v = ""
                    unit_v = _normalize_trade_unit(rd.get(hdr_map.get("unit", -1), "PCS"))
                    up_v = parse_num(rd.get(hdr_map.get("unit_price", -1)), 0.0)
                    amt_v = parse_num(rd.get(hdr_map.get("amount", -1)), 0.0)
                    if amt_v <= 0 and up_v > 0 and qty_v > 0:
                        amt_v = round(up_v * qty_v, 2)

                    has_dispimg = any("DISPIMG" in str(v) for v in rd.values())
                    detail_items.append({
                        "tab_name": sname,
                        "marka_hint": marka_hint,
                        "receipt": str(rd.get(hdr_map.get("receipt", -1), "") or "").strip(),
                        "supplier": str(rd.get(hdr_map.get("supplier", -1), "") or "").strip(),
                        "english_name": eng or cn,
                        "chinese_name": cn,
                        "material": mat_v,
                        "model_no": mod,
                        "use_for": use_v,
                        "magnetic": str(rd.get(hdr_map.get("magnetic", -1), "") or "").strip(),
                        "bluetooth": str(rd.get(hdr_map.get("bluetooth", -1), "") or "").strip(),
                        "battery": str(rd.get(hdr_map.get("battery", -1), "") or "").strip(),
                        "logo": str(rd.get(hdr_map.get("logo", -1), "") or "").strip(),
                        "mark_ctn": str(rd.get(hdr_map.get("mark_ctn", -1), "") or "").strip(),
                        "ctn": ctn_v,
                        "qty_per_ctn": qpc_v,
                        "qty": qty_v,
                        "unit": unit_v,
                        "unit_price": up_v,
                        "amount": amt_v,
                        "cbm": cbm_v,
                        "gross_wt": gw_v,
                        "has_image": bool(has_dispimg or media_cnt > 0),
                    })

    return {
        "file": os.path.basename(path),
        "master_loading_items": master_items,
        "supplier_packing_items": detail_items,
    }
