import os
import re
import json
import glob
from datetime import datetime, timedelta
from collections import Counter, defaultdict
import openpyxl
import pypdf

from .config import STOF_ROOT, RAMA_ROOT, EXTRA_PLANS_ROOT, STOCK_FILE, TRAINED_SUMMARY_FILE, WAREHOUSE_GROUPS


def norm_text(s):
    if s is None:
        return ""
    return re.sub(r"\s+", " ", str(s).strip()).upper()


def norm_cn(s):
    if s is None:
        return ""
    return re.sub(r"\s+", " ", str(s).strip())


def parse_num(v):
    if v is None:
        return None
    if isinstance(v, (int, float)):
        return float(v)
    s = re.sub(r"[^0-9.\-]", "", str(v))
    try:
        return float(s) if s else None
    except ValueError:
        return None


def parse_excel_date(v):
    if v is None:
        return None
    if isinstance(v, datetime):
        return v.strftime("%Y-%m-%d")
    s = str(v).strip()
    if not s:
        return None
    # Excel serial date (e.g. 46293)
    if re.fullmatch(r"\d{5}(?:\.0+)?", s):
        try:
            serial = int(float(s))
            dt = datetime(1899, 12, 30) + timedelta(days=serial)
            return dt.strftime("%Y-%m-%d")
        except Exception:
            pass
    for fmt in ("%Y-%m-%d", "%d-%m-%Y", "%d/%m/%Y", "%Y/%m/%d"):
        try:
            return datetime.strptime(s[:10], fmt).strftime("%Y-%m-%d")
        except Exception:
            continue
    return s[:10]


def get_warehouse_group(wh_code):
    key = norm_text(wh_code)
    for k, grp in WAREHOUSE_GROUPS.items():
        if k in key:
            return grp
    return "UNKNOWN_GROUP"


def parse_eway_bills(stof_root=STOF_ROOT):
    """Extract verified HSN, UQC, productName, quantity, taxableAmount from EWAY_BILL.json files."""
    records = []
    for ef in sorted(glob.glob(os.path.join(stof_root, "USI-*", "EWAY_BILL.json"))):
        folder = os.path.basename(os.path.dirname(ef))
        try:
            with open(ef, "r", encoding="utf-8", errors="ignore") as f:
                data = json.load(f)
            for bill in data.get("billLists", []):
                for it in bill.get("itemList", []):
                    pname = norm_text(it.get("productName") or it.get("productDesc"))
                    hsn = str(it.get("hsnCode") or "").strip()
                    uqc = norm_text(it.get("qtyUnit"))
                    qty = parse_num(it.get("quantity"))
                    taxable = parse_num(it.get("taxableAmount"))
                    if pname and hsn:
                        records.append({
                            "folder": folder,
                            "product": pname,
                            "hsn": hsn,
                            "uqc": uqc,
                            "qty": qty,
                            "taxable_inr": taxable,
                        })
        except Exception:
            continue
    return records


def parse_boe_items(stof_root=STOF_ROOT):
    """Extract CTH (HSN), item description, unit price, and UQC from BOE PDFs."""
    records = []
    boe_pdfs = []
    for d in sorted(glob.glob(os.path.join(stof_root, "USI-*"))):
        if not os.path.isdir(d):
            continue
        folder = os.path.basename(d)
        for f in os.listdir(d):
            fl = f.lower()
            if fl.endswith(".pdf") and ("boe" in fl or "incml" in fl or re.match(r"^\d{7}\b", fl)):
                boe_pdfs.append((folder, os.path.join(d, f)))

    for folder, bpath in boe_pdfs:
        try:
            reader = pypdf.PdfReader(bpath)
            for page in reader.pages[2:]:
                txt = page.extract_text() or ""
                if "1.INVSNO" not in txt or "3.CTH" not in txt:
                    continue
                lines = [l.strip() for l in txt.splitlines() if l.strip()]
                # Extract item names and 8-digit CTH codes appearing before NOEXCISE
                descs = []
                cths = []
                uqcs = []
                for idx, l in enumerate(lines):
                    if re.fullmatch(r"\d{8}", l):
                        cths.append(l)
                    elif l in ("KGS", "PCS", "NOS", "SET", "DOZ", "PAIR", "MTR", "SQM"):
                        uqcs.append(l)
                    elif (
                        re.match(r"^[A-Z][A-Z0-9\s\-\(\)/.,&]{3,}$", l)
                        and l not in ("ASSESSED    COPY", "ASSESSED COPY", "INDIAN  CUSTOMS", "FIRST COPY", "NOEXCISE", "GNX100")
                        and not l.startswith("BILL OF ENTRY")
                        and not l.startswith("PART -")
                        and not l.startswith("VERIFY ")
                        and "OVERSEAS" not in l
                        and "DELHI" not in l
                        and "INDIA" not in l
                        and "CHINA" not in l
                    ):
                        descs.append(norm_text(l))
                for i in range(min(len(descs), len(cths))):
                    records.append({
                        "folder": folder,
                        "product": descs[i],
                        "hsn": cths[i],
                        "uqc": uqcs[i] if i < len(uqcs) else "",
                    })
        except Exception:
            continue
    return records


