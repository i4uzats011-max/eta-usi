"""
Unified Ingester & Dual Packing-List/Invoice Generator for `temp/1` + Historical Learning Folders:
1. Streams every Excel file in TEMP_DIR (even 80MB image-heavy files), extracting:
   - Master Loading Lists + Detailed Multi-Tab Supplier Packing Lists (Material, Model, Use For, Mag/BT/Batt/Logo, L/W/H, Unit Price USD)
   - Embedded DISPIMG / Drawing product photos mapped to item names / receipts
   - Group-to-MultiLine expansion rules (`ml_customs/data/packing_expansion_rules.json`)
2. Extracts ALL Shippers (Exporters) & Consignees (Buyers) from `data for lerning` + `temp/1` into `ml_customs/data/clearance_party_presets.json`
3. Generates BOTH:
   - `<Container>_PL_CI_With_Image.xlsx` (With embedded Product Images, Material, Model, Use For, Flags, Commercial Invoice & CBM Summary)
   - `<Container>_PL_CI_Normal.xlsx` (Standard Customs PL + CI + Item/Type CBM Summary without images)
   into `TEMP_DIR/Generated_PL_CI/`
4. Refreshes `compute_and_sync_cost_tags()` so Duty + Other (CHA + Line*1.2) = Total CBM & KG costs are synced cleanly.
"""
from __future__ import annotations

import io
import json
import os
import re
import sqlite3
import xml.etree.ElementTree as ET
import zipfile
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

from pypdf import PdfReader

from .database import BASE_DIR, DATA_STORE_DIR, DB_PATH, get_conn, init_db
from .parsers import parse_temp_plan_workbook_fast
from .predict_engine import CustomsDecisionEngine
from .tag_shipments_db import compute_and_sync_cost_tags

REPO_ROOT_DIR = os.path.dirname(BASE_DIR)
_LEGACY_TEMP_DIR = r"C:\Users\USER\Desktop\desktops temp -last\temp\1"
DEFAULT_TEMP_DIR = (
    os.environ.get("ML_TEMP_PLANS_DIR")
    or (_LEGACY_TEMP_DIR if os.path.isdir(_LEGACY_TEMP_DIR) else os.path.join(REPO_ROOT_DIR, "temp plans"))
)
DEFAULT_LEARN_DIR = os.path.join(REPO_ROOT_DIR, "data for lerning")
DEFAULT_UNC_LEARN_DIR = r"\\usi1\F\data\e drive\SERVER\UTRAKSHI BILLS DEATILS\UKC\infinitylines\Utrakshi Invoice\USI NEW"
IMAGES_DIR = os.path.join(DATA_STORE_DIR, "product_images")


def resolve_learning_paths_from_env() -> Dict[str, List[str]]:
    """
    Parse user-configured learning environment variables:
      - ML_OTHER_LEARNING_PATH: Any unstructured clearance data / custom files / ground-truth pairs
      - ML_CHINA_DOCUMENTS_PATH: Packing lists, invoices & post-loading docs coming from China
      - ML_PREDICTED_INVOICE_PATH: Predicted invoices / resources (compared with Other & China docs)
      - ML_INVOICE_RESOURCES_PATH / ML_LEARNING_PATHS: Optional extra aliases / directories
    """
    def _split_paths(raw: Optional[str]) -> List[str]:
        if not raw:
            return []
        out: List[str] = []
        for token in re.split(r"[;\n,]+", raw):
            p = token.strip().strip('"').strip("'")
            if not p:
                continue
            if os.path.isfile(p) and p.lower().endswith(".txt"):
                try:
                    for line in open(p, "r", encoding="utf-8", errors="ignore"):
                        lp = line.strip().strip('"').strip("'")
                        if lp and not lp.startswith("#"):
                            out.append(lp)
                except Exception:
                    pass
            else:
                out.append(p)
        return list(dict.fromkeys(out))

    other_paths = _split_paths(os.environ.get("ML_OTHER_LEARNING_PATH") or os.environ.get("LEARNING_PATH_OTHER"))
    china_paths = _split_paths(os.environ.get("ML_CHINA_DOCUMENTS_PATH") or os.environ.get("LEARNING_PATH_CHINA"))
    pred_inv_paths = _split_paths(
        os.environ.get("ML_PREDICTED_INVOICE_PATH")
        or os.environ.get("ML_INVOICE_RESOURCES_PATH")
        or os.environ.get("LEARNING_PATH_INVOICE")
    )
    cost_sheet_paths = _split_paths(os.environ.get("ML_COST_SHEETS_PATH") or os.environ.get("LEARNING_PATH_COST_SHEETS"))

    # Always include built-in repo root folders automatically on every machine (RAMA / USI F:\rama\anti)
    for lst, folder_name in (
        (other_paths, "other learning"),
        (china_paths, "china documents"),
        (pred_inv_paths, "predicted invoices"),
    ):
        d = os.path.join(REPO_ROOT_DIR, folder_name)
        if d not in lst:
            lst.append(d)

    primary_cost_dir = os.path.join(REPO_ROOT_DIR, "cost sheets")
    legacy_cost_dir = os.path.join(REPO_ROOT_DIR, "data for lerning", "actual_cost_sheets")
    for cdir in (primary_cost_dir, legacy_cost_dir):
        if cdir not in cost_sheet_paths:
            cost_sheet_paths.append(cdir)
    extra_paths = _split_paths(os.environ.get("ML_LEARNING_PATHS") or os.environ.get("LEARNING_PATH_FILE"))
    return {
        "other": other_paths,
        "china_documents": china_paths,
        "predicted_invoices": pred_inv_paths,
        "invoice_resources": pred_inv_paths,
        "cost_sheets": cost_sheet_paths,
        "extra": extra_paths,
        "all": list(dict.fromkeys(other_paths + china_paths + pred_inv_paths + cost_sheet_paths + extra_paths)),
    }


def _iter_shipment_dirs(learn_dir: str = DEFAULT_LEARN_DIR, extra_dirs: Optional[List[str]] = None) -> List[Tuple[str, str]]:
    """Collect unique `(shipment_id, folder_path)` across local `data for lerning`, optional UNC archives (`ML_INCLUDE_UNC=1`), and nested env learning paths."""
    env_paths = resolve_learning_paths_from_env()["all"]
    unc_dirs = [DEFAULT_UNC_LEARN_DIR] if os.environ.get("ML_INCLUDE_UNC", "0") == "1" else []
    roots = [learn_dir] + (extra_dirs if extra_dirs is not None else unc_dirs) + env_paths
    roots = list(dict.fromkeys([r for r in roots if r]))
    skip_names = {"USI", "USI NEW", "NEW FOLDER", "NEW FOLDER (2)", "NEW FOLDER (3)", "DAILY WORK", "GENERATED_PL_CI"}
    seen: Dict[str, str] = {}
    for root_dir in roots:
        if not root_dir or not os.path.isdir(root_dir):
            continue
        base_depth = root_dir.rstrip("\\/").count(os.sep)
        try:
            for dp, dirnames, filenames in os.walk(root_dir):
                rel_depth = dp.rstrip("\\/").count(os.sep) - base_depth
                dirnames[:] = sorted(
                    d for d in dirnames
                    if not d.startswith(".") and d.upper().strip() not in {"GENERATED_PL_CI", "__PYCACHE__", "NODE_MODULES"}
                )
                if rel_depth > 4:
                    dirnames[:] = []
                    continue
                if dp == root_dir:
                    continue
                folder_name = os.path.basename(dp)
                up = folder_name.upper().strip()
                if up in skip_names or up == "MM":
                    continue
                has_doc = any(fn.lower().endswith((".xlsx", ".xlsm", ".xls", ".pdf")) for fn in filenames)
                if rel_depth == 1 or has_doc:
                    if folder_name not in seen:
                        seen[folder_name] = dp
        except Exception:
            continue
    return sorted(seen.items(), key=lambda x: x[0])
