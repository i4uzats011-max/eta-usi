"""
SQLite Knowledge Base + Vector Embedding Store for Customs, Loading, Packing, Risk & Duty ML.
Supports incremental folder scanning (new folders added to `data for lerning`) and `.zip` ingestion.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import sqlite3
from concurrent.futures import ProcessPoolExecutor, as_completed
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

import joblib
import numpy as np
from scipy.sparse import hstack
from sklearn.decomposition import TruncatedSVD
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.preprocessing import normalize

from .mongo_sync import sync_vectors_to_mongodb
from .parsers import parse_shipment_folder

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_STORE_DIR = os.path.join(BASE_DIR, "data")
DB_PATH = os.path.join(DATA_STORE_DIR, "customs_knowledge.db")
VECTOR_INDEX_PATH = os.path.join(DATA_STORE_DIR, "vector_index.npz")
VECTOR_META_PATH = os.path.join(DATA_STORE_DIR, "vector_meta.json")
VECTORIZER_PATH = os.path.join(DATA_STORE_DIR, "vector_embedder.joblib")


def ensure_dirs() -> None:
    os.makedirs(DATA_STORE_DIR, exist_ok=True)


def get_conn(db_path: str = DB_PATH) -> sqlite3.Connection:
    ensure_dirs()
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    return conn


def init_db(db_path: str = DB_PATH) -> None:
    conn = get_conn(db_path)
    cur = conn.cursor()
    cur.executescript(
        """
        CREATE TABLE IF NOT EXISTS shipments (
            shipment_id TEXT PRIMARY KEY,
            folder_sig TEXT,
            be_no TEXT,
            be_date TEXT,
            port_code TEXT,
            container_no TEXT,
            container_size TEXT,
            bl_cbm REAL,
            bl_gw REAL,
            bl_cartons INTEGER,
            ex_rate REAL,
            inv_usd REAL,
            tot_ass_val REAL,
            uplift_ratio REAL,
            bcd REAL,
            sws REAL,
            igst REAL,
            total_duty REAL,
            fine REAL,
            penalty REAL,
            assess_flag TEXT,
            exam_flag TEXT,
            pga_exam INTEGER,
            bis_doc_count INTEGER,
            tr_doc_count INTEGER,
            eb_total_val REAL,
            eb_igst_val REAL,
            eb_distance REAL,
            total_loading_ctn REAL,
            total_loading_cbm REAL,
            total_loading_gw REAL,
            total_loading_nw REAL,
            loading_item_count INTEGER,
            boe_item_count INTEGER,
            source_type TEXT,
            source_ref TEXT,
            updated_at TEXT
        );

        CREATE TABLE IF NOT EXISTS loading_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            shipment_id TEXT NOT NULL,
            warehouse TEXT,
            receipt TEXT,
            mark TEXT,
            item_name TEXT,
            ctn REAL,
            cbm REAL,
            gross_wt REAL,
            net_wt REAL,
            qty REAL,
            billing_qty REAL,
            clearance_rate REAL,
            amount_usd REAL,
            uqc TEXT,
            cbm_per_ctn REAL,
            gw_per_ctn REAL,
            nw_per_ctn REAL,
            tare_per_ctn REAL
        );

        CREATE TABLE IF NOT EXISTS boe_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            shipment_id TEXT NOT NULL,
            sno INTEGER,
            item_name TEXT,
            hsn_code TEXT,
            uqc TEXT,
            qty REAL,
            qty_pcs REAL,
            qty_kgs REAL,
            unit_price_usd REAL,
            amount_usd REAL,
            assess_val REAL,
            bcd_rate REAL,
            sws_rate REAL,
            igst_rate REAL,
            bcd_amt REAL,
            sws_amt REAL,
            igst_amt REAL,
            total_duty REAL,
            has_bis_tag INTEGER,
            bis_r_number TEXT,
            uplift_factor REAL
        );

        CREATE TABLE IF NOT EXISTS compliance_docs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            shipment_id TEXT NOT NULL,
            doc_type TEXT,
            filename TEXT,
            r_numbers TEXT,
            product_hint TEXT
        );

        CREATE TABLE IF NOT EXISTS stock_catalog (
            item_name TEXT PRIMARY KEY,
            hsn_code TEXT,
            gst_rate REAL,
            uqc TEXT
        );

        CREATE TABLE IF NOT EXISTS packing_split_mappings (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            shipment_id TEXT NOT NULL,
            receipt TEXT,
            original_item_name TEXT,
            declared_item_name TEXT,
            hsn_code TEXT,
            uqc TEXT,
            ctn REAL,
            qty REAL,
            amount_usd REAL
        );

        CREATE TABLE IF NOT EXISTS training_runs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            run_at TEXT,
            shipments_count INTEGER,
            loading_items_count INTEGER,
            boe_items_count INTEGER,
            vector_dim INTEGER,
            metrics_json TEXT,
            trigger_source TEXT
        );
        """
    )
    conn.commit()
    conn.close()


def folder_signature(folder_path: str) -> str:
    files = sorted(f for f in os.listdir(folder_path) if not f.startswith("~$"))
    parts = []
    for f in files:
        fp = os.path.join(folder_path, f)
        if os.path.isfile(fp):
            st = os.stat(fp)
            parts.append(f"{f}:{st.st_size}:{int(st.st_mtime)}")
    return hashlib.sha1("|".join(parts).encode("utf-8")).hexdigest()


def upsert_parsed_shipment(
    parsed: Dict[str, Any],
    folder_sig: str = "",
    source_type: str = "folder",
    source_ref: str = "",
    db_path: str = DB_PATH,
) -> None:
    init_db(db_path)
    conn = get_conn(db_path)
    cur = conn.cursor()
    sid = parsed["shipment_id"]
    bh = parsed["boe"]["header"]
    bl = parsed["bl"]
    eb = parsed["eway_bill"]
    comp = parsed["compliance"]
    load_items = parsed["loading"]["loading_items"]
    v2_hdr = parsed["v2"]["header"]
    v2_items = parsed["v2"]["items"]
    p3_items = parsed["boe"]["part3_items"]

    # Prefer v2_items when present (contains exact HSN, rates, qty_pcs, qty_kgs, duty, assess_val),
    # otherwise fall back to BOE Part-III + E-Way Bill items.
    eb_items = eb.get("itemList", []) if isinstance(eb, dict) else []

    ex_rate = float(bh.get("ex_rate") or 0.0)
    if ex_rate <= 0:
        ex_rate = float(v2_hdr.get("billing_ex_rate") or 95.5)

    inv_usd = float(bh.get("inv_usd") or v2_hdr.get("total_usd") or 0.0)
    tot_ass_val = float(bh.get("tot_ass_val") or v2_hdr.get("total_ass_val") or 0.0)
    uplift_ratio = (tot_ass_val / (inv_usd * ex_rate)) if (inv_usd > 0 and ex_rate > 0 and tot_ass_val > 0) else 1.0

    tot_ctn = sum(float(it.get("ctn", 0) or 0) for it in load_items)
    tot_cbm = sum(float(it.get("cbm", 0) or 0) for it in load_items)
    tot_gw = sum(float(it.get("gross_wt", 0) or 0) for it in load_items)
    tot_nw = sum(float(it.get("net_wt", 0) or 0) for it in load_items)

    # Clear old child rows for idempotent upsert
    cur.execute("DELETE FROM loading_items WHERE shipment_id = ?", (sid,))
    cur.execute("DELETE FROM boe_items WHERE shipment_id = ?", (sid,))
    cur.execute("DELETE FROM compliance_docs WHERE shipment_id = ?", (sid,))
    cur.execute("DELETE FROM packing_split_mappings WHERE shipment_id = ?", (sid,))

    for it in load_items:
        ctn = max(float(it.get("ctn", 0) or 0), 0.0)
        cbm = max(float(it.get("cbm", 0) or 0), 0.0)
        gw = max(float(it.get("gross_wt", 0) or 0), 0.0)
        nw = max(float(it.get("net_wt", 0) or 0), 0.0)
        denom = ctn if ctn > 0 else 1.0
        cur.execute(
            """
            INSERT INTO loading_items (
                shipment_id, warehouse, receipt, mark, item_name, ctn, cbm, gross_wt, net_wt,
                qty, billing_qty, clearance_rate, amount_usd, uqc,
                cbm_per_ctn, gw_per_ctn, nw_per_ctn, tare_per_ctn
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                sid,
                it.get("warehouse", ""),
                it.get("receipt", ""),
                it.get("mark", ""),
                it.get("item_name", ""),
                ctn,
                cbm,
                gw,
                nw,
                float(it.get("qty", 0) or 0),
                float(it.get("billing_qty", 0) or 0),
                float(it.get("clearance_rate", 0) or 0),
                float(it.get("amount_usd", 0) or 0),
                it.get("uqc", "PCS"),
                cbm / denom if ctn > 0 else 0.0,
                gw / denom if ctn > 0 else 0.0,
                nw / denom if ctn > 0 else 0.0,
                max(0.0, (gw - nw) / denom) if ctn > 0 else 0.0,
            ),
        )

    # Record Packing List / Invoice declared items paired with original Loading List items for rename & split ML
    grouped_pl_items = parsed.get("loading", {}).get("grouped_items") or []
    for git in grouped_pl_items:
        d_nm = str(git.get("item_name") or "").strip()
        if not d_nm:
            continue
        cur.execute(
            """
            INSERT INTO packing_split_mappings (
                shipment_id, receipt, original_item_name, declared_item_name, hsn_code, uqc, ctn, qty, amount_usd
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                sid,
                "",
                "",
                d_nm,
                "",
                str(git.get("uqc") or "PCS"),
                float(git.get("ctn", 0) or 0),
                float(git.get("qty", 0) or 0),
                float(git.get("amount_usd", 0) or 0),
            ),
        )

    # Insert BOE / v2 items
    boe_rows_source = v2_items if v2_items else []
    if not boe_rows_source and eb_items:
        for idx, eb_it in enumerate(eb_items, 1):
            p3_hsn = p3_items[idx - 1]["cth"] if idx - 1 < len(p3_items) else str(eb_it.get("hsnCode", ""))
            boe_rows_source.append({
                "sno": idx,
                "item_name": eb_it.get("productName", ""),
                "hsn_code": re.sub(r"\D", "", str(p3_hsn or ""))[:8],
                "uqc": eb_it.get("qtyUnit", "PCS"),
                "qty": float(eb_it.get("quantity", 0) or 0),
                "qty_pcs": float(eb_it.get("quantity", 0) or 0),
                "qty_kgs": 0.0,
                "unit_price_usd": 0.0,
                "amount_usd": 0.0,
                "assess_val": float(eb_it.get("taxableAmount", 0) or 0),
                "bcd_rate": 0.0,
                "sws_rate": 0.0,
                "igst_rate": float(eb_it.get("igstRate", 18) or 18),
                "bcd_amt": 0.0,
                "sws_amt": 0.0,
                "igst_amt": float(eb_it.get("taxableAmount", 0) or 0) * float(eb_it.get("igstRate", 18) or 18) / 100.0,
                "total_duty": 0.0,
            })

    for idx, bit in enumerate(boe_rows_source):
        nm = str(bit.get("item_name", "")).strip()
        hsn = str(bit.get("hsn_code", "")).strip()
        if not hsn and idx < len(p3_items):
            hsn = p3_items[idx].get("cth", "")
        r_match = re.findall(r"R[- ]?(\d{8})", nm.upper())
        has_bis = 1 if (r_match or "BIS" in nm.upper()) else 0
        r_num = f"R-{r_match[0]}" if r_match else ""
        amt_usd = float(bit.get("amount_usd", 0) or 0)
        ass_v = float(bit.get("assess_val", 0) or 0)
        item_uplift = (ass_v / (amt_usd * ex_rate)) if (amt_usd > 0 and ex_rate > 0 and ass_v > 0) else uplift_ratio

        cur.execute(
            """
            INSERT INTO boe_items (
                shipment_id, sno, item_name, hsn_code, uqc, qty, qty_pcs, qty_kgs,
                unit_price_usd, amount_usd, assess_val, bcd_rate, sws_rate, igst_rate,
                bcd_amt, sws_amt, igst_amt, total_duty, has_bis_tag, bis_r_number, uplift_factor
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                sid,
                int(bit.get("sno", idx + 1)),
                nm,
                hsn,
                bit.get("uqc", "PCS"),
                float(bit.get("qty", 0) or 0),
                float(bit.get("qty_pcs", 0) or 0),
                float(bit.get("qty_kgs", 0) or 0),
                float(bit.get("unit_price_usd", 0) or 0),
                amt_usd,
                ass_v,
                float(bit.get("bcd_rate", 0) or 0),
                float(bit.get("sws_rate", 0) or 0),
                float(bit.get("igst_rate", 18) or 18),
                float(bit.get("bcd_amt", 0) or 0),
                float(bit.get("sws_amt", 0) or 0),
                float(bit.get("igst_amt", 0) or 0),
                float(bit.get("total_duty", 0) or 0),
                has_bis,
                r_num,
                item_uplift,
            ),
        )

    for bd in comp.get("bis_docs", []):
        cur.execute(
            "INSERT INTO compliance_docs (shipment_id, doc_type, filename, r_numbers, product_hint) VALUES (?, ?, ?, ?, ?)",
            (sid, "BIS", bd.get("filename", ""), ",".join(bd.get("r_numbers", [])), ""),
        )
    for tr in comp.get("test_reports", []):
        cur.execute(
            "INSERT INTO compliance_docs (shipment_id, doc_type, filename, r_numbers, product_hint) VALUES (?, ?, ?, ?, ?)",
            (sid, "TEST_REPORT", tr.get("filename", ""), "", tr.get("product_hint", "")),
        )

    for st_entry in parsed["v2"].get("stock_catalog", []):
        cur.execute(
            "INSERT OR REPLACE INTO stock_catalog (item_name, hsn_code, gst_rate, uqc) VALUES (?, ?, ?, ?)",
            (st_entry["item_name"], st_entry["hsn_code"], st_entry["gst_rate"], st_entry["uqc"]),
        )

    cur.execute(
        """
        INSERT OR REPLACE INTO shipments (
            shipment_id, folder_sig, be_no, be_date, port_code, container_no, container_size,
            bl_cbm, bl_gw, bl_cartons, ex_rate, inv_usd, tot_ass_val, uplift_ratio,
            bcd, sws, igst, total_duty, fine, penalty, assess_flag, exam_flag, pga_exam,
            bis_doc_count, tr_doc_count, eb_total_val, eb_igst_val, eb_distance,
            total_loading_ctn, total_loading_cbm, total_loading_gw, total_loading_nw,
            loading_item_count, boe_item_count, source_type, source_ref, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            sid,
            folder_sig,
            bh.get("be_no"),
            bh.get("be_date"),
            bh.get("port_code"),
            bh.get("container_no"),
            bl.get("container_size") or ("40HC" if tot_cbm > 45 else "20GP"),
            float(bl.get("cbm") or tot_cbm or 0.0),
            float(bl.get("gross_wt_kg") or bh.get("gross_wt") or tot_gw or 0.0),
            int(bl.get("cartons") or bh.get("pkgs") or tot_ctn or 0),
            ex_rate,
            inv_usd,
            tot_ass_val,
            uplift_ratio,
            float(bh.get("bcd") or v2_hdr.get("total_bcd") or 0.0),
            float(bh.get("sws") or v2_hdr.get("total_sws_caidc") or 0.0),
            float(bh.get("igst") or v2_hdr.get("total_igst") or 0.0),
            float(bh.get("total_duty") or v2_hdr.get("total_duty") or 0.0),
            float(bh.get("fine") or 0.0),
            float(bh.get("penalty") or 0.0),
            bh.get("assess_flag", "N"),
            bh.get("exam_flag", "N"),
            1 if bh.get("pga_exam") else 0,
            len(comp.get("bis_r_numbers", [])),
            len(comp.get("test_reports", [])),
            float(eb.get("totalValue", 0) or 0) if isinstance(eb, dict) else 0.0,
            float(eb.get("igstValue", 0) or 0) if isinstance(eb, dict) else 0.0,
            float(eb.get("transDistance", 0) or 0) if isinstance(eb, dict) else 0.0,
            tot_ctn,
            tot_cbm,
            tot_gw,
            tot_nw,
            len(load_items),
            len(boe_rows_source),
            source_type,
            source_ref,
            datetime.now(timezone.utc).isoformat(),
        ),
    )

    conn.commit()
    conn.close()


def sync_data_directory(data_dir: str, force: bool = False, db_path: str = DB_PATH) -> Dict[str, Any]:
    """Scan `data for lerning` for any new or modified shipment folders and ingest them."""
    init_db(db_path)
    conn = get_conn(db_path)
    existing = {r["shipment_id"]: r["folder_sig"] for r in conn.execute("SELECT shipment_id, folder_sig FROM shipments")}
    stock_count = conn.execute("SELECT COUNT(*) FROM stock_catalog").fetchone()[0]
    conn.close()

    dirs = sorted(
        d for d in os.listdir(data_dir)
        if os.path.isdir(os.path.join(data_dir, d)) and not d.startswith(".")
    )
    ingested = []
    skipped = []
    errors = []

    to_parse: List[Tuple[str, str, str, bool]] = []
    need_stock = (stock_count == 0)
    for d in dirs:
        fp = os.path.join(data_dir, d)
        sig = folder_signature(fp)
        if not force and existing.get(d) == sig:
            skipped.append(d)
            continue
        read_st = need_stock and os.path.exists(os.path.join(fp, "v2.xlsm"))
        if read_st:
            need_stock = False
        to_parse.append((d, fp, sig, read_st))

    parsed_results: List[Tuple[str, str, str, Dict[str, Any]]] = []
    with ProcessPoolExecutor(max_workers=6) as pool:
        futs = {
            pool.submit(parse_shipment_folder, fp, d, read_st): (d, fp, sig)
            for (d, fp, sig, read_st) in to_parse
        }
        for fut in as_completed(futs):
            d, fp, sig = futs[fut]
            try:
                parsed = fut.result()
                parsed_results.append((d, fp, sig, parsed))
            except Exception as e:
                errors.append({"folder": d, "error": str(e)})

    for d, fp, sig, parsed in sorted(parsed_results, key=lambda x: x[0]):
        try:
            upsert_parsed_shipment(parsed, folder_sig=sig, source_type="folder", source_ref=fp, db_path=db_path)
            ingested.append(d)
        except Exception as e:
            errors.append({"folder": d, "error": str(e)})

    return {"total_folders": len(dirs), "ingested": ingested, "skipped": skipped, "errors": errors}


# ---------------------------------------------------------------------------
# Vector Store: Dense Text + Feature Embeddings for Fast Decision Retrieval
# ---------------------------------------------------------------------------
def build_vector_index(db_path: str = DB_PATH, sync_mongo: bool = True) -> Dict[str, Any]:
    """Build normalized dense vectors for BOE items, Loading items, and Shipments."""
    init_db(db_path)
    conn = get_conn(db_path)

    boe_rows = [dict(r) for r in conn.execute("SELECT * FROM boe_items ORDER BY id")]
    load_rows = [dict(r) for r in conn.execute("SELECT * FROM loading_items ORDER BY id")]
    ship_rows = [dict(r) for r in conn.execute("SELECT * FROM shipments ORDER BY shipment_id")]
    cat_rows = [dict(r) for r in conn.execute("SELECT * FROM stock_catalog ORDER BY item_name")]
    try:
        unstruct_rows = [
            dict(r)
            for r in conn.execute(
                "SELECT id, source_group, file_name, container_hint, summary_text FROM unstructured_learning_docs WHERE COALESCE(summary_text, '') != '' ORDER BY id"
            )
        ]
    except Exception:
        unstruct_rows = []
    conn.close()

    all_texts = (
        [r["item_name"] or "" for r in boe_rows]
        + [r["item_name"] or "" for r in load_rows]
        + [r["item_name"] or "" for r in cat_rows]
        + [
            f"{r.get('source_group','')} {r.get('container_hint','')} {r.get('file_name','')} {(r.get('summary_text') or '')[:900]}"
            for r in unstruct_rows
        ]
    )
    if not all_texts:
        return {"status": "empty", "vector_dim": 0}

    vec_word = TfidfVectorizer(ngram_range=(1, 2), min_df=1, max_features=4000, sublinear_tf=True)
    vec_char = TfidfVectorizer(analyzer="char_wb", ngram_range=(3, 5), min_df=2, max_features=6000, sublinear_tf=True)
    Xw = vec_word.fit_transform(all_texts)
    Xc = vec_char.fit_transform(all_texts)
    Xsp = hstack([Xw, Xc])

    n_comp = min(96, max(8, Xsp.shape[1] - 1), max(8, Xsp.shape[0] - 1))
    svd = TruncatedSVD(n_components=n_comp, random_state=42)
    X_dense = normalize(svd.fit_transform(Xsp)).astype(np.float32)

    nb = len(boe_rows)
    nl = len(load_rows)
    nc = len(cat_rows)
    boe_vecs = X_dense[:nb]
    load_vecs = X_dense[nb : nb + nl]
    cat_vecs = X_dense[nb + nl : nb + nl + nc]
    unstruct_vecs = X_dense[nb + nl + nc :]

    # Shipment vectors: mean BOE/loading embedding + normalized shipment metrics
    ship_vecs_list = []
    ship_ids = []
    boe_by_sid: Dict[str, List[int]] = {}
    for idx, r in enumerate(boe_rows):
        boe_by_sid.setdefault(r["shipment_id"], []).append(idx)
    load_by_sid: Dict[str, List[int]] = {}
    for idx, r in enumerate(load_rows):
        load_by_sid.setdefault(r["shipment_id"], []).append(idx)

    for sr in ship_rows:
        sid = sr["shipment_id"]
        ship_ids.append(sid)
        b_idxs = boe_by_sid.get(sid, [])
        l_idxs = load_by_sid.get(sid, [])
        if b_idxs:
            emb = boe_vecs[b_idxs].mean(axis=0)
        elif l_idxs:
            emb = load_vecs[l_idxs].mean(axis=0)
        else:
            emb = np.zeros(n_comp, dtype=np.float32)
        num_feats = np.array(
            [
                float(sr.get("total_loading_cbm") or 0) / 68.0,
                float(sr.get("total_loading_gw") or 0) / 28750.0,
                float(sr.get("total_loading_ctn") or 0) / 1000.0,
                float(sr.get("inv_usd") or 0) / 20000.0,
                float(sr.get("uplift_ratio") or 1.0),
                float(sr.get("bis_doc_count") or 0) / 10.0,
                float(sr.get("tr_doc_count") or 0) / 5.0,
                1.0 if float(sr.get("fine") or 0) > 0 else 0.0,
            ],
            dtype=np.float32,
        )
        v = np.concatenate([emb, num_feats])
        norm = np.linalg.norm(v)
        if norm > 0:
            v = v / norm
        ship_vecs_list.append(v)

    ship_vecs = np.vstack(ship_vecs_list).astype(np.float32) if ship_vecs_list else np.zeros((0, n_comp + 8), dtype=np.float32)

    ensure_dirs()
    joblib.dump({"vec_word": vec_word, "vec_char": vec_char, "svd": svd, "n_comp": n_comp}, VECTORIZER_PATH, compress=3)
    np.savez_compressed(
        VECTOR_INDEX_PATH,
        boe_vecs=boe_vecs,
        load_vecs=load_vecs,
        cat_vecs=cat_vecs,
        unstruct_vecs=unstruct_vecs,
        ship_vecs=ship_vecs,
    )
    meta = {
        "built_at": datetime.now(timezone.utc).isoformat(),
        "vector_dim": n_comp,
        "boe_items": [
            {
                "shipment_id": r["shipment_id"],
                "item_name": r["item_name"],
                "hsn_code": r["hsn_code"],
                "uqc": r["uqc"],
                "unit_price_usd": r["unit_price_usd"],
                "bcd_rate": r["bcd_rate"],
                "sws_rate": r["sws_rate"],
                "igst_rate": r["igst_rate"],
                "has_bis_tag": r["has_bis_tag"],
                "bis_r_number": r["bis_r_number"],
                "uplift_factor": r["uplift_factor"],
            }
            for r in boe_rows
        ],
        "loading_items": [
            {
                "shipment_id": r["shipment_id"],
                "item_name": r["item_name"],
                "warehouse": r["warehouse"],
                "ctn": r["ctn"],
                "cbm": r["cbm"],
                "gross_wt": r["gross_wt"],
                "net_wt": r["net_wt"],
                "uqc": r["uqc"],
                "cbm_per_ctn": r["cbm_per_ctn"],
                "gw_per_ctn": r["gw_per_ctn"],
                "tare_per_ctn": r["tare_per_ctn"],
                "clearance_rate": r["clearance_rate"],
            }
            for r in load_rows
        ],
        "catalog_items": cat_rows,
        "unstructured_docs": [
            {
                "id": r["id"],
                "source_group": r.get("source_group") or "",
                "file_name": r.get("file_name") or "",
                "container_hint": r.get("container_hint") or "",
                "summary_preview": (r.get("summary_text") or "")[:300],
            }
            for r in unstruct_rows
        ],
        "shipments": [
            {
                "shipment_id": sr["shipment_id"],
                "be_no": sr["be_no"],
                "container_size": sr["container_size"],
                "bl_cbm": sr["bl_cbm"],
                "total_loading_cbm": sr["total_loading_cbm"],
                "total_loading_gw": sr["total_loading_gw"],
                "inv_usd": sr["inv_usd"],
                "tot_ass_val": sr["tot_ass_val"],
                "uplift_ratio": sr["uplift_ratio"],
                "total_duty": sr["total_duty"],
                "fine": sr["fine"],
                "bis_doc_count": sr["bis_doc_count"],
                "tr_doc_count": sr["tr_doc_count"],
            }
            for sr in ship_rows
        ],
    }
    with open(VECTOR_META_PATH, "w", encoding="utf-8") as fp:
        json.dump(meta, fp)

    mongo_res = {"mongo_synced": False}
    if sync_mongo:
        mongo_res = sync_vectors_to_mongodb(
            ship_rows=ship_rows,
            boe_rows=boe_rows,
            load_rows=load_rows,
            boe_vecs=boe_vecs,
            load_vecs=load_vecs,
            ship_vecs=ship_vecs,
            vector_dim=n_comp,
            unstruct_rows=unstruct_rows,
            unstruct_vecs=unstruct_vecs,
        )

    return {
        "status": "ok",
        "vector_dim": n_comp,
        "boe_vectors": len(boe_rows),
        "loading_vectors": len(load_rows),
        "catalog_vectors": len(cat_rows),
        "unstructured_doc_vectors": len(unstruct_rows),
        "shipment_vectors": len(ship_rows),
        "mongo": mongo_res,
    }


def embed_texts(texts: List[str]) -> np.ndarray:
    emb = joblib.load(VECTORIZER_PATH)
    Xw = emb["vec_word"].transform(texts)
    Xc = emb["vec_char"].transform(texts)
    Xsp = hstack([Xw, Xc])
    return normalize(emb["svd"].transform(Xsp)).astype(np.float32)


def query_similar_items(query_text: str, top_k: int = 5) -> Dict[str, Any]:
    """Vector similarity lookup across BOE items, Loading items, and Stock catalog."""
    qvec = embed_texts([query_text])[0]
    npz = np.load(VECTOR_INDEX_PATH)
    with open(VECTOR_META_PATH, "r", encoding="utf-8") as fp:
        meta = json.load(fp)

    def _top(mat: np.ndarray, rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        if mat.shape[0] == 0:
            return []
        sims = mat @ qvec
        idxs = np.argsort(-sims)[:top_k]
        out = []
        for ix in idxs:
            rec = dict(rows[int(ix)])
            rec["similarity"] = round(float(sims[int(ix)]), 4)
            out.append(rec)
        return out

    return {
        "query": query_text,
        "boe_matches": _top(npz["boe_vecs"], meta["boe_items"]),
        "loading_matches": _top(npz["load_vecs"], meta["loading_items"]),
        "catalog_matches": _top(npz["cat_vecs"], meta["catalog_items"]),
        "unstructured_matches": _top(npz["unstruct_vecs"], meta.get("unstructured_docs", [])) if "unstruct_vecs" in npz else [],
    }