def parse_stof_containers(stof_root=STOF_ROOT):
    """Parse raw Excel, Packing List PDF, and Commercial Invoice PDF across all USI-* folders."""
    in_line_re = re.compile(
        r"^(\d+)\s+(.+?)\s+(\d+(?:\.\d+)?)\s+([A-Z]{2,5})\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s*$"
    )
    pl_line_re = re.compile(
        r"^(\d+)\s+(.+?)\s+(KGS|PCS|NOS|SET|SETS|PAIR|PAIRS|MTR|SQM|BOX|PKT|DOZ)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s*$",
        re.IGNORECASE,
    )

    in_records = []
    pl_records = []
    raw_records = []

    usi_dirs = sorted([d for d in glob.glob(os.path.join(stof_root, "USI-*")) if os.path.isdir(d)])
    for d in usi_dirs:
        folder = os.path.basename(d)

        # IN-*.pdf
        for inf in sorted(glob.glob(os.path.join(d, "IN-*.pdf"))):
            try:
                reader = pypdf.PdfReader(inf)
                text = "\n".join((p.extract_text() or "") for p in reader.pages)
                for line in text.splitlines():
                    m = in_line_re.match(line.strip())
                    if m:
                        _, prod, net_wt, unit, qty, rate, amt = m.groups()
                        in_records.append({
                            "folder": folder,
                            "product": norm_text(prod),
                            "net_wt": float(net_wt),
                            "unit": unit.upper(),
                            "qty": float(qty),
                            "rate": float(rate),
                            "amount": float(amt),
                        })
            except Exception:
                pass

        # PL-*.pdf
        for plf in sorted(glob.glob(os.path.join(d, "PL-*.pdf"))):
            try:
                reader = pypdf.PdfReader(plf)
                text = "\n".join((p.extract_text() or "") for p in reader.pages)
                for line in text.splitlines():
                    m = pl_line_re.match(line.strip())
                    if m:
                        _, rest, unit, net_wt, ctn, bill_qty, pcs = m.groups()
                        pl_records.append({
                            "folder": folder,
                            "mark_desc": norm_text(rest),
                            "unit": unit.upper(),
                            "net_wt": float(net_wt),
                            "ctn": float(ctn),
                            "bill_qty": float(bill_qty),
                            "pcs": float(pcs),
                        })
            except Exception:
                pass

        # Raw XLSX
        xlsx_files = [
            f for f in os.listdir(d)
            if f.lower().endswith(".xlsx")
            and not f.startswith("~$")
            and not f.lower().startswith("image")
            and "copy" not in f.lower()
        ]
        xlsx_files.sort(key=lambda x: (0 if (x.upper().startswith("USI") or x.upper().startswith("YW") or x.upper().startswith("GZ")) else 1, x))
        if xlsx_files:
            fpath = os.path.join(d, xlsx_files[0])
            try:
                wb = openpyxl.load_workbook(fpath, read_only=True, data_only=True)
                ws = wb[wb.sheetnames[0]]
                rows = list(ws.iter_rows(values_only=True))
                hdr_idx = None
                headers = []
                for idx, r in enumerate(rows[:10]):
                    vals = [norm_text(v) for v in r]
                    if any(k in vals for k in ["RECEIPT", "ITEM", "CTN", "MARK"]):
                        hdr_idx = idx
                        headers = vals
                        break
                if hdr_idx is not None:
                    for r in rows[hdr_idx + 1:]:
                        if not any(v is not None and str(v).strip() != "" for v in r):
                            continue
                        rec = {headers[i]: r[i] for i in range(min(len(headers), len(r))) if headers[i]}
                        item = norm_text(rec.get("ITEM") or rec.get("DESCRIPTION") or rec.get("DISCRIPTION") or rec.get("PRODUCT NAME"))
                        if not item or item in ("TOTAL", "GRAND TOTAL"):
                            continue
                        ctn = parse_num(rec.get("CTN"))
                        gross = parse_num(rec.get("WEIGHT") or rec.get("GROSS WEIGHT"))
                        net = parse_num(rec.get("NET") or rec.get("NET WEIGHT"))
                        cbm = parse_num(rec.get("CBM"))
                        rate = parse_num(rec.get("CLRENCE") or rec.get("CLENCE") or rec.get("CLRNCE") or rec.get("CLARNCE") or rec.get("CLERNCE"))
                        uqc = norm_text(rec.get("UQC"))
                        mark = norm_text(rec.get("MARK"))
                        receipt = norm_text(rec.get("RECEIPT"))
                        wh = norm_text(rec.get("WAREHOUSE"))
                        if ctn or gross or net:
                            raw_records.append({
                                "folder": folder,
                                "warehouse": wh,
                                "receipt": receipt,
                                "mark": mark,
                                "raw_item": item,
                                "ctn": ctn or 0.0,
                                "cbm": cbm or 0.0,
                                "gross": gross or 0.0,
                                "net": net or 0.0,
                                "rate": rate,
                                "uqc": uqc,
                            })
                wb.close()
            except Exception:
                pass

    return {
        "raw_records": raw_records,
        "pl_records": pl_records,
        "in_records": in_records,
    }