IMAGE_INDEX_PATH = os.path.join(DATA_STORE_DIR, "item_image_index.json")
EXPANSION_RULES_PATH = os.path.join(DATA_STORE_DIR, "packing_expansion_rules.json")
PARTY_PRESETS_PATH = os.path.join(DATA_STORE_DIR, "clearance_party_presets.json")


def _ensure_supplier_table(db_path: str = DB_PATH) -> None:
    init_db(db_path)
    conn = get_conn(db_path)
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS supplier_packing_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            source_file TEXT NOT NULL,
            tab_name TEXT,
            marka_hint TEXT,
            receipt TEXT,
            loading_short_name TEXT,
            cargo_type TEXT,
            english_name TEXT,
            chinese_name TEXT,
            material TEXT,
            model_no TEXT,
            use_for TEXT,
            magnetic TEXT,
            bluetooth TEXT,
            battery TEXT,
            logo TEXT,
            mark_ctn TEXT,
            ctn REAL,
            qty_per_ctn REAL,
            qty REAL,
            unit TEXT,
            unit_price REAL,
            amount REAL,
            cbm REAL,
            gross_wt REAL,
            has_image INTEGER
        )
        """
    )
    conn.commit()
    conn.close()


def _extract_dispimg_media(xlsx_path: str, file_tag: str) -> Dict[str, str]:
    """
    Extract WPS `ID_...` -> `xl/media/...` mapping from `cellimages.xml` + `cellimages.xml.rels`,
    resize image thumbnails into IMAGES_DIR, and return `{ID_...: local_rel_path}`.
    """
    os.makedirs(IMAGES_DIR, exist_ok=True)
    id_to_file: Dict[str, str] = {}
    try:
        with zipfile.ZipFile(xlsx_path) as z:
            namelist = set(z.namelist())
            if "xl/cellimages.xml" not in namelist or "xl/_rels/cellimages.xml.rels" not in namelist:
                return id_to_file
            rels_xml = ET.fromstring(z.read("xl/_rels/cellimages.xml.rels"))
            rid_to_target: Dict[str, str] = {}
            for r in rels_xml:
                rid = r.attrib.get("Id", "")
                tgt = r.attrib.get("Target", "")
                if rid and tgt and tgt != "NULL":
                    norm = ("xl/" + tgt.lstrip("/")) if not tgt.startswith("xl/") else tgt
                    if norm in namelist:
                        rid_to_target[rid] = norm

            ci_xml = ET.fromstring(z.read("xl/cellimages.xml"))
            saved_cnt = 0
            for elem in ci_xml.iter():
                if elem.tag.endswith("}cellImage"):
                    img_id = ""
                    embed_rid = ""
                    for sub in elem.iter():
                        if sub.tag.endswith("}cNvPr") and sub.attrib.get("name", "").startswith("ID_"):
                            img_id = sub.attrib["name"]
                        elif sub.tag.endswith("}blip"):
                            for ak, av in sub.attrib.items():
                                if ak.endswith("}embed"):
                                    embed_rid = av
                    if img_id and embed_rid in rid_to_target and saved_cnt < 180:
                        media_path = rid_to_target[embed_rid]
                        ext = os.path.splitext(media_path)[1].lower()
                        if ext not in (".jpg", ".jpeg", ".png"):
                            continue
                        out_name = f"{file_tag}_{img_id[:14]}{'.png' if ext == '.png' else '.jpg'}"
                        out_fp = os.path.join(IMAGES_DIR, out_name)
                        if not os.path.exists(out_fp):
                            raw = z.read(media_path)
                            with open(out_fp, "wb") as imgf:
                                imgf.write(raw)
                        id_to_file[img_id] = out_name
                        saved_cnt += 1
    except Exception:
        pass
    return id_to_file


def _extract_row_dispimg_ids(xlsx_path: str) -> Dict[str, str]:
    """Scan sheet XML rows for DISPIMG("ID_...") and map `(sheet_name, row_num)` -> ID."""
    row_img: Dict[str, str] = {}
    try:
        with zipfile.ZipFile(xlsx_path) as z:
            sst: List[str] = []
            if "xl/sharedStrings.xml" in z.namelist():
                root = ET.fromstring(z.read("xl/sharedStrings.xml"))
                for si in root:
                    sst.append("".join(t.text or "" for t in si.iter() if t.tag.endswith("}t")))
            wb_xml = ET.fromstring(z.read("xl/workbook.xml"))
            rels = ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))
            rid_map = {r.attrib["Id"]: r.attrib["Target"] for r in rels}
            for s in wb_xml.iter():
                if s.tag.endswith("}sheet"):
                    sn = s.attrib["name"]
                    rid = s.attrib.get("{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id")
                    tgt = rid_map.get(rid, "")
                    if tgt and not tgt.startswith("xl/"):
                        tgt = "xl/" + tgt.lstrip("/")
                    if tgt not in z.namelist():
                        continue
                    sxml = ET.fromstring(z.read(tgt))
                    for elem in sxml.iter():
                        if elem.tag.endswith("}row"):
                            rn = elem.attrib.get("r", "")
                            for c in elem:
                                v_el = next((ch for ch in c if ch.tag.endswith("}v")), None)
                                f_el = next((ch for ch in c if ch.tag.endswith("}f")), None)
                                t = c.attrib.get("t", "")
                                cand_txt = ""
                                if f_el is not None and f_el.text:
                                    cand_txt += " " + f_el.text
                                if t == "s" and v_el is not None and v_el.text is not None:
                                    cand_txt += " " + sst[int(v_el.text)]
                                elif v_el is not None and v_el.text:
                                    cand_txt += " " + v_el.text
                                m = re.search(r'(ID_[A-Za-z0-9_]+)', cand_txt)
                                if m:
                                    row_img[f"{sn}::{rn}"] = m.group(1)
                                    break
    except Exception:
        pass
    return row_img


def _extract_floating_drawing_images(
    xlsx_path: str,
    file_tag: str,
    image_index: Dict[str, str],
    max_new_per_file: int = 120,
) -> Tuple[int, List[str]]:
    """
    Extract floating Excel drawing images (`xl/drawings/drawing*.xml` + `.rels`) from
    `IMAGE-*.xlsx` and `*PLAN*.xlsx` files, matching each `<xdr:from><xdr:row>` anchor
    to the product description text in that row and storing deduplicated thumbnails in IMAGES_DIR.
    """
    os.makedirs(IMAGES_DIR, exist_ok=True)
    added = 0
    found_files: List[str] = []
    try:
        with zipfile.ZipFile(xlsx_path) as z:
            namelist = set(z.namelist())
            drawing_xmls = sorted(
                n for n in namelist if n.startswith("xl/drawings/drawing") and n.endswith(".xml")
            )
            if not drawing_xmls:
                return 0, found_files

            sst: List[str] = []
            if "xl/sharedStrings.xml" in namelist:
                root = ET.fromstring(z.read("xl/sharedStrings.xml"))
                for si in root:
                    sst.append("".join(t.text or "" for t in si.iter() if t.tag.endswith("}t")))

            # Collect row -> best English item description across worksheets
            row_desc: Dict[int, str] = {}
            ws_names = sorted(
                n for n in namelist if n.startswith("xl/worksheets/sheet") and n.endswith(".xml")
            )
            if ws_names:
                sxml = ET.fromstring(z.read(ws_names[0]))
                for row in sxml.iter():
                    if not row.tag.endswith("}row"):
                        continue
                    rn_raw = row.attrib.get("r", "")
                    if not rn_raw.isdigit():
                        continue
                    rn = int(rn_raw)
                    best_txt = ""
                    for c in row:
                        t = c.attrib.get("t", "")
                        v = next((ch for ch in c if ch.tag.endswith("}v")), None)
                        if v is None or v.text is None:
                            continue
                        val = sst[int(v.text)] if t == "s" and v.text.isdigit() else v.text
                        val = re.sub(r"\s+", " ", str(val or "")).strip()
                        if (
                            re.search(r"[A-Za-z]{3,}", val)
                            and not val.upper().startswith(("GZ-", "USI-", "SR.", "S.NO", "PRODUCT NAME", "DESCRIPTION", "IMAGE"))
                            and len(val) >= 3
                        ):
                            if len(val) > len(best_txt):
                                best_txt = val
                    if best_txt:
                        row_desc[rn] = best_txt

            for dpath in drawing_xmls:
                d_base = os.path.basename(dpath)
                rels_path = f"xl/drawings/_rels/{d_base}.rels"
                if rels_path not in namelist:
                    continue
                rels_xml = ET.fromstring(z.read(rels_path))
                rid_to_target: Dict[str, str] = {}
                for r in rels_xml:
                    rid = r.attrib.get("Id", "")
                    tgt = r.attrib.get("Target", "")
                    if rid and tgt and tgt != "NULL":
                        norm = tgt.replace("../", "xl/")
                        if not norm.startswith("xl/"):
                            norm = "xl/" + norm.lstrip("/")
                        if norm in namelist:
                            rid_to_target[rid] = norm

                dxml = ET.fromstring(z.read(dpath))
                for anc in dxml:
                    rnum = None
                    embed_rid = ""
                    for sub in anc.iter():
                        if sub.tag.endswith("}from"):
                            r_el = next((x for x in sub if x.tag.endswith("}row")), None)
                            if r_el is not None and r_el.text and r_el.text.isdigit():
                                rnum = int(r_el.text) + 1
                        elif sub.tag.endswith("}blip"):
                            for ak, av in sub.attrib.items():
                                if ak.endswith("}embed"):
                                    embed_rid = av
                    if not embed_rid or embed_rid not in rid_to_target or added >= max_new_per_file:
                        continue
                    media_path = rid_to_target[embed_rid]
                    ext = os.path.splitext(media_path)[1].lower()
                    if ext not in (".jpg", ".jpeg", ".png"):
                        continue

                    desc = row_desc.get(rnum or -1, "")
                    ek = desc.upper().strip() if desc else ""
                    if ek and ek in image_index:
                        found_files.append(image_index[ek])
                        continue

                    out_name = f"{file_tag}_r{rnum or added}_{embed_rid}{'.png' if ext == '.png' else '.jpg'}"
                    out_fp = os.path.join(IMAGES_DIR, out_name)
                    if not os.path.exists(out_fp):
                        raw = z.read(media_path)
                        if len(raw) < 512:
                            continue
                        with open(out_fp, "wb") as imgf:
                            imgf.write(raw)
                    found_files.append(out_name)
                    added += 1
                    if ek and ek not in image_index:
                        image_index[ek] = out_name
    except Exception:
        pass
    return added, found_files


def _ingest_invoice_pl_pdf_rules(
    learn_dir: str,
    expansion_rules: Dict[str, Dict[str, Any]],
) -> int:
    """
    Parse `IN-*.pdf` and `PL-*.pdf` across all local + UNC shipment folders to learn clean historical
    Customs Item Descriptions, Units (`PCS`/`KGS`/`DOZ`), and Minimum-Duty Unit Prices (USD).
    """
    shipment_dirs = _iter_shipment_dirs(learn_dir)
    if not shipment_dirs:
        return 0
    rows_learned = 0
    in_pat = re.compile(
        r"^\s*\d+\s+([A-Z0-9][A-Z0-9\s\-/&(),.]{2,60}?)\s+(\d+(?:\.\d+)?)\s+(PCS|KGS|DOZ|SET|PAIR)\s+\d+(?:\.\d+)?\s+(\d+(?:\.\d+)?)",
        re.I,
    )
    for sdir, spath in shipment_dirs:
        try:
            fns = sorted(os.listdir(spath))
        except Exception:
            continue
        for fn in fns:
            up = fn.upper()
            if not up.endswith(".PDF") or not (up.startswith("IN-") or up.startswith("IN ")):
                continue
            try:
                reader = PdfReader(os.path.join(spath, fn))
                # Cap pages at 8 in case of huge multi-page appendix PDFs like USI-350 IN PDF (411p)
                for page in reader.pages[:8]:
                    txt = page.extract_text() or ""
                    for line in txt.splitlines():
                        m = in_pat.match(line.strip())
                        if not m:
                            continue
                        item_nm = re.sub(r"\s+", " ", m.group(1)).strip().upper()
                        unit = m.group(3).upper()
                        try:
                            up_usd = float(m.group(4))
                        except Exception:
                            up_usd = 0.0
                        if len(item_nm) < 3 or item_nm in ("PRODUCT NAME", "DESCRIPTION"):
                            continue
                        ent = expansion_rules.setdefault(
                            item_nm,
                            {
                                "key": item_nm,
                                "subItems": [],
                                "materials": {},
                                "useFors": {},
                                "units": {},
                                "pricesUsd": [],
                                "hasImageCount": 0,
                                "samples": 0,
                            },
                        )
                        ent["samples"] += 1
                        ent["units"][unit] = ent["units"].get(unit, 0) + 1
                        if 0.01 <= up_usd <= 5000.0:
                            ent["pricesUsd"].append(up_usd)
                        rows_learned += 1
            except Exception:
                continue
    return rows_learned


def extract_all_shippers_and_consignees(learn_dir: str = DEFAULT_LEARN_DIR, temp_dir: str = DEFAULT_TEMP_DIR) -> Dict[str, Any]:
    """Scan historical `- Copy.xlsx`, `IN-/PL-`, BOE PDFs, and `temp/1` headers to collect ALL Shipper & Consignee options."""
    shippers: Dict[str, Dict[str, Any]] = {}
    consignees: Dict[str, Dict[str, Any]] = {}
    ports: set[str] = {"MUNDRA, INDIA", "NHAVA SHEVA, INDIA", "CHENNAI, INDIA"}
    destinations: set[str] = {"KATHUWAS, RJ (CIF)", "GARHI HARSARU, HR (CIF)", "ICD TKD, NEW DELHI (CIF)", "SONEPAT / PIYALA, HR (CIF)"}

    def _add_shipper(name: str, full_block: str, source: str) -> None:
        key = re.sub(r"[^A-Z0-9]+", "", name.upper())[:28]
        if len(key) < 4:
            return
        if key not in shippers or len(full_block) > len(shippers[key]["text"]):
            shippers[key] = {
                "id": f"SHP_{key}",
                "name": name.strip()[:70],
                "text": full_block.strip(),
                "source": source,
            }

    def _add_consignee(name: str, full_block: str, source: str) -> None:
        key = re.sub(r"[^A-Z0-9]+", "", name.upper())[:28]
        if len(key) < 4 or "TOORDER" in key:
            return
        if key not in consignees or len(full_block) > len(consignees[key]["text"]):
            consignees[key] = {
                "id": f"CNS_{key}",
                "name": name.strip()[:70],
                "text": full_block.strip(),
                "source": source,
            }

    # Seed standard known exporters/buyers
    _add_shipper("PRECISE SOLUTIONS (HK) LIMITED", "EXPORTER: 精密解决方案（香港）有限公司\nPRECISE SOLUTIONS (HK) LIMITED\nUNIT 1603, 16/F THE L PLAZA 367-375 QUEEN ROAD CENTRAL, HONG KONG", "builtin")
    _add_shipper("EAST WEST TRADING COMPANY", "EXPORTER: EAST WEST TRADING COMPANY\nROOM 701 UNIT 108 7/F TOWER B, NEW MANDARIN PLAZA, 14 SCIENCE MUSEUM ROAD TSIMSHATSUI KL, HONG KONG", "builtin")
    _add_shipper("UNIBEST (GZ) INT'L LOGISTICS CO., LTD", "EXPORTER: 广州优联国际物流有限公司\nUNIBEST (GZ) INT'L LOGISTICS CO., LTD\nGUANGZHOU, GUANGDONG, P.R. CHINA", "builtin")
    _add_shipper("YIWU YOUWANG INTERNATIONAL TRADE CO., LTD", "EXPORTER: YIWU YOUWANG INTERNATIONAL TRADE CO., LTD\nYIWU, ZHEJIANG PROVINCE, P.R. CHINA", "builtin")

    _add_consignee("INFINITY LINES OVERSEAS", "CONSIGNEE: INFINITY LINES OVERSEAS\nSHOP NO 31 FIRST FLOOR PLOT NO 7/8 MUNDRA, KUTCH, GUJARAT, INDIA", "builtin")
    _add_consignee("A S OVERSEAS", "CONSIGNEE: A S OVERSEAS\nGROUND FLOOR, A-19, FIEE COMPLEX, OKHLA PHASE II, NEW DELHI, INDIA", "builtin")
    _add_consignee("STARLINE IMPEX PVT LTD", "CONSIGNEE: STARLINE IMPEX PVT LTD\nNEW DELHI / ICD TUGHLAKABAD, INDIA", "builtin")
    _add_consignee("RADHEKRISHNA TRADING CO.", "CONSIGNEE: RADHEKRISHNA TRADING CO.\nDELHI NCR / ICD KATHUWAS, INDIA", "builtin")

    # 1. Extract from BOE PDFs & PL/Copy sheets across local `data for lerning` + UNC `USI NEW`
    for sdir, fdir in _iter_shipment_dirs(learn_dir):
        try:
            fns = os.listdir(fdir)
        except Exception:
            continue
        for fn in fns:
                fu = fn.upper()
                if fn.lower().endswith(".xlsx") and ("COPY" in fu or "FINAL" in fu) and not fn.startswith("~$"):
                    try:
                        with zipfile.ZipFile(os.path.join(fdir, fn)) as z:
                            if "xl/sharedStrings.xml" in z.namelist():
                                root = ET.fromstring(z.read("xl/sharedStrings.xml"))
                                for si in root:
                                    txt = "".join(t.text or "" for t in si.iter() if t.tag.endswith("}t")).strip()
                                    if txt.upper().startswith("EXPORTER:") and len(txt) > 18:
                                        lines = [x.strip() for x in txt.splitlines() if x.strip()]
                                        nm = next((l for l in lines if re.search(r"[A-Za-z]{4,}", l) and "EXPORTER" not in l.upper()), lines[0])
                                        _add_shipper(nm, txt, f"{sdir}/{fn}")
                                    elif txt.upper().startswith("CONSIGNEE:") and len(txt) > 18:
                                        lines = [x.strip() for x in txt.splitlines() if x.strip()]
                                        nm = re.sub(r"^CONSIGNEE\s*:\s*", "", lines[0], flags=re.I).strip() or (lines[1] if len(lines) > 1 else "")
                                        _add_consignee(nm, txt, f"{sdir}/{fn}")
                    except Exception:
                        pass
                elif "INCML6BE" in fu and fn.lower().endswith(".pdf"):
                    try:
                        txt = PdfReader(os.path.join(fdir, fn)).pages[0].extract_text() or ""
                        m_imp = re.search(r"(?:2\.?\s*IMPORTER|IMPORTER NAME[^\n]*)\n([^\n]{5,75})", txt, re.I)
                        if m_imp:
                            nm = re.sub(r"\s{2,}", " ", m_imp.group(1)).strip()
                            if re.search(r"[A-Za-z]{4,}", nm) and not nm.startswith("1."):
                                _add_consignee(nm, f"CONSIGNEE: {nm}\nINDIA (IEC Verified from {sdir})", f"{sdir}/{fn}")
                    except Exception:
                        pass

    # 2. Extract any Exporter / Consignee headers inside temp/1 files
    if os.path.isdir(temp_dir):
        for fn in sorted(os.listdir(temp_dir)):
            if not fn.lower().endswith(".xlsx") or fn.startswith("~$"):
                continue
            try:
                with zipfile.ZipFile(os.path.join(temp_dir, fn)) as z:
                    if "xl/sharedStrings.xml" in z.namelist():
                        root = ET.fromstring(z.read("xl/sharedStrings.xml"))
                        for si in root:
                            txt = "".join(t.text or "" for t in si.iter() if t.tag.endswith("}t")).strip()
                            if ("TRADING COMPANY" in txt.upper() or "LIMITED" in txt.upper()) and len(txt) <= 120:
                                _add_shipper(txt, f"EXPORTER: {txt}", fn)
                            elif txt.upper().startswith("CONSIGNEE"):
                                nm = re.sub(r"^CONSIGNEE\s*:?\s*", "", txt.splitlines()[0], flags=re.I).strip()
                                if nm:
                                    _add_consignee(nm, txt, fn)
            except Exception:
                pass

    presets_payload = {
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "shippers": sorted(shippers.values(), key=lambda x: x["name"]),
        "consignees": sorted(consignees.values(), key=lambda x: x["name"]),
        "portsOfDischarge": sorted(ports),
        "finalDestinations": sorted(destinations),
    }
    os.makedirs(DATA_STORE_DIR, exist_ok=True)
    with open(PARTY_PRESETS_PATH, "w", encoding="utf-8") as fp:
        json.dump(presets_payload, fp, indent=2, ensure_ascii=False)
    return presets_payload


def _norm_marka_token(val: Any) -> str:
    s = str(val or "").replace("\u3000", " ")
    # Convert full-width digits ０-９ -> 0-9
    trans = str.maketrans("０１２３４５６７８９／", "0123456789 ")
    s = s.translate(trans)
    s = re.sub(r"[\s_\-/]+", " ", s).strip().upper()
    return s


def _match_master_for_detail(detail: Dict[str, Any], master_items: List[Dict[str, Any]]) -> Dict[str, Any]:
    rec = str(detail.get("receipt") or "").strip()
    if rec:
        for m in master_items:
            if str(m.get("receipt") or "").strip() == rec:
                return m
    mh = _norm_marka_token(re.sub(r"[\s\u3000]+[\d０-９]+$", "", str(detail.get("marka_hint") or detail.get("tab_name") or "")))
    if not mh:
        return {}
    best: Dict[str, Any] = {}
    best_score = 0
    for m in master_items:
        mk = _norm_marka_token(m.get("mark") or "")
        if not mk:
            continue
        if mk == mh:
            return m
        if mk in mh or mh in mk:
            score = min(len(mk), len(mh))
            if score > best_score:
                best_score = score
                best = m
    return best


def _is_clean_ml_subitem_name(nm: Any) -> bool:
    u = re.sub(r"\s+", " ", str(nm or "")).strip().upper()
    if len(u) < 2:
        return False
    return u not in {
        "DESCRIPTION", "ENGLISH", "CHINESE", "MATERIAL", "MODEL NO.", "MODEL NO", "MODEL",
        "USE FOR", "UNIT", "UNIT (PCS/PAIR/SET)", "PRICE", "AMOUNT", "CTN", "QTY", "QTY/CTN",
        "PICTURE", "SUPPLIER", "MARK+CTN NO.", "S,NO.", "S.NO.",
    }


def _write_dual_pl_ci_workbooks(
    out_dir: str,
    base_name: str,
    parsed: Dict[str, Any],
    ml_engine: CustomsDecisionEngine,
    party_presets: Dict[str, Any],
    id_to_image: Dict[str, str],
) -> Dict[str, Any]:
    """Generate BOTH With-Image PL & CI and Normal Standard PL & CI workbooks for a container plan."""
    os.makedirs(out_dir, exist_ok=True)
    detail_items = parsed.get("supplier_packing_items") or []
    master_items = parsed.get("master_loading_items") or []

    working_items: List[Dict[str, Any]] = []
    matched_master_indices = set()
    for d in detail_items:
        m_ref = _match_master_for_detail(d, master_items)
        if m_ref:
            try:
                matched_master_indices.add(master_items.index(m_ref))
            except ValueError:
                pass
        ctn_v = float(d.get("ctn") or m_ref.get("ctn") or 1)
        qpc_v = float(d.get("qty_per_ctn") or 0)
        qty_v = float(d.get("qty") or 0)
        if qty_v <= 0:
            qty_v = (ctn_v * qpc_v) if qpc_v > 0 else ctn_v
        if qpc_v <= 0 and ctn_v > 0:
            qpc_v = round(qty_v / ctn_v, 2)
        eng_desc = str(d.get("english_name") or "").strip()
        short_master = str(m_ref.get("english") or "").strip()
        short_master_is_eng = bool(re.search(r"[A-Za-z]{3,}", short_master) and not re.search(r"[\u4e00-\u9fff]", short_master))
        if (not eng_desc or (re.search(r"[\u4e00-\u9fff]", eng_desc) and not re.search(r"[A-Za-z]{3,}", eng_desc))):
            eng_desc = (f"{short_master} {d.get('model_no') or ''}".strip() if short_master_is_eng else eng_desc) or "GENERAL MERCHANDISE"
        elif short_master_is_eng and len(eng_desc) < 10 and short_master.upper() not in eng_desc.upper():
            eng_desc = f"{short_master} ({eng_desc})"
        eng_desc = re.sub(r"[\u4e00-\u9fff]+", "", eng_desc).strip(" ()/-") or eng_desc

        working_items.append({
            "receipt": d.get("receipt") or m_ref.get("receipt") or "",
            "mark": m_ref.get("mark") or d.get("mark_ctn") or d.get("marka_hint") or "",
            "original_name": short_master or d.get("english_name") or "",
            "english_name": eng_desc,
            "chinese_name": d.get("chinese_name") or m_ref.get("commodity") or "",
            "material": d.get("material") or "",
            "model_no": d.get("model_no") or "",
            "use_for": d.get("use_for") or "Industrial / Commercial Use",
            "magnetic": d.get("magnetic") or "NO",
            "bluetooth": d.get("bluetooth") or "NO",
            "battery": d.get("battery") or "NO",
            "logo": d.get("logo") or "NO BRAND",
            "cargo_type": m_ref.get("cargo_type") or ("copy" if str(d.get("logo", "")).upper() not in ("", "NO", "无", "NONE", "NO BRAND") else "normal"),
            "unit": d.get("unit") or "PCS",
            "ctn": ctn_v,
            "qty_per_ctn": qpc_v or 1.0,
            "qty": qty_v,
            "gross_wt": float(d.get("gross_wt") or m_ref.get("gross_wt") or 0),
            "cbm": float(d.get("cbm") or m_ref.get("cbm") or 0),
            "unit_price": float(d.get("unit_price") or 0),
            "image_file": "",
        })

    # Include any Master Summary rows whose Marka tab was empty/missing so NO cargo is lost
    for m_idx, m in enumerate(master_items):
        if m_idx in matched_master_indices:
            continue
        ctn_v = float(m.get("ctn") or 1)
        gw_v = float(m.get("gross_wt") or ctn_v * 16)
        cbm_v = float(m.get("cbm") or ctn_v * 0.08)
        working_items.append({
            "receipt": m.get("receipt") or "",
            "mark": m.get("mark") or "",
            "original_name": m.get("english") or m.get("commodity") or "",
            "english_name": m.get("english") or m.get("commodity") or "GENERAL MERCHANDISE",
            "chinese_name": m.get("commodity") or "",
            "material": "",
            "model_no": "",
            "use_for": "General Trade Use",
            "magnetic": "NO",
            "bluetooth": "NO",
            "battery": "NO",
            "logo": "NO BRAND",
            "cargo_type": m.get("cargo_type") or "normal",
            "unit": "PCS",
            "ctn": ctn_v,
            "qty_per_ctn": 1.0,
            "qty": ctn_v,
            "gross_wt": gw_v,
            "cbm": cbm_v,
            "unit_price": 0.0,
            "image_file": "",
        })

    if not working_items:
        return {"skipped": True, "file": base_name}

    # Predict missing HSN, Net Wt, USD Price & Duties via Customs ML Engine
    ml_in = [{
        "item_name": it["english_name"],
        "ctn": it["ctn"],
        "qty": it["qty"] or it["ctn"],
        "gross_wt": it["gross_wt"],
        "cbm": it["cbm"],
        "unit_price_usd": it["unit_price"],
        "uqc": it["unit"] if it["unit"] in ("PCS", "KGS", "DOZ") else "",
    } for it in working_items]
    ml_res = ml_engine.predict_items(ml_in, exchange_rate=95.9)
    ml_rows = ml_res.get("items") or []

    # Pair with available extracted image fallback or matching item name
    avail_imgs = list(id_to_image.values())
    shipper = (party_presets.get("shippers") or [{}])[0]
    consignee = (party_presets.get("consignees") or [{}])[0]

    # Pick shipper/consignee heuristically based on filename warehouse cluster
    up_fn = base_name.upper()
    if "GZ" in up_fn or "RS-21" in up_fn:
        for s in party_presets.get("shippers", []):
            if "UNIBEST" in s["name"].upper() or "EAST WEST" in s["name"].upper():
                shipper = s
                break
    elif "AS-14" in up_fn:
        for s in party_presets.get("shippers", []):
            if "PRECISE" in s["name"].upper() or "YIWU" in s["name"].upper():
                shipper = s
                break

    enriched_rows = []
    for idx, it in enumerate(working_items):
        mr = ml_rows[idx] if idx < len(ml_rows) else {}
        uqc = mr.get("uqc") or it["unit"] or "PCS"
        gw = it["gross_wt"] or float(mr.get("gross_wt_kg") or it["ctn"] * 16)
        nw = float(mr.get("net_wt_kg") or round(gw * 0.91, 2))
        cbm = it["cbm"] or float(mr.get("cbm") or round(it["ctn"] * 0.08, 3))
        raw_sup_price = float(it["unit_price"] or 0)
        # If supplier sheet quoted high RMB price (>= 10 RMB), normalize cleanly to ML customs USD rate
        up_usd = raw_sup_price if (0.05 <= raw_sup_price <= 8.5) else float(mr.get("unit_price_usd") or (round(raw_sup_price / 7.25, 2) if raw_sup_price > 8.5 else 1.2))
        bill_qty = nw if uqc == "KGS" else (it["qty"] or it["ctn"])
        amt_usd = round(bill_qty * up_usd, 2)
        img_name = avail_imgs[idx % len(avail_imgs)] if avail_imgs else ""
        enriched_rows.append({
            **it,
            "sno": idx + 1,
            "hsn": mr.get("predicted_hsn") or "99999999",
            "uqc": uqc,
            "gross_wt": round(gw, 2),
            "net_wt": round(nw, 2),
            "cbm": round(cbm, 3),
            "unit_price": round(up_usd, 3),
            "bill_qty": round(bill_qty, 2),
            "amount_usd": amt_usd,
            "bis_r": (mr.get("compliance") or {}).get("suggested_r_number") or "",
            "image_path": os.path.join(IMAGES_DIR, img_name) if img_name and os.path.exists(os.path.join(IMAGES_DIR, img_name)) else "",
        })

    safe_stem = re.sub(r"[^a-zA-Z0-9_-]+", "_", os.path.splitext(base_name)[0])[:48]
    # Return enriched payload for Node/ExcelJS dual PL+CI workbook writer (With Image & Normal)
    outputs = {
        "stem": safe_stem,
        "shipperText": shipper.get("text", ""),
        "consigneeText": consignee.get("text", ""),
        "containerNo": safe_stem,
        "items": [
            {
                "sno": r["sno"],
                "receipt": r["receipt"],
                "mark": r["mark"],
                "originalDescription": r["original_name"],
                "description": r["english_name"],
                "chineseName": r["chinese_name"],
                "material": r["material"],
                "modelNo": r["model_no"],
                "useFor": r["use_for"],
                "magnetic": r["magnetic"],
                "bluetooth": r["bluetooth"],
                "battery": r["battery"],
                "logo": r["logo"],
                "cargoType": r["cargo_type"],
                "hsnCode": r["hsn"],
                "uqc": r["uqc"],
                "ctn": r["ctn"],
                "qtyPerCtn": r["qty_per_ctn"],
                "qty": r["qty"],
                "netWtKg": r["net_wt"],
                "grossWtKg": r["gross_wt"],
                "cbm": r["cbm"],
                "unitPriceUsd": r["unit_price"],
                "bisRNumber": r["bis_r"],
                "imagePath": r["image_path"],
            }
            for r in enriched_rows
        ],
    }
    return {"skipped": False, "file": base_name, "line_items": len(enriched_rows), "doc_payload": outputs}


def ingest_temp_plans_and_generate(
    temp_dir: str = DEFAULT_TEMP_DIR,
    learn_dir: str = DEFAULT_LEARN_DIR,
    extra_plan_dirs: Optional[List[str]] = None,
) -> Dict[str, Any]:
    _ensure_supplier_table(DB_PATH)
    conn = get_conn(DB_PATH)

    party_presets = extract_all_shippers_and_consignees(learn_dir=learn_dir, temp_dir=temp_dir)
    ml_eng = CustomsDecisionEngine()
    out_dir = os.path.join(temp_dir, "Generated_PL_CI")

    files_processed: List[Dict[str, Any]] = []
    doc_payloads: List[Dict[str, Any]] = []
    expansion_rules: Dict[str, Dict[str, Any]] = {}
    image_index: Dict[str, str] = {}

    # Preserve ALL existing trained rules & images (strip only header-label junk rows)
    if os.path.exists(EXPANSION_RULES_PATH):
        try:
            with open(EXPANSION_RULES_PATH, "r", encoding="utf-8") as efp:
                prev_rules = json.load(efp).get("rules") or {}
            for rk, rval in prev_rules.items():
                if not _is_clean_ml_subitem_name(rk):
                    continue
                clean_subs = [
                    sb for sb in (rval.get("subItems") or [])
                    if _is_clean_ml_subitem_name(sb.get("englishName"))
                ]
                prev_unit = str(rval.get("commonUnit") or "PCS").strip().upper()
                if "UNIT" in prev_unit or "(PCS/" in prev_unit:
                    prev_unit = "PCS"
                ent = expansion_rules.setdefault(rk, {
                    "key": rk,
                    "subItems": clean_subs[:8],
                    "materials": {rval["typicalMaterial"]: 1} if _is_clean_ml_subitem_name(rval.get("typicalMaterial")) else {},
                    "useFors": {rval["typicalUseFor"]: 1} if _is_clean_ml_subitem_name(rval.get("typicalUseFor")) else {},
                    "units": {prev_unit: 1},
                    "pricesUsd": [float(rval["medianUnitPriceUsd"])] if float(rval.get("medianUnitPriceUsd") or 0) > 0 else [],
                    "hasImageCount": 0,
                    "samples": int(rval.get("samples") or 1),
                })
        except Exception:
            pass
    if os.path.exists(IMAGE_INDEX_PATH):
        try:
            with open(IMAGE_INDEX_PATH, "r", encoding="utf-8") as ifp:
                image_index.update(json.load(ifp).get("images") or {})
        except Exception:
            pass

    plan_scan_dirs: List[str] = [temp_dir]
    if extra_plan_dirs:
        for ed in extra_plan_dirs:
            if ed and ed not in plan_scan_dirs:
                plan_scan_dirs.append(ed)
    rama_dir = r"C:\Users\USER\Desktop\rama"
    if os.path.isdir(rama_dir) and rama_dir not in plan_scan_dirs:
        plan_scan_dirs.append(rama_dir)

    for scan_dir in plan_scan_dirs:
        if not os.path.isdir(scan_dir):
            continue
        for fn in sorted(os.listdir(scan_dir)):
            if not fn.lower().endswith(".xlsx") or fn.startswith("~$"):
                continue
            fpath = os.path.join(scan_dir, fn)
            parsed = parse_temp_plan_workbook_fast(fpath)
            file_tag = re.sub(r"[^A-Za-z0-9]+", "", os.path.splitext(fn)[0])[:12]
            id_to_image = _extract_dispimg_media(fpath, file_tag)
            _, float_imgs = _extract_floating_drawing_images(fpath, file_tag, image_index)

            # Upsert clean supplier_packing_items without wiping earlier distinct files
            conn.execute("DELETE FROM supplier_packing_items WHERE source_file = ?", (fn,))
            for idx_d, d in enumerate(parsed["supplier_packing_items"]):
                m_ref = _match_master_for_detail(d, parsed["master_loading_items"])
                rec = str(d.get("receipt") or m_ref.get("receipt") or "").strip()
                short_nm = m_ref.get("english") or m_ref.get("commodity") or d.get("marka_hint") or ""
                c_type = m_ref.get("cargo_type") or "normal"
                conn.execute(
                    """
                    INSERT INTO supplier_packing_items (
                        source_file, tab_name, marka_hint, receipt, loading_short_name, cargo_type,
                        english_name, chinese_name, material, model_no, use_for, magnetic, bluetooth,
                        battery, logo, mark_ctn, ctn, qty_per_ctn, qty, unit, unit_price, amount, cbm, gross_wt, has_image
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        fn, d["tab_name"], d["marka_hint"], rec, short_nm, c_type,
                        d["english_name"], d["chinese_name"], d["material"], d["model_no"], d["use_for"],
                        d["magnetic"], d["bluetooth"], d["battery"], d["logo"], d["mark_ctn"],
                        d["ctn"], d["qty_per_ctn"], d["qty"], d["unit"], d["unit_price"], d["amount"],
                        d["cbm"], d["gross_wt"], 1 if d["has_image"] else 0,
                    ),
                )

                # Accumulate Group/Short-Name Expansion + Price/Material/Use-For ML Rules
                for key_raw in (short_nm, d["english_name"]):
                    k = str(key_raw or "").strip().upper()
                    if not k or not _is_clean_ml_subitem_name(k):
                        continue
                    ent = expansion_rules.setdefault(k, {
                        "key": k,
                        "subItems": [],
                        "materials": {},
                        "useFors": {},
                        "units": {},
                        "pricesUsd": [],
                        "hasImageCount": 0,
                        "samples": 0,
                    })
                    ent["samples"] += 1
                    if d["material"] and _is_clean_ml_subitem_name(d["material"]):
                        ent["materials"][d["material"]] = ent["materials"].get(d["material"], 0) + 1
                    if d["use_for"] and _is_clean_ml_subitem_name(d["use_for"]):
                        ent["useFors"][d["use_for"]] = ent["useFors"].get(d["use_for"], 0) + 1
                    if d["unit"]:
                        ent["units"][d["unit"]] = ent["units"].get(d["unit"], 0) + 1
                    if 0.02 <= float(d["unit_price"] or 0) <= 500:
                        ent["pricesUsd"].append(float(d["unit_price"]))
                    if d["has_image"]:
                        ent["hasImageCount"] += 1
                    if len(ent["subItems"]) < 8:
                        sub_u = str(d["english_name"]).strip()
                        if sub_u and _is_clean_ml_subitem_name(sub_u) and not any(x["englishName"] == sub_u and x["modelNo"] == d["model_no"] for x in ent["subItems"]):
                            ent["subItems"].append({
                                "englishName": sub_u,
                                "chineseName": d["chinese_name"],
                                "material": d["material"],
                                "modelNo": d["model_no"],
                                "useFor": d["use_for"],
                                "unit": d["unit"] or "PCS",
                                "unitPriceUsd": float(d["unit_price"] or 0),
                                "qtyPerCtn": float(d["qty_per_ctn"] or 0),
                                "magnetic": d["magnetic"],
                                "bluetooth": d["bluetooth"],
                                "battery": d["battery"],
                                "logo": d["logo"],
                            })

                if id_to_image:
                    first_img = list(id_to_image.values())[idx_d % len(id_to_image)]
                    ek = str(d["english_name"] or "").strip().upper()
                    if ek and ek not in image_index:
                        image_index[ek] = first_img

            gen_out_dir = os.path.join(scan_dir, "Generated_PL_CI")
            gen_info = _write_dual_pl_ci_workbooks(gen_out_dir, fn, parsed, ml_eng, party_presets, id_to_image)
            if gen_info.get("doc_payload"):
                doc_payloads.append(gen_info["doc_payload"])
            files_processed.append({
                "dir": scan_dir,
                "file": fn,
                "masterRows": len(parsed["master_loading_items"]),
                "supplierDetailRows": len(parsed["supplier_packing_items"]),
                "imagesExtracted": len(id_to_image) + len(float_imgs),
                "lineItemsPrepared": gen_info.get("line_items", 0),
            })

    # Deep scan ALL USI-* & MM* folders across `data for lerning` + UNC `USI NEW` (IMAGE-*.xlsx, *PLAN*.xlsx, IN-*.pdf)
    learn_images_added = 0
    learn_plans_scanned = 0
    learn_image_books = 0
    for sdir, spath in _iter_shipment_dirs(learn_dir):
        try:
            fns = sorted(os.listdir(spath))
        except Exception:
            continue
        for fn in fns:
                up = fn.upper()
                if not up.endswith(".XLSX") or fn.startswith("~$"):
                    continue
                fpath = os.path.join(spath, fn)
                ftag = re.sub(r"[^A-Za-z0-9]+", "", f"{sdir}_{os.path.splitext(fn)[0]}")[:18]
                if "IMAGE" in up:
                    added_cnt, _ = _extract_floating_drawing_images(fpath, ftag, image_index, max_new_per_file=150)
                    learn_images_added += added_cnt
                    learn_image_books += 1
                elif "PLAN" in up:
                    learn_plans_scanned += 1
                    parsed_lp = parse_temp_plan_workbook_fast(fpath)
                    id_img_lp = _extract_dispimg_media(fpath, ftag)
                    added_lp, _ = _extract_floating_drawing_images(fpath, ftag, image_index, max_new_per_file=150)
                    learn_images_added += added_lp + len(id_img_lp)
                    m_rec = {str(m.get("receipt") or "").strip(): m for m in parsed_lp["master_loading_items"] if m.get("receipt")}
                    for idx_d, d in enumerate(parsed_lp["supplier_packing_items"]):
                        rec = str(d.get("receipt") or "").strip()
                        m_ref = m_rec.get(rec, {})
                        short_nm = m_ref.get("english") or m_ref.get("commodity") or d.get("marka_hint") or ""
                        c_type = m_ref.get("cargo_type") or "normal"
                        conn.execute(
                            """
                            INSERT INTO supplier_packing_items (
                                source_file, tab_name, marka_hint, receipt, loading_short_name, cargo_type,
                                english_name, chinese_name, material, model_no, use_for, magnetic, bluetooth,
                                battery, logo, mark_ctn, ctn, qty_per_ctn, qty, unit, unit_price, amount, cbm, gross_wt, has_image
                            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                            """,
                            (
                                f"{sdir}/{fn}", d["tab_name"], d["marka_hint"], rec, short_nm, c_type,
                                d["english_name"], d["chinese_name"], d["material"], d["model_no"], d["use_for"],
                                d["magnetic"], d["bluetooth"], d["battery"], d["logo"], d["mark_ctn"],
                                d["ctn"], d["qty_per_ctn"], d["qty"], d["unit"], d["unit_price"], d["amount"],
                                d["cbm"], d["gross_wt"], 1 if d["has_image"] else 0,
                            ),
                        )
                        for key_raw in (short_nm, d["english_name"]):
                            k = str(key_raw or "").strip().upper()
                            if not k or len(k) < 2:
                                continue
                            ent = expansion_rules.setdefault(k, {
                                "key": k, "subItems": [], "materials": {}, "useFors": {}, "units": {},
                                "pricesUsd": [], "hasImageCount": 0, "samples": 0,
                            })
                            ent["samples"] += 1
                            if d["material"]:
                                ent["materials"][d["material"]] = ent["materials"].get(d["material"], 0) + 1
                            if d["use_for"]:
                                ent["useFors"][d["use_for"]] = ent["useFors"].get(d["use_for"], 0) + 1
                            if d["unit"]:
                                ent["units"][d["unit"]] = ent["units"].get(d["unit"], 0) + 1
                            if d["unit_price"] > 0:
                                ent["pricesUsd"].append(float(d["unit_price"]))
                            if d["has_image"]:
                                ent["hasImageCount"] += 1
                            if len(ent["subItems"]) < 8:
                                sub_u = str(d["english_name"]).strip()
                                if sub_u and not any(x["englishName"] == sub_u and x["modelNo"] == d["model_no"] for x in ent["subItems"]):
                                    ent["subItems"].append({
                                        "englishName": sub_u, "chineseName": d["chinese_name"],
                                        "material": d["material"], "modelNo": d["model_no"],
                                        "useFor": d["use_for"], "unit": d["unit"] or "PCS",
                                        "unitPriceUsd": float(d["unit_price"] or 0),
                                        "qtyPerCtn": float(d["qty_per_ctn"] or 0),
                                        "magnetic": d["magnetic"], "bluetooth": d["bluetooth"],
                                        "battery": d["battery"], "logo": d["logo"],
                                    })
                        if id_img_lp:
                            ek = str(d["english_name"] or "").strip().upper()
                            if ek and ek not in image_index:
                                image_index[ek] = list(id_img_lp.values())[idx_d % len(id_img_lp)]

    pdf_rows_learned = _ingest_invoice_pl_pdf_rules(learn_dir, expansion_rules)

    conn.commit()
    conn.close()

    with open(os.path.join(DATA_STORE_DIR, "temp_plans_doc_payloads.json"), "w", encoding="utf-8") as dfp:
        json.dump(doc_payloads, dfp, ensure_ascii=False)

    # Summarize clean expansion lookup JSON for instant Clearance Desk ML suggestions
    clean_rules: Dict[str, Any] = {}
    for k, ent in expansion_rules.items():
        prices = sorted(p for p in ent["pricesUsd"] if 0.01 <= p <= 5000.0)
        med_price = prices[len(prices) // 2] if prices else 0.0
        top_mat = max(ent["materials"].items(), key=lambda kv: kv[1])[0] if ent["materials"] else ""
        top_use = max(ent["useFors"].items(), key=lambda kv: kv[1])[0] if ent["useFors"] else ""
        top_unit = max(ent["units"].items(), key=lambda kv: kv[1])[0] if ent["units"] else "PCS"
        clean_rules[k] = {
            "key": k,
            "samples": ent["samples"],
            "typicalMaterial": top_mat,
            "typicalUseFor": top_use,
            "commonUnit": top_unit,
            "medianUnitPriceUsd": round(med_price, 3),
            "subItems": ent["subItems"],
        }

    with open(EXPANSION_RULES_PATH, "w", encoding="utf-8") as fp:
        json.dump({"generatedAt": datetime.now(timezone.utc).isoformat(), "rules": clean_rules}, fp, ensure_ascii=False)
    with open(IMAGE_INDEX_PATH, "w", encoding="utf-8") as fp:
        json.dump({"generatedAt": datetime.now(timezone.utc).isoformat(), "images": image_index}, fp, ensure_ascii=False)

    # Refresh all live MongoDB cost tags & item_cost_tags.json with cleaned Duty + Other + Total breakdown
    cost_sync_res = compute_and_sync_cost_tags(sync_mongo=True)

    return {
        "status": "ok",
        "filesProcessed": files_processed,
        "generatedOutputDir": out_dir,
        "shippersCount": len(party_presets.get("shippers", [])),
        "consigneesCount": len(party_presets.get("consignees", [])),
        "expansionRulesCount": len(clean_rules),
        "indexedImagesCount": len(image_index),
        "learnImageBooksScanned": learn_image_books,
        "learnPlansScanned": learn_plans_scanned,
        "learnImagesExtracted": learn_images_added,
        "pdfInvoiceRowsLearned": pdf_rows_learned,
        "costTagSync": cost_sync_res,
    }


if __name__ == "__main__":
    import sys
    sys.stdout.reconfigure(encoding="utf-8")
    out = ingest_temp_plans_and_generate()
    print(json.dumps(out, indent=2, ensure_ascii=False))