def _detect_english_and_type(row, hdr):
    """Extract English name and cargo risk type from heterogeneous Chinese/English loading plan columns."""
    en_name = ""
    cargo_type = "normal"
    # Direct header match first
    for i, h in enumerate(hdr):
        if i >= len(row) or row[i] is None:
            continue
        val = str(row[i]).strip()
        if not val:
            continue
        hl = h.lower()
        if hl in ("item name (en)", "english", "commodity (english)", "phone") and re.search(r"[A-Za-z]{3,}", val) and not re.fullmatch(r"[\d\-\+\s]+", val):
            en_name = norm_text(val)
        elif hl in ("类型", "type", "送货") and val.lower() in ("normal", "battery", "copy", "glue", "custom", "liquid", "chemical"):
            cargo_type = val.lower()

    # Fallback scan columns 11..15 for English item name & risk type
    if not en_name:
        for i in range(11, min(len(row), 16)):
            v = row[i]
            if v is None:
                continue
            s = str(v).strip()
            if s.lower() in ("normal", "battery", "copy", "glue", "custom", "liquid", "chemical"):
                cargo_type = s.lower()
            elif re.search(r"[A-Za-z]{3,}", s) and not re.match(r"^(QR|粤|沪|浙|苏|京|\d)", s) and not re.fullmatch(r"[\d\-\+\s]+", s):
                # Skip plate numbers or logistics company names
                if len(s) >= 3 and not re.match(r"^[A-Z]{1,3}\d+[A-Z0-9]*$", s.replace(" ", "")):
                    en_name = norm_text(s)

    for i in range(11, min(len(row), 17)):
        if row[i] is not None and str(row[i]).strip().lower() in ("normal", "battery", "copy", "glue", "custom", "liquid", "chemical"):
            cargo_type = str(row[i]).strip().lower()

    return en_name, cargo_type


def parse_chinese_loading_plans(rama_root=RAMA_ROOT, extra_root=EXTRA_PLANS_ROOT):
    """Parse all Chinese & English loading plan Excel files into standardized container load rows."""
    plan_files = sorted(
        glob.glob(os.path.join(rama_root, "*.xlsx"))
        + glob.glob(os.path.join(extra_root, "*.xlsx"))
    )
    loaded_rows = []
    containers_meta = []

    for pf in plan_files:
        fname = os.path.basename(pf)
        if fname.startswith("~$"):
            continue
        # Extract plan ID (e.g., USI-354, USI-370)
        m_usi = re.search(r"USI[- ]?(\d+)", fname, re.IGNORECASE)
        plan_id = f"USI-{m_usi.group(1)}" if m_usi else fname.split(".")[0]

        try:
            wb = openpyxl.load_workbook(pf, read_only=True, data_only=True)
            ws = wb[wb.sheetnames[0]]
            rows = list(ws.iter_rows(values_only=True))
            wb.close()
        except Exception:
            continue

        if not rows:
            continue

        # Locate header row (Chinese or English)
        hdr_idx = 0
        for idx, r in enumerate(rows[:5]):
            joined = " ".join(str(c) for c in r if c is not None)
            if any(k in joined for k in ["收货单", "入仓单", "Receipt", "quantity", "数量"]):
                hdr_idx = idx
                break

        hdr = [str(c).strip() if c is not None else "" for c in rows[hdr_idx]]
        col_map = {}
        for i, h in enumerate(hdr):
            hl = h.lower()
            if h in ("日期",) or hl == "date":
                col_map["date"] = i
            elif h in ("入仓单",) or "warehouse entry" in hl:
                col_map["wh_entry"] = i
            elif h in ("收货单",) or "receipt" in hl:
                col_map["receipt"] = i
            elif h in ("数量",) or "quantity" in hl:
                col_map["ctn"] = i
            elif h in ("重量",) or "weight" in hl:
                col_map["weight"] = i
            elif "体积" in h or "volume" in hl or "cbm" in hl:
                col_map["cbm"] = i
            elif h in ("品名",) or "commodity" in hl:
                col_map["cn_name"] = i
            elif h in ("包装",) or "packaging" in hl:
                col_map["packaging"] = i
            elif h in ("唛头",) or hl in ("mark", "marka"):
                col_map["marka"] = i

        # Standard positional fallback for Chinese sheets where header col 2/3 was replaced with container no.
        col_map.setdefault("date", 2)
        col_map.setdefault("wh_entry", 3)
        col_map.setdefault("receipt", 4)
        col_map.setdefault("ctn", 5)
        col_map.setdefault("weight", 6)
        col_map.setdefault("cbm", 7)
        col_map.setdefault("cn_name", 8)
        col_map.setdefault("packaging", 9)
        col_map.setdefault("marka", 10)

        plan_ctn = 0.0
        plan_wt = 0.0
        plan_cbm = 0.0
        plan_wh_entries = set()
        plan_item_count = 0

        for r in rows[hdr_idx + 1:]:
            if not any(v is not None and str(v).strip() != "" for v in r):
                continue
            r_idx = col_map["receipt"]
            receipt = norm_text(r[r_idx]) if r_idx < len(r) else ""
            if not receipt or receipt in ("NONE", "TOTAL", "合计"):
                continue

            wh_entry = norm_text(r[col_map["wh_entry"]]) if col_map["wh_entry"] < len(r) else ""
            date_str = parse_excel_date(r[col_map["date"]]) if col_map["date"] < len(r) else None
            ctn = parse_num(r[col_map["ctn"]]) if col_map["ctn"] < len(r) else 0.0
            wt = parse_num(r[col_map["weight"]]) if col_map["weight"] < len(r) else 0.0
            cbm = parse_num(r[col_map["cbm"]]) if col_map["cbm"] < len(r) else 0.0
            cn_name = norm_cn(r[col_map["cn_name"]]) if col_map["cn_name"] < len(r) else ""
            marka = norm_text(r[col_map["marka"]]) if col_map["marka"] < len(r) else ""
            en_name, cargo_type = _detect_english_and_type(r, hdr)

            if (ctn or 0) <= 0:
                continue

            wh_group = get_warehouse_group(wh_entry or fname)
            plan_wh_entries.add(wh_entry)
            plan_ctn += ctn or 0.0
            plan_wt += wt or 0.0
            plan_cbm += cbm or 0.0
            plan_item_count += 1

            loaded_rows.append({
                "plan_id": plan_id,
                "source_file": fname,
                "receipt": receipt,
                "receipt_date": date_str,
                "warehouse_entry": wh_entry,
                "warehouse_group": wh_group,
                "ctn": ctn or 0.0,
                "weight": wt or 0.0,
                "cbm": cbm or 0.0,
                "cn_name": cn_name,
                "en_name": en_name,
                "marka": marka,
                "cargo_type": cargo_type,
            })

        containers_meta.append({
            "plan_id": plan_id,
            "source_file": fname,
            "warehouse_group": get_warehouse_group(" ".join(plan_wh_entries) or fname),
            "warehouses": sorted(w for w in plan_wh_entries if w),
            "items": plan_item_count,
            "total_ctn": round(plan_ctn, 2),
            "total_weight_kg": round(plan_wt, 2),
            "total_cbm": round(plan_cbm, 3),
        })

    return loaded_rows, containers_meta


def parse_warehouse_stock(stock_file=STOCK_FILE):
    """Parse current China Warehouse Stock workbook into candidate inventory items."""
    if not os.path.exists(stock_file):
        return []
    wb = openpyxl.load_workbook(stock_file, read_only=True, data_only=True)
    ws = wb.active
    rows = list(ws.iter_rows(values_only=True))
    wb.close()
    if len(rows) < 2:
        return []

    hdr = [norm_text(c) for c in rows[0]]
    col = {h: i for i, h in enumerate(hdr)}
    stock = []
    for r in rows[1:]:
        if not any(v is not None for v in r):
            continue
        receipt = norm_text(r[col.get("RECEIPT NO", 2)])
        if not receipt:
            continue
        rem_ctn = parse_num(r[col.get("REMAINING IN STOCK (CTN)", 12)]) or 0.0
        tot_ctn = parse_num(r[col.get("TOTAL RECEIVED (CTN)", 10)]) or rem_ctn
        loaded_ctn = parse_num(r[col.get("LOADED (CTN)", 11)]) or 0.0
        rem_wt = parse_num(r[col.get("REMAINING WEIGHT (KG)", 14)]) or parse_num(r[col.get("TOTAL WEIGHT (KG)", 13)]) or 0.0
        rem_cbm = parse_num(r[col.get("REMAINING VOLUME (CBM)", 16)]) or parse_num(r[col.get("TOTAL VOLUME (CBM)", 15)]) or 0.0
        wh = norm_text(r[col.get("WAREHOUSE", 3)])
        wh_entry = norm_text(r[col.get("WAREHOUSE ENTRY", 4)])
        main_mark = norm_text(r[col.get("MAIN MARK", 5)])
        sub_mark = norm_text(r[col.get("SUB MARK", 6)])
        en_name = norm_text(r[col.get("COMMODITY (ENGLISH)", 7)])
        cn_name = norm_cn(r[col.get("COMMODITY (CHINESE)", 8)])
        date_str = parse_excel_date(r[col.get("DATE", 1)])
        remarks = str(r[col.get("REMARKS", 21)] or "").strip() if len(r) > 21 else ""

        if rem_ctn <= 0:
            continue

        stock.append({
            "receipt": receipt,
            "receipt_date": date_str,
            "warehouse": wh,
            "warehouse_entry": wh_entry,
            "warehouse_group": get_warehouse_group(wh_entry or wh),
            "marka": main_mark or sub_mark,
            "en_name": en_name,
            "cn_name": cn_name,
            "total_ctn": tot_ctn,
            "loaded_ctn": loaded_ctn,
            "available_ctn": rem_ctn,
            "available_weight_kg": rem_wt,
            "available_cbm": rem_cbm,
            "remarks": remarks,
        })
    return stock


def parse_trained_weights_summary(summary_file=TRAINED_SUMMARY_FILE):
    """Load historical LoadRate / SplitRate / AvgSplitFraction priors if present."""
    priors = defaultdict(dict)
    if not os.path.exists(summary_file):
        return priors
    wb = openpyxl.load_workbook(summary_file, read_only=True, data_only=True)
    if "Trained_Model_Weights" in wb.sheetnames:
        ws = wb["Trained_Model_Weights"]
        for i, r in enumerate(ws.iter_rows(values_only=True)):
            if i == 0 or not r[0]:
                continue
            dim = str(r[0]).strip()
            key = str(r[1]).strip().lower()
            priors[dim][key] = {
                "load_rate": float(r[2] or 0.5),
                "split_rate": float(r[3] or 0.1),
                "avg_split_fraction": float(r[4] or 1.0),
                "samples": int(r[5] or 0),
            }
    wb.close()
    return priors
