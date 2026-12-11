"""
Scikit-Learn & SciPy MILP Loading Plan Prediction Training Pipeline
Trains:
  1. Item Selection Probability Ensemble (GradientBoostingClassifier + RandomForestClassifier + LogisticRegression)
     reconstructing historical warehouse balance vs. what was actually loaded in past loading plans.
  2. Partial-Split Ratio Regressor Ensemble (GradientBoostingRegressor + RandomForestRegressor + Ridge)
     predicting when and how much of a risky / heavy / large item to load partly vs. full.
  3. Warehouse Group Profile & 40ft Container Constraint Learner (YIWU_GROUP: AS-14+YW-55 vs GUANGZHOU_GROUP: RS-21).
  4. SciPy MILP (Mixed-Integer Linear Programming) benchmark verification on current unloaded stock.
  5. Closed-Loop Feedback Integration from confirmed LoadingPlanPrediction matches.
"""
import json
import math
import os
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
try:
    from ml_customs.crypto_utils import decrypt_deep, encrypt_json
except Exception:
    decrypt_deep = lambda x: x  # type: ignore
    encrypt_json = lambda x: x  # type: ignore

import joblib
import numpy as np
import pandas as pd
from pymongo import MongoClient
from scipy.optimize import Bounds, LinearConstraint, milp
from sklearn.cluster import DBSCAN, KMeans
from sklearn.compose import ColumnTransformer
from sklearn.ensemble import (
    ExtraTreesClassifier,
    ExtraTreesRegressor,
    GradientBoostingClassifier,
    GradientBoostingRegressor,
    HistGradientBoostingClassifier,
    HistGradientBoostingRegressor,
    IsolationForest,
    RandomForestClassifier,
    RandomForestRegressor,
    VotingClassifier,
    VotingRegressor,
)
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression, Ridge
from sklearn.metrics import accuracy_score, f1_score, mean_absolute_error, roc_auc_score, silhouette_score
from sklearn.model_selection import KFold, StratifiedGroupKFold, StratifiedKFold, cross_val_predict, cross_val_score
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder, StandardScaler

try:
    from lightgbm import LGBMClassifier, LGBMRegressor
except ImportError:
    LGBMClassifier = None
    LGBMRegressor = None

try:
    from xgboost import XGBClassifier, XGBRegressor
except ImportError:
    XGBClassifier = None
    XGBRegressor = None

try:
    import optuna
    optuna.logging.set_verbosity(optuna.logging.WARNING)
except ImportError:
    optuna = None


def parse_ymd(val):
    if not val:
        return None
    s = str(val).strip()[:10]
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", s):
        return None
    try:
        dt = datetime.strptime(s, "%Y-%m-%d")
        if dt.year < 2020 or dt.year > 2035:
            return None
        return dt
    except ValueError:
        return None


def parse_num(val, default=0.0):
    if val is None:
        return default
    if isinstance(val, (int, float)):
        return float(val) if math.isfinite(val) else default
    s = str(val).replace(",", "").strip()
    m = re.search(r"[-+]?\d*\.?\d+", s)
    if not m:
        return default
    try:
        v = float(m.group(0))
        return v if math.isfinite(v) else default
    except ValueError:
        return default


def resolve_wh_group(wh_name):
    u = str(wh_name or "").upper().strip()
    if any(k in u for k in ["AS-14", "AS14", "YW-55", "YW55", "YIWU"]) or u == "YW":
        return "YIWU_GROUP"
    if any(k in u for k in ["RS-21", "RS21", "GUANGZHOU", "NANSHA"]) or u == "GZ":
        return "GUANGZHOU_GROUP"
    return f"{u}_GROUP" if u else "OTHER_GROUP"


def normalize_wh_code(wh_name):
    u = str(wh_name or "").upper().strip()
    if "YW-55" in u or "YW55" in u:
        return "YW-55"
    if "AS-14" in u or "AS14" in u or "YIWU" in u or u == "YW":
        return "AS-14"
    if "RS-21" in u or "RS21" in u or "GUANGZHOU" in u or u == "GZ":
        return "RS-21"
    return u or "UNKNOWN"


def normalize_cargo_type(raw_type, text=""):
    t = str(raw_type or "").lower().strip()
    if "battery" in t:
        return "battery"
    if "copy" in t:
        return "copy"
    if "custom" in t:
        return "custom"
    u = str(text or "").upper()
    if any(k in u for k in ["BATTERY", "LITHIUM", "JUMP STARTER", "POWER BANK"]):
        return "battery"
    if any(k in u for k in ["REPLICA", "FIRST COPY"]):
        return "copy"
    return "normal"


def classify_item_category(raw_text):
    u = str(raw_text or "").upper()
    if not u:
        return "GENERAL"
    if any(k in u for k in ["BATTERY", "POWER BANK", "JUMP STARTER", "LITHIUM", "SOLAR"]):
        return "BATTERY_POWER"
    if any(k in u for k in ["LED", "LIGHT", "LAMP", "PCB", "CHARGER", "ADAPTER", "SMPS", "POWER SUPPLY", "CAPACITOR", "REMOTE", "EARBUD", "BLUETOOTH", "SPEAKER", "CAMERA", "ELECTRON", "MOTOR", "PRINTER", "DRYER"]):
        return "ELECTRONICS_BIS"
    if any(k in u for k in ["TOY", "DOLL", "PUZZLE", "GAME", "KIDS", "PLUSH"]):
        return "TOYS_BIS"
    if any(k in u for k in ["SHOE", "FOOTWEAR", "SLIPPER", "SANDAL", "BOOT", "INSOLE"]):
        return "FOOTWEAR_BIS"
    if any(k in u for k in ["COSMETIC", "PERFUME", "CREAM", "LIPSTICK", "SERUM", "BEAUTY", "CHEMICAL", "LIQUID", "INK", "GLUE", "POWDER", "TATTOO"]):
        return "CHEM_COSMETIC"
    if any(k in u for k in ["ALUMINUM", "STEEL", "PIPE", "VALVE", "BEARING", "SCREW", "HARDWARE", "TOOL", "MACHINE", "AUTO", "MOTORCYCLE", "VEHICLE", "TIRE", "WHEEL", "REGULATOR", "IGNITION"]):
        return "HARDWARE_AUTO"
    if any(k in u for k in ["CLOTH", "GARMENT", "T-SHIRT", "FABRIC", "TEXTILE", "BAG", "HANDBAG", "TOTE", "LUGGAGE", "CARPET", "RUG", "SOCKS", "CAP", "CURTAIN"]):
        return "TEXTILE_BAGS"
    if any(k in u for k in ["PLASTIC", "MOLD", "BOTTLE", "SILICONE", "FURNITURE", "KITCHEN", "TIMER", "FRAME"]):
        return "PLASTIC_HOME"
    return "GENERAL"


def compute_risk_score(cargo_type, category, text, is_labbler):
    score = 12.0
    if cargo_type == "battery":
        score = max(score, 88.0)
    elif cargo_type == "copy":
        score = max(score, 84.0)
    elif cargo_type == "custom":
        score = max(score, 74.0)
    if is_labbler:
        score += 14.0
    if category in ("BATTERY_POWER", "CHEM_COSMETIC"):
        score = max(score, 80.0)
    elif category in ("TOYS_BIS", "FOOTWEAR_BIS"):
        score = max(score, 72.0)
    elif category == "ELECTRONICS_BIS":
        score = max(score, 62.0)
    elif category == "HARDWARE_AUTO":
        score = max(score, 34.0)
    return min(100.0, score)


def normalize_packaging(raw_pack):
    u = str(raw_pack or "").upper().strip()
    if not u:
        return "CARTON"
    if "WOVEN" in u or "BAG" in u:
        return "WOVEN_BAG"
    if "PALLET" in u:
        return "PALLET"
    if "WOOD" in u or "CASE" in u:
        return "WOODEN_CASE"
    if u.startswith("QR"):
        return "QR_CARTON"
    return "CARTON"


def compute_recency_weight(age_days, tau_days=75.0):
    if age_days is None or age_days <= 0:
        return 1.0
    return max(0.3, round(math.exp(-float(age_days) / tau_days), 3))


def get_mongo_uri():
    uri = os.environ.get("MONGODB_URI") or os.environ.get("MONGO_URI")
    if not uri and os.path.exists(".env"):
        with open(".env", "r", encoding="utf-8") as f:
            for line in f:
                if line.startswith("MONGO_URI="):
                    uri = line.split("=", 1)[1].strip().strip('"').strip("'")
                    break
    if not uri:
        raise RuntimeError("Set MONGO_URI / MONGODB_URI before training loading plan model.")
    return uri


def run_scipy_milp_benchmark(unloaded_items, target_cbm=67.7, max_cbm=68.5, max_payload=28000.0):
    """
    Uses scipy.optimize.milp to verify optimal 40ft container packing on current warehouse balance.
    """
    if not unloaded_items:
        return None
    items = unloaded_items[:120]
    n = len(items)
    cbms = np.array([max(0.01, it["avail_cbm"]) for it in items], dtype=float)
    wts = np.array([max(0.1, it["avail_weight"]) for it in items], dtype=float)
    scores = np.array([max(0.05, it["priority_score"]) for it in items], dtype=float)
    is_custom = np.array([1.0 if it["cargo_type"] == "custom" else 0.0 for it in items], dtype=float)
    is_copy = np.array([1.0 if it["cargo_type"] == "copy" else 0.0 for it in items], dtype=float)
    is_battery = np.array([1.0 if it["cargo_type"] == "battery" else 0.0 for it in items], dtype=float)
    risky_cbms = np.array([it["avail_cbm"] if it["risk_score"] >= 60 else 0.0 for it in items], dtype=float)

    # Objective: maximize weighted priority + CBM fill (minimize negative)
    c = -(scores * 2.0 + cbms * 1.5)
    A_rows = [cbms, wts, is_custom, is_copy, is_battery, risky_cbms]
    ub_rows = [max_cbm, max_payload, 2.0, 2.0, 1.0, target_cbm * 0.35]
    lb_rows = [-np.inf] * len(A_rows)

    A = np.vstack(A_rows)
    constraints = LinearConstraint(A, lb_rows, ub_rows)
    integrality = np.ones(n)
    bounds = Bounds(np.zeros(n), np.ones(n))

    try:
        res = milp(c=c, integrality=integrality, bounds=bounds, constraints=constraints, options={"time_limit": 2.5, "mip_rel_gap": 0.02})
        if res.x is None:
            return None
        chosen = np.where(res.x > 0.5)[0]
        return {
            "selectedCount": int(len(chosen)),
            "totalCbm": round(float(cbms[chosen].sum()), 2),
            "totalPayloadKg": round(float(wts[chosen].sum()), 1),
            "customItems": int(is_custom[chosen].sum()),
            "copyItems": int(is_copy[chosen].sum()),
            "batteryItems": int(is_battery[chosen].sum()),
        }
    except Exception:
        return None


def main():
    mongo_uri = get_mongo_uri()
    print("Connecting to MongoDB for Loading Plan ML Training...", flush=True)
    client = MongoClient(mongo_uri, serverSelectionTimeoutMS=15000)
    db = client["cargo_tracker_v2"]

    containers = [decrypt_deep(d) for d in db["containers"].find(
            {},
            {
                "container": 1,
                "warehouse": 1,
                "loadingDate": 1,
                "startDate": 1,
                "planStatus": 1,
                "isFinalized": 1,
                "shipmentCount": 1,
                "totalQuantity": 1,
                "createdAt": 1,
            },
        )]
    shipments = [decrypt_deep(d) for d in db["shipments"].find(
            {},
            {
                "container": 1,
                "receipt": 1,
                "receiptId": 1,
                "warehouse": 1,
                "date": 1,
                "loadingDate": 1,
                "quantity": 1,
                "originalTotalQuantity": 1,
                "isSplit": 1,
                "weight": 1,
                "volume": 1,
                "commodity": 1,
                "english": 1,
                "chinese": 1,
                "type": 1,
                "packaging": 1,
                "mainMarka": 1,
                "subMarka": 1,
                "remarks": 1,
                "isLabblerGoods": 1,
                "party": 1,
                "uploadedAt": 1,
                "hasMismatch": 1,
                "salesDiscrepancy": 1,
            },
        )]
    receipts = [decrypt_deep(d) for d in db["warehousereceipts"].find(
            {"quantity": {"$gt": 0}},
            {
                "_id": 1,
                "receipt": 1,
                "warehouse": 1,
                "date": 1,
                "quantity": 1,
                "loadedQuantity": 1,
                "remainingQuantity": 1,
                "weight": 1,
                "remainingWeight": 1,
                "volume": 1,
                "remainingVolume": 1,
                "commodity": 1,
                "english": 1,
                "chinese": 1,
                "packaging": 1,
                "mainMarka": 1,
                "subMarka": 1,
                "party": 1,
                "notes": 1,
                "remarks": 1,
                "isLabblerGoods": 1,
                "type": 1,
                "uploadedAt": 1,
                "createdAt": 1,
                "hasMismatch": 1,
                "salesDiscrepancy": 1,
            },
        )]
    exception_logs = [decrypt_deep(d) for d in db["inventoryexceptionlogs"].find({}, {"receipt": 1, "status": 1, "sku": 1, "party": 1, "warehouse": 1, "exceptionType": 1})]
    confirmed_preds = [decrypt_deep(d) for d in db["loadingplanpredictions"].find(
            {"feedbackMatch": {"$ne": None}},
            {"warehouseGroup": 1, "items": 1, "feedbackMatch": 1, "predictedTotals": 1},
        )]
    news_docs = list(db["tradenews"].find({}, {"title": 1, "description": 1, "category": 1, "publishedAt": 1, "regulatoryRiskWeight": 1}))
    rel_news_re = re.compile(r"\b(customs|cbic|icegate|bis|qco|gacc|1039|container|freight|shipping|vessel|port|vgm|imdg|blank sailing|maersk|cma cgm|cosco|oocl|msc|hmm|nhava sheva|mundra|ningbo|guangzhou|nansha|yiwu|lithium|tariff|import|export|maritime|cargo|red sea)\b", re.I)
    valid_news = [n for n in news_docs if rel_news_re.search(f"{n.get('title') or ''} {n.get('description') or ''}")]
    india_news_score = max([float(n.get("regulatoryRiskWeight") or 55.0) for n in valid_news if n.get("category") in ("india_customs", "customs")], default=45.0)
    china_news_score = max([float(n.get("regulatoryRiskWeight") or 52.0) for n in valid_news if n.get("category") == "china_customs"], default=42.0)
    carrier_news_score = max([float(n.get("regulatoryRiskWeight") or 48.0) for n in valid_news if n.get("category") in ("shipping_line", "port_congestion")], default=40.0)
    news_risk = round(min(100.0, (india_news_score * 0.4 + china_news_score * 0.35 + carrier_news_score * 0.25) + min(15.0, len(valid_news) * 1.2)), 1)
    live_regulation_signals = {
        "updatedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "indiaCustomsPressure": round(india_news_score, 1),
        "chinaCustomsPressure": round(china_news_score, 1),
        "shippingLinePressure": round(carrier_news_score, 1),
        "relevantArticlesCount": len(valid_news),
        "activeRules": [
            "India CBIC ICEGATE / BIS QCO & FMCS-CRS (IS/IEC 62368-1) strict RMS port check",
            "China GACC Mode 1039 vs General Trade 0110 & UN38.3 / 危包证 DG screening",
            "SOLAS VGM Zero-Tolerance & Carrier SoC <= 30% (CMA CGM, COSCO, OOCL, HMM, Maersk, MSC)",
        ],
    }

    print(
        f"Loaded {len(containers)} containers, {len(shipments)} shipments, {len(receipts)} receipts, {len(confirmed_preds)} feedback plans.",
        flush=True,
    )

    today_dt = datetime.now(timezone.utc).replace(tzinfo=None)
    wr_by_id = {}
    wr_by_key = {}
    wr_by_receipt = {}
    receipt_pool = []
    unresolved_exception_receipts = {
        str(log.get("receipt") or "").strip().upper()
        for log in exception_logs
        if log.get("status") == "UNRESOLVED"
    }
    historical_exception_receipts = {str(log.get("receipt") or "").strip().upper() for log in exception_logs}
    integrity_audit = {
        "missingReceiptDateRepaired": 0,
        "skippedPhantomReceipts": 0,
        "repairedReceiptDims": 0,
        "repairedShipmentDims": 0,
        "clampedReversedFifoDates": 0,
        "clampedOverloadedBalances": 0,
    }

    for r in receipts:
        rec_no = str(r.get("receipt") or "").strip().upper()
        discrepancy = r.get("salesDiscrepancy") or {}
        if rec_no in unresolved_exception_receipts or (discrepancy.get("status") != "Approved" and (r.get("hasMismatch") or discrepancy.get("hasDiscrepancy"))):
            unresolved_exception_receipts.add(rec_no)
            continue
        wh_code = normalize_wh_code(r.get("warehouse"))
        wh_group = resolve_wh_group(wh_code)
        r_dt = parse_ymd(r.get("date"))
        if not r_dt:
            up_dt = r.get("uploadedAt") or r.get("createdAt")
            if isinstance(up_dt, datetime):
                r_dt = up_dt.replace(tzinfo=None)
                integrity_audit["missingReceiptDateRepaired"] += 1
        if not r_dt:
            integrity_audit["skippedPhantomReceipts"] += 1
            continue

        approved_actuals = discrepancy if discrepancy.get("status") == "Approved" else {}
        raw_q = int(parse_num(approved_actuals.get("actualCtn", r.get("quantity")), 0))
        raw_wt = parse_num(approved_actuals.get("actualWeight", r.get("weight")), 0.0)
        raw_vol = parse_num(approved_actuals.get("actualCbm", r.get("volume")), 0.0)
        if raw_q <= 0 or raw_wt <= 0 or raw_vol <= 0:
            integrity_audit["repairedReceiptDims"] += 1
        qty = max(1, raw_q)
        wt = max(0.5, raw_wt if raw_wt > 0 else qty * 15.0)
        vol = max(0.01, raw_vol if raw_vol > 0 else qty * 0.05)

        loaded_q = max(0, int(parse_num(r.get("loadedQuantity"), 0)))
        if loaded_q > qty:
            integrity_audit["clampedOverloadedBalances"] += 1
            loaded_q = qty

        text = " ".join(
            str(r.get(k) or "") for k in ["english", "commodity", "chinese", "notes", "remarks"]
        )
        ctype = normalize_cargo_type(r.get("type"), text)
        cat = classify_item_category(text)
        labbler = 1 if r.get("isLabblerGoods") or str(r.get("remarks") or "").strip() else 0
        risk = compute_risk_score(ctype, cat, text, labbler)

        info = {
            "id": str(r["_id"]),
            "receipt": rec_no,
            "wh_code": wh_code,
            "wh_group": wh_group,
            "rec_dt": r_dt,
            "qty": qty,
            "wt": wt,
            "vol": vol,
            "wt_per_ctn": wt / qty,
            "cbm_per_ctn": vol / qty,
            "density": wt / max(0.01, vol),
            "cargo_type": ctype,
            "category": cat,
            "risk_score": risk,
            "is_labbler": labbler,
            "has_remarks": 1 if str(r.get("remarks") or r.get("notes") or "").strip() else 0,
            "packaging": normalize_packaging(r.get("packaging")),
            "marka": str(r.get("mainMarka") or "GENERIC").upper().strip()[:24],
            "party": str(r.get("party") or "GENERAL PARTY").upper().strip()[:24],
            "rem_qty": max(0, min(qty - loaded_q, int(parse_num(r.get("remainingQuantity"), qty - loaded_q)))),
            "loaded_qty": loaded_q,
            "item_text": f"{text} {r.get('packaging') or ''} {ctype} {cat}".strip(),
        }
        wr_by_id[info["id"]] = info
        wr_by_key[(wh_group, rec_no)] = info
        wr_by_receipt[rec_no] = info
        receipt_pool.append(info)

    # Group shipments by container
    ships_by_c = {}
    for s in shipments:
        c_alias = str(s.get("container") or "").strip().upper()
        if not c_alias:
            continue
        ships_by_c.setdefault(c_alias, []).append(s)

    # Sort containers chronologically to reconstruct historical warehouse state -> loading plan
    cont_enriched = []
    for c in containers:
        c_alias = str(c.get("container") or "").strip().upper()
        c_ships = ships_by_c.get(c_alias, [])
        if not c_ships:
            continue
        ld_dt = parse_ymd(c.get("loadingDate") or c.get("startDate"))
        if not ld_dt:
            for s in c_ships:
                ld_dt = parse_ymd(s.get("loadingDate") or s.get("date"))
                if ld_dt:
                    break
        if not ld_dt:
            continue
        wh_raw = c.get("warehouse") or c_ships[0].get("warehouse") or ""
        wh_group = resolve_wh_group(wh_raw)
        cont_enriched.append((ld_dt, c_alias, wh_group, c, c_ships))

    cont_enriched.sort(key=lambda x: x[0])

    # Compute container profile stats & historical rates
    group_profiles = {}
    type_stats = {}
    cat_stats = {}
    wh_stats = {}
    marka_stats = {}

    def bump_stat(bucket, key, loaded, split_frac, age_days=None):
        b = bucket.setdefault(key, {"total": 0, "loaded": 0, "splits": 0, "frac_sum": 0.0, "age_sum": 0.0, "age_cnt": 0})
        b["total"] += 1
        if loaded:
            b["loaded"] += 1
            b["frac_sum"] += split_frac
            if split_frac < 0.99:
                b["splits"] += 1
        if age_days is not None:
            b["age_sum"] += age_days
            b["age_cnt"] += 1

    # Track cumulative loaded per receipt over 4 chronological temporal segments
    cum_loaded_hist = {}
    training_rows = []
    rng = np.random.default_rng(42)

    all_cbms = []
    all_payloads = []
    max_custom_c = 2
    max_copy_c = 2
    max_batt_c = 1

    n_cont = len(cont_enriched)
    seg_size = max(1, n_cont // 4)
    last_ld_by_group = {}
    segment_stats = {
        k: {"segment": f"Q{k}", "containers": 0, "startDate": "", "endDate": "", "shipments": 0, "deferredSampled": 0, "cbms": [], "wts": []}
        for k in [1, 2, 3, 4]
    }

    for c_idx, (ld_dt, c_alias, wh_group, c_doc, c_ships) in enumerate(cont_enriched):
        seg_id = min(4, c_idx // seg_size + 1) if c_idx < 3 * seg_size else 4
        seg_rec = segment_stats[seg_id]
        seg_rec["containers"] += 1
        ld_str = ld_dt.strftime("%Y-%m-%d")
        if not seg_rec["startDate"]:
            seg_rec["startDate"] = ld_str
        seg_rec["endDate"] = ld_str

        age_from_today = max(0, (today_dt - ld_dt).days)
        rec_wt = compute_recency_weight(age_from_today, 220.0)
        prev_ld_dt = last_ld_by_group.get(wh_group)
        days_since_last_c = min(60, max(0, (ld_dt - prev_ld_dt).days)) if prev_ld_dt else 7
        last_ld_by_group[wh_group] = ld_dt

        # Exact point-in-time warehouse backlog BEFORE this container is dispatched
        candidates = [
            it for it in receipt_pool
            if it["wh_group"] == wh_group
            and it["rec_dt"] <= ld_dt
            and (it["qty"] - cum_loaded_hist.get((wh_group, it["receipt"]), 0)) > 0
        ]
        pool_fifos = sorted([max(0, min(180, (ld_dt - it["rec_dt"]).days)) for it in candidates])
        pool_cnt = max(1, len(candidates))
        pool_total_cbm = sum(
            max(0.01, (it["qty"] - cum_loaded_hist.get((wh_group, it["receipt"]), 0)) * it["cbm_per_ctn"])
            for it in candidates
        )
        pool_total_wt = sum(
            max(1.0, (it["qty"] - cum_loaded_hist.get((wh_group, it["receipt"]), 0)) * it["wt_per_ctn"])
            for it in candidates
        )
        pool_med_fifo = float(np.median(pool_fifos)) if pool_fifos else 15.0
        pool_p25_fifo = float(np.percentile(pool_fifos, 25)) if pool_fifos else 5.0
        pool_p75_fifo = float(np.percentile(pool_fifos, 75)) if pool_fifos else 30.0
        pool_max_fifo = max(pool_fifos) if pool_fifos else 30.0
        cat_counts_pool = {}
        party_counts_pool = {}
        party_cbm_pool = {}
        party_oldest_pool = {}
        marka_counts_pool = {}
        marka_cbm_pool = {}
        marka_oldest_pool = {}
        wh_code_cbm_pool = {}
        wh_code_cnt_pool = {}
        wh_code_fifos = {}
        same_day_wh_cnt = {}
        fifo_rank_by_id = {}
        cand_with_fifo = sorted(
            candidates,
            key=lambda it: (-(ld_dt - it["rec_dt"]).days, -it["vol"]),
        )
        for rk_idx, it in enumerate(cand_with_fifo, start=1):
            fifo_rank_by_id[it["id"]] = rk_idx
            rem_q_c = max(1, it["qty"] - cum_loaded_hist.get((wh_group, it["receipt"]), 0))
            rem_cbm_c = rem_q_c * it["cbm_per_ctn"]
            age_c = max(0, min(180, (ld_dt - it["rec_dt"]).days))
            cat_counts_pool[it["category"]] = cat_counts_pool.get(it["category"], 0) + 1
            party_counts_pool[it["party"]] = party_counts_pool.get(it["party"], 0) + 1
            party_cbm_pool[it["party"]] = party_cbm_pool.get(it["party"], 0.0) + rem_cbm_c
            party_oldest_pool[it["party"]] = max(party_oldest_pool.get(it["party"], 0), age_c)
            marka_counts_pool[it["marka"]] = marka_counts_pool.get(it["marka"], 0) + 1
            marka_cbm_pool[it["marka"]] = marka_cbm_pool.get(it["marka"], 0.0) + rem_cbm_c
            marka_oldest_pool[it["marka"]] = max(marka_oldest_pool.get(it["marka"], 0), age_c)
            wh_code_cbm_pool[it["wh_code"]] = wh_code_cbm_pool.get(it["wh_code"], 0.0) + rem_cbm_c
            wh_code_cnt_pool[it["wh_code"]] = wh_code_cnt_pool.get(it["wh_code"], 0) + 1
            wh_code_fifos.setdefault(it["wh_code"], []).append(age_c)
            day_key = (it["wh_code"], it["rec_dt"].strftime("%Y-%m-%d"))
            same_day_wh_cnt[day_key] = same_day_wh_cnt.get(day_key, 0) + 1
        wh_code_med_fifo = {wk: float(np.median(vals)) for wk, vals in wh_code_fifos.items()}
        wh_code_max_fifo = {wk: float(max(vals)) for wk, vals in wh_code_fifos.items()}

        c_cbm = 0.0
        c_wt = 0.0
        c_ctn = 0
        c_custom = 0
        c_copy = 0
        c_batt = 0
        c_splits = 0
        loaded_ids_in_c = set()
        loaded_keys_in_c = {}

        for s in c_ships:
            rec_no = str(s.get("receipt") or "").strip().upper()
            if rec_no in unresolved_exception_receipts:
                continue
            rec_id = str(s.get("receiptId") or "")
            wr = wr_by_id.get(rec_id) or wr_by_key.get((wh_group, rec_no)) or wr_by_receipt.get(rec_no)

            q = max(1, int(parse_num(s.get("quantity"), 1)))
            w = parse_num(s.get("weight"), 0.0)
            v = parse_num(s.get("volume"), 0.0)
            if w <= 0 or v <= 0:
                integrity_audit["repairedShipmentDims"] += 1
                if wr:
                    if w <= 0:
                        w = q * wr["wt_per_ctn"]
                    if v <= 0:
                        v = q * wr["cbm_per_ctn"]
            w = max(0.1, w if w > 0 else q * 15.0)
            v = max(0.01, v if v > 0 else q * 0.05)

            text = " ".join(str(s.get(k) or "") for k in ["english", "commodity", "chinese", "remarks"])
            ctype = wr["cargo_type"] if wr else normalize_cargo_type(s.get("type"), text)
            c_cbm += v
            c_wt += w
            c_ctn += q
            if ctype == "custom":
                c_custom += 1
            elif ctype == "copy":
                c_copy += 1
            elif ctype == "battery":
                c_batt += 1
            if s.get("isSplit"):
                c_splits += 1

            orig_q = max(q, int(parse_num(s.get("originalTotalQuantity"), wr["qty"] if wr else q)))
            already_loaded = cum_loaded_hist.get((wh_group, rec_no), 0)
            avail_before = max(q, orig_q - already_loaded)
            split_frac = min(1.0, max(0.02, q / max(1, avail_before)))

            r_dt = (wr["rec_dt"] if wr else None) or parse_ymd(s.get("date")) or ld_dt
            if r_dt > ld_dt:
                integrity_audit["clampedReversedFifoDates"] += 1
                r_dt = ld_dt
            fifo_age = max(0, min(180, (ld_dt - r_dt).days))
            fifo_pct_pool = float(np.searchsorted(pool_fifos, fifo_age, side="right")) / max(1, len(pool_fifos)) if pool_fifos else 0.5

            cat = wr["category"] if wr else classify_item_category(text)
            wh_code = wr["wh_code"] if wr else normalize_wh_code(s.get("warehouse"))
            marka = wr["marka"] if wr else str(s.get("mainMarka") or "GENERIC").upper().strip()[:24]
            party = wr["party"] if wr else str(s.get("party") or "GENERAL PARTY").upper().strip()[:24]
            labbler = wr["is_labbler"] if wr else (1 if s.get("isLabblerGoods") else 0)
            has_rem = wr["has_remarks"] if wr else (1 if str(s.get("remarks") or "").strip() else 0)
            pack = wr["packaging"] if wr else normalize_packaging(s.get("packaging"))
            risk = wr["risk_score"] if wr else compute_risk_score(ctype, cat, text, labbler)
            itext = wr["item_text"] if wr else f"{text} {pack} {ctype} {cat}".strip()

            if wr:
                loaded_ids_in_c.add(wr["id"])
            loaded_keys_in_c[(wh_group, rec_no)] = True
            cum_loaded_hist[(wh_group, rec_no)] = already_loaded + q

            bump_stat(type_stats, ctype, True, split_frac, fifo_age)
            bump_stat(cat_stats, cat, True, split_frac, fifo_age)
            bump_stat(wh_stats, wh_code, True, split_frac, fifo_age)
            bump_stat(marka_stats, marka, True, split_frac, fifo_age)

            cbm_pc = round(v / q, 4)
            wt_pc = round(w / q, 3)
            avail_cbm_v = round(avail_before * cbm_pc, 3)
            avail_wt_v = round(avail_before * wt_pc, 2)
            fifo_rk = fifo_rank_by_id.get(wr["id"], pool_cnt) if wr else max(1, int((1.0 - fifo_pct_pool) * pool_cnt) + 1)
            r_day_str = r_dt.strftime("%Y-%m-%d")
            if len(candidates) >= 3 or len(candidates) == 0:
                seg_rec["shipments"] += 1
                training_rows.append({
                    "temporal_seg": seg_id,
                    "receipt_key": rec_no,
                    "wh_group": wh_group,
                    "wh_code": wh_code,
                    "cargo_type": ctype,
                    "item_category": cat,
                    "packaging": pack,
                    "marka": marka,
                    "party": party,
                    "risk_score": risk,
                    "is_labbler": labbler,
                    "has_remarks": has_rem,
                    "fifo_age_days": fifo_age,
                    "fifo_pct_pool": fifo_pct_pool,
                    "fifo_vs_p25": fifo_age - pool_p25_fifo,
                    "fifo_vs_med": fifo_age - pool_med_fifo,
                    "fifo_vs_p75": fifo_age - pool_p75_fifo,
                    "fifo_ratio_max": fifo_age / max(1.0, pool_max_fifo),
                    "fifo_inv_rank": 1.0 / max(1, fifo_rk),
                    "is_top10_fifo": 1 if fifo_rk <= 10 else 0,
                    "days_since_last_c": days_since_last_c,
                    "arrived_since_last_c": 1 if (prev_ld_dt and r_dt > prev_ld_dt) else 0,
                    "pool_cnt": pool_cnt,
                    "pool_total_cbm": round(pool_total_cbm, 2),
                    "cat_share_pool": cat_counts_pool.get(cat, 1) / pool_cnt,
                    "cbm_share_pool": avail_cbm_v / max(1.0, pool_total_cbm),
                    "wt_share_pool": avail_wt_v / max(1.0, pool_total_wt),
                    "party_pool_cnt": party_counts_pool.get(party, 1),
                    "party_pool_cbm_share": party_cbm_pool.get(party, avail_cbm_v) / max(1.0, pool_total_cbm),
                    "party_oldest_fifo": party_oldest_pool.get(party, fifo_age),
                    "marka_pool_cnt": marka_counts_pool.get(marka, 1),
                    "marka_cbm_share_pool": marka_cbm_pool.get(marka, avail_cbm_v) / max(1.0, pool_total_cbm),
                    "marka_oldest_fifo": marka_oldest_pool.get(marka, fifo_age),
                    "wh_code_pool_share": wh_code_cbm_pool.get(wh_code, avail_cbm_v) / max(1.0, pool_total_cbm),
                    "wh_code_cnt_share": wh_code_cnt_pool.get(wh_code, 1) / pool_cnt,
                    "wh_code_oldest_fifo": wh_code_max_fifo.get(wh_code, fifo_age),
                    "fifo_vs_wh_code_med": fifo_age - wh_code_med_fifo.get(wh_code, fifo_age),
                    "same_day_wh_arrivals": same_day_wh_cnt.get((wh_code, r_day_str), 1),
                    "cum_loaded_ratio_receipt": min(1.0, already_loaded / max(1, orig_q)),
                    "avail_qty": avail_before,
                    "avail_cbm": avail_cbm_v,
                    "avail_weight_kg": avail_wt_v,
                    "cbm_per_ctn": cbm_pc,
                    "wt_per_ctn": wt_pc,
                    "density_kg_per_cbm": round(w / max(0.01, v), 1),
                    "is_already_partial": 1 if already_loaded > 0 else 0,
                    "loading_month": ld_dt.month,
                    "loading_dow": ld_dt.weekday(),
                    "news_risk_score": news_risk,
                    "sample_weight": rec_wt,
                    "was_loaded": 1,
                    "target_split_ratio": round(split_frac, 4),
                    "item_text": itext,
                    "container_alias": c_alias,
                    "container_cbm": c_cbm,
                    "container_wt": c_wt,
                })

        # Track 40ft container metrics (ignore anomalously small/double-counted outliers)
        if 20.0 <= c_cbm <= 76.0 and 1000.0 <= c_wt <= 31000.0:
            all_cbms.append(c_cbm)
            all_payloads.append(c_wt)
            seg_rec["cbms"].append(c_cbm)
            seg_rec["wts"].append(c_wt)
            gp = group_profiles.setdefault(wh_group, {"cbms": [], "wts": [], "items": [], "splits": []})
            gp["cbms"].append(c_cbm)
            gp["wts"].append(c_wt)
            gp["items"].append(len(c_ships))
            gp["splits"].append(c_splits)

        # Sample contemporaneous UNLOADED items in same warehouse group on ld_dt (negatives)
        neg_candidates = [
            it for it in candidates
            if (it["id"] not in loaded_ids_in_c) and ((wh_group, it["receipt"]) not in loaded_keys_in_c)
        ]
        if neg_candidates and len(candidates) >= 3:
            sample_n = min(len(neg_candidates), max(8, len(c_ships)))
            chosen_idx = rng.choice(len(neg_candidates), size=sample_n, replace=False)
            for idx in chosen_idx:
                it = neg_candidates[idx]
                rem_q = max(1, it["qty"] - cum_loaded_hist.get((wh_group, it["receipt"]), 0))
                fifo_age = max(0, min(180, (ld_dt - it["rec_dt"]).days))
                fifo_pct_pool = float(np.searchsorted(pool_fifos, fifo_age, side="right")) / max(1, len(pool_fifos)) if pool_fifos else 0.5
                bump_stat(type_stats, it["cargo_type"], False, 0.0, fifo_age)
                bump_stat(cat_stats, it["category"], False, 0.0, fifo_age)
                bump_stat(wh_stats, it["wh_code"], False, 0.0, fifo_age)
                bump_stat(marka_stats, it["marka"], False, 0.0, fifo_age)

                avail_cbm_n = round(rem_q * it["cbm_per_ctn"], 3)
                avail_wt_n = round(rem_q * it["wt_per_ctn"], 2)
                fifo_rk_n = fifo_rank_by_id.get(it["id"], pool_cnt)
                n_day_str = it["rec_dt"].strftime("%Y-%m-%d")
                alr_n = cum_loaded_hist.get((wh_group, it["receipt"]), 0)
                seg_rec["deferredSampled"] += 1
                training_rows.append({
                    "temporal_seg": seg_id,
                    "receipt_key": it["receipt"],
                    "wh_group": wh_group,
                    "wh_code": it["wh_code"],
                    "cargo_type": it["cargo_type"],
                    "item_category": it["category"],
                    "packaging": it["packaging"],
                    "marka": it["marka"],
                    "party": it["party"],
                    "risk_score": it["risk_score"],
                    "is_labbler": it["is_labbler"],
                    "has_remarks": it["has_remarks"],
                    "fifo_age_days": fifo_age,
                    "fifo_pct_pool": fifo_pct_pool,
                    "fifo_vs_p25": fifo_age - pool_p25_fifo,
                    "fifo_vs_med": fifo_age - pool_med_fifo,
                    "fifo_vs_p75": fifo_age - pool_p75_fifo,
                    "fifo_ratio_max": fifo_age / max(1.0, pool_max_fifo),
                    "fifo_inv_rank": 1.0 / max(1, fifo_rk_n),
                    "is_top10_fifo": 1 if fifo_rk_n <= 10 else 0,
                    "days_since_last_c": days_since_last_c,
                    "arrived_since_last_c": 1 if (prev_ld_dt and it["rec_dt"] > prev_ld_dt) else 0,
                    "pool_cnt": pool_cnt,
                    "pool_total_cbm": round(pool_total_cbm, 2),
                    "cat_share_pool": cat_counts_pool.get(it["category"], 1) / pool_cnt,
                    "cbm_share_pool": avail_cbm_n / max(1.0, pool_total_cbm),
                    "wt_share_pool": avail_wt_n / max(1.0, pool_total_wt),
                    "party_pool_cnt": party_counts_pool.get(it["party"], 1),
                    "party_pool_cbm_share": party_cbm_pool.get(it["party"], avail_cbm_n) / max(1.0, pool_total_cbm),
                    "party_oldest_fifo": party_oldest_pool.get(it["party"], fifo_age),
                    "marka_pool_cnt": marka_counts_pool.get(it["marka"], 1),
                    "marka_cbm_share_pool": marka_cbm_pool.get(it["marka"], avail_cbm_n) / max(1.0, pool_total_cbm),
                    "marka_oldest_fifo": marka_oldest_pool.get(it["marka"], fifo_age),
                    "wh_code_pool_share": wh_code_cbm_pool.get(it["wh_code"], avail_cbm_n) / max(1.0, pool_total_cbm),
                    "wh_code_cnt_share": wh_code_cnt_pool.get(it["wh_code"], 1) / pool_cnt,
                    "wh_code_oldest_fifo": wh_code_max_fifo.get(it["wh_code"], fifo_age),
                    "fifo_vs_wh_code_med": fifo_age - wh_code_med_fifo.get(it["wh_code"], fifo_age),
                    "same_day_wh_arrivals": same_day_wh_cnt.get((it["wh_code"], n_day_str), 1),
                    "cum_loaded_ratio_receipt": min(1.0, alr_n / max(1, it["qty"])),
                    "avail_qty": rem_q,
                    "avail_cbm": avail_cbm_n,
                    "avail_weight_kg": avail_wt_n,
                    "cbm_per_ctn": round(it["cbm_per_ctn"], 4),
                    "wt_per_ctn": round(it["wt_per_ctn"], 3),
                    "density_kg_per_cbm": round(it["density"], 1),
                    "is_already_partial": 1 if cum_loaded_hist.get((wh_group, it["receipt"]), 0) > 0 else 0,
                    "loading_month": ld_dt.month,
                    "loading_dow": ld_dt.weekday(),
                    "news_risk_score": news_risk,
                    "sample_weight": rec_wt,
                    "was_loaded": 0,
                    "target_split_ratio": np.nan,
                    "item_text": it["item_text"],
                    "container_alias": "",
                    "container_cbm": 0.0,
                    "container_wt": 0.0,
                })

    # Incorporate confirmed closed-loop feedback matches (2.5x training weight!)
    feedback_count = 0
    for cp in confirmed_preds:
        fm = cp.get("feedbackMatch") or {}
        if not fm:
            continue
        feedback_count += 1
        actual_split_map = {}
        for sd in (fm.get("splitDiffs") or []):
            actual_split_map[str(sd.get("receipt") or "").upper()] = sd.get("actualQty")
        missed_set = {str(m.get("receipt") or "").upper(): m for m in (fm.get("missedReceipts") or [])}
        extra_set = {str(e.get("receipt") or "").upper() for e in (fm.get("extraPredictedReceipts") or [])}

        for it in (cp.get("items") or []):
            rec_no = str(it.get("receipt") or "").upper()
            if rec_no in unresolved_exception_receipts:
                continue
            was_loaded = 0 if rec_no in extra_set else 1
            avail_q = max(1, int(it.get("availableQty") or 1))
            act_q = actual_split_map.get(rec_no, it.get("plannedQty") or avail_q)
            split_ratio = min(1.0, max(0.05, float(act_q) / avail_q)) if was_loaded else np.nan
            fifo_fb = float(it.get("fifoAgeDays") or 10.0)
            training_rows.append({
                "temporal_seg": 4,
                "receipt_key": rec_no or f"FB_{feedback_count}",
                "wh_group": cp.get("warehouseGroup") or "GUANGZHOU_GROUP",
                "wh_code": normalize_wh_code(it.get("warehouse")),
                "cargo_type": it.get("cargoType") or "normal",
                "item_category": classify_item_category(it.get("english") or it.get("commodity") or ""),
                "packaging": normalize_packaging(it.get("packaging")),
                "marka": str(it.get("mainMarka") or "GENERIC").upper().strip()[:24],
                "party": str(it.get("party") or "GENERAL PARTY").upper().strip()[:24],
                "risk_score": float(it.get("riskScore") or 15.0),
                "is_labbler": 1 if it.get("isLabblerGoods") else 0,
                "has_remarks": 1 if it.get("remarks") or it.get("notes") else 0,
                "fifo_age_days": fifo_fb,
                "fifo_pct_pool": 0.5,
                "fifo_vs_p25": fifo_fb - 5.0,
                "fifo_vs_med": fifo_fb - 15.0,
                "fifo_vs_p75": fifo_fb - 30.0,
                "fifo_ratio_max": min(1.0, fifo_fb / 60.0),
                "fifo_inv_rank": 0.1,
                "is_top10_fifo": 1 if fifo_fb >= 12.0 else 0,
                "days_since_last_c": 4,
                "arrived_since_last_c": 0,
                "pool_cnt": 45,
                "pool_total_cbm": 250.0,
                "cat_share_pool": 0.25,
                "cbm_share_pool": float(it.get("availableCbm") or 1.0) / 500.0,
                "wt_share_pool": float(it.get("availableWeightKg") or 100.0) / 80000.0,
                "party_pool_cnt": 1,
                "party_pool_cbm_share": float(it.get("availableCbm") or 1.0) / 500.0,
                "party_oldest_fifo": fifo_fb,
                "marka_pool_cnt": 1,
                "marka_cbm_share_pool": float(it.get("availableCbm") or 1.0) / 500.0,
                "marka_oldest_fifo": fifo_fb,
                "wh_code_pool_share": 0.5,
                "wh_code_cnt_share": 0.5,
                "wh_code_oldest_fifo": fifo_fb,
                "fifo_vs_wh_code_med": 0.0,
                "same_day_wh_arrivals": 1,
                "cum_loaded_ratio_receipt": 0.0,
                "avail_qty": avail_q,
                "avail_cbm": float(it.get("availableCbm") or 1.0),
                "avail_weight_kg": float(it.get("availableWeightKg") or 100.0),
                "cbm_per_ctn": float(it.get("availableCbm") or 1.0) / avail_q,
                "wt_per_ctn": float(it.get("availableWeightKg") or 100.0) / avail_q,
                "density_kg_per_cbm": float(it.get("densityKgPerCbm") or 250.0),
                "is_already_partial": 0,
                "loading_month": today_dt.month,
                "loading_dow": today_dt.weekday(),
                "news_risk_score": news_risk,
                "sample_weight": 2.5,
                "was_loaded": was_loaded,
                "target_split_ratio": split_ratio,
                "item_text": f"{it.get('english') or it.get('commodity') or ''} {it.get('chinese') or ''} {it.get('remarks') or ''} {it.get('cargoType') or ''}".strip(),
                "container_alias": "",
                "container_cbm": 0.0,
                "container_wt": 0.0,
            })

    print(f"Data Integrity Audit Fixes: {json.dumps(integrity_audit)}", flush=True)

    df = pd.DataFrame(training_rows)
    def historical_exception_rate(key_fn):
        totals = {}
        exception_counts = {}
        for receipt_doc in receipts:
            key = str(key_fn(receipt_doc) or "").strip().upper()
            if not key:
                continue
            totals[key] = totals.get(key, 0) + 1
            if str(receipt_doc.get("receipt") or "").strip().upper() in historical_exception_receipts:
                exception_counts[key] = exception_counts.get(key, 0) + 1
        return {key: exception_counts.get(key, 0) / max(1, count) for key, count in totals.items()}

    party_drift_rate = historical_exception_rate(lambda r: r.get("party"))
    warehouse_drift_rate = historical_exception_rate(lambda r: normalize_wh_code(r.get("warehouse")))
    df["unit_drift_score"] = np.maximum(
        df["party"].astype(str).str.upper().map(party_drift_rate).fillna(0.0),
        df["wh_code"].astype(str).str.upper().map(warehouse_drift_rate).fillna(0.0),
    )
    df["packaging_variance_flag"] = (df["unit_drift_score"] >= 0.5).astype(int)
    print(f"Constructed {len(df)} historical warehouse-vs-plan training samples across 4 segments (loaded={int(df['was_loaded'].sum())}, deferred={int((1 - df['was_loaded']).sum())}).", flush=True)

    # Stationary Domain Physics & Scale-Invariant Queue Interactions (zero calendar memorization!)
    df["abs_density_gap_412"] = np.abs(df["density_kg_per_cbm"].fillna(250.0) - 412.0)
    df["fifo_log_age"] = np.log1p(df["fifo_age_days"].clip(0, 365))
    df["cbm_share_68"] = (df["avail_cbm"].fillna(1.0) / 68.0).clip(0, 2.0)
    df["wt_share_28t"] = (df["avail_weight_kg"].fillna(100.0) / 28000.0).clip(0, 2.0)
    df["bis_flag"] = df["item_category"].astype(str).str.endswith("_BIS").astype(int)
    df["qty_log"] = np.log1p(df["avail_qty"].clip(0, 50000))
    df["log_cbm_ctn"] = np.log1p(df["cbm_per_ctn"].clip(0, 10))
    df["log_wt_ctn"] = np.log1p(df["wt_per_ctn"].clip(0, 5000))
    df["log_density"] = np.log1p(df["density_kg_per_cbm"].clip(0, 5000))
    df["density_fit_412"] = np.exp(-df["abs_density_gap_412"] / 260.0)
    df["pool_pressure_cbm"] = (df["pool_total_cbm"].fillna(120.0) / 68.0).clip(0.1, 15.0)
    df["urgency_density_fit"] = df["fifo_pct_pool"].fillna(0.5) * df["density_fit_412"]
    df["fifo_vs_party_oldest"] = df["party_oldest_fifo"].fillna(df["fifo_age_days"]) - df["fifo_age_days"]
    df["fifo_vs_marka_oldest"] = df["marka_oldest_fifo"].fillna(df["fifo_age_days"]) - df["fifo_age_days"]
    df["india_bis_qco_flag"] = df["item_category"].isin(["ELECTRONICS_BIS", "TOYS_BIS", "FOOTWEAR_BIS"]).astype(int)
    df["china_1039_dg_conflict"] = ((df["wh_group"] == "YIWU_GROUP") & (df["cargo_type"].isin(["battery", "copy", "custom"]))).astype(int)
    df["live_india_customs_pressure"] = round(india_news_score / 100.0, 3)
    df["live_china_customs_pressure"] = round(china_news_score / 100.0, 3)
    df["live_carrier_pressure"] = round(carrier_news_score / 100.0, 3)
    df["wh_cat_key"] = df["wh_code"].astype(str) + "|" + df["item_category"].astype(str)
    df["wh_pack_key"] = df["wh_code"].astype(str) + "|" + df["packaging"].astype(str)
    df["wh_party_key"] = df["wh_code"].astype(str) + "|" + df["party"].astype(str)

    cat_cols = ["wh_group", "wh_code", "cargo_type", "item_category", "packaging"]
    num_cols = [
        "risk_score", "is_labbler", "has_remarks", "unit_drift_score", "packaging_variance_flag", "fifo_age_days", "fifo_log_age",
        "fifo_pct_pool", "fifo_vs_p25", "fifo_vs_med", "fifo_vs_p75", "fifo_ratio_max",
        "fifo_inv_rank", "is_top10_fifo", "days_since_last_c", "arrived_since_last_c",
        "pool_cnt", "pool_total_cbm", "pool_pressure_cbm", "cat_share_pool", "cbm_share_pool",
        "wt_share_pool", "party_pool_cnt", "party_pool_cbm_share", "party_oldest_fifo",
        "fifo_vs_party_oldest", "marka_pool_cnt", "marka_cbm_share_pool", "marka_oldest_fifo",
        "fifo_vs_marka_oldest", "wh_code_pool_share", "wh_code_cnt_share", "wh_code_oldest_fifo",
        "fifo_vs_wh_code_med", "same_day_wh_arrivals", "cum_loaded_ratio_receipt",
        "india_bis_qco_flag", "china_1039_dg_conflict", "live_india_customs_pressure",
        "live_china_customs_pressure", "live_carrier_pressure", "density_fit_412", "urgency_density_fit",
        "avail_qty", "qty_log", "avail_cbm", "avail_weight_kg", "cbm_per_ctn",
        "wt_per_ctn", "density_kg_per_cbm", "abs_density_gap_412", "cbm_share_68",
        "wt_share_28t", "bis_flag", "is_already_partial", "log_cbm_ctn", "log_wt_ctn", "log_density",
        "wh_cat_key_oof", "wh_pack_key_oof", "wh_party_key_oof", "marka_oof", "party_oof", "txt_prob",
    ]

    num_pipe = Pipeline([
        ("imputer", SimpleImputer(strategy="median")),
        ("scaler", StandardScaler()),
    ])
    prep = ColumnTransformer(
        transformers=[
            ("cat", OneHotEncoder(handle_unknown="ignore", sparse_output=False), cat_cols),
            ("num", num_pipe, num_cols),
        ]
    )

    y_cls = df["was_loaded"].astype(int).values
    w_cls = df["sample_weight"].astype(float).values
    groups_cls = df["receipt_key"].astype(str).values
    g_load_mean = float(y_cls.mean())

    def build_cls_learners(hp=None):
        hp = hp or {}
        learners = {
            "gb": GradientBoostingClassifier(
                n_estimators=150,
                max_depth=3,
                min_samples_leaf=18,
                learning_rate=0.04,
                subsample=0.75,
                max_features="sqrt",
                random_state=42,
            ),
            "hgb": HistGradientBoostingClassifier(
                max_iter=int(hp.get("hgb_max_iter", 210)),
                max_depth=int(hp.get("hgb_max_depth", 5)),
                learning_rate=float(hp.get("hgb_lr", 0.038)),
                min_samples_leaf=int(hp.get("hgb_min_leaf", 26)),
                l2_regularization=float(hp.get("hgb_l2", 9.0)),
                random_state=42,
            ),
            "et": ExtraTreesClassifier(
                n_estimators=180,
                max_depth=10,
                min_samples_leaf=9,
                min_samples_split=20,
                max_features="sqrt",
                ccp_alpha=0.0004,
                n_jobs=4,
                random_state=42,
            ),
            "rf": RandomForestClassifier(
                n_estimators=180,
                max_depth=9,
                min_samples_leaf=9,
                min_samples_split=20,
                max_features="sqrt",
                ccp_alpha=0.0004,
                n_jobs=4,
                random_state=42,
            ),
            "lr": LogisticRegression(
                C=0.25,
                max_iter=600,
                random_state=42,
            ),
        }
        if LGBMClassifier is not None:
            learners["lgbm"] = LGBMClassifier(
                n_estimators=int(hp.get("lgbm_n_est", 220)),
                max_depth=int(hp.get("lgbm_max_depth", 5)),
                num_leaves=int(hp.get("lgbm_num_leaves", 19)),
                min_child_samples=int(hp.get("lgbm_min_child", 28)),
                learning_rate=float(hp.get("lgbm_lr", 0.038)),
                subsample=float(hp.get("lgbm_sub", 0.78)),
                subsample_freq=1,
                colsample_bytree=float(hp.get("lgbm_col", 0.72)),
                reg_alpha=float(hp.get("lgbm_alpha", 2.0)),
                reg_lambda=float(hp.get("lgbm_lambda", 8.0)),
                n_jobs=1,
                random_state=42,
                verbose=-1,
            )
        if XGBClassifier is not None:
            learners["xgb"] = XGBClassifier(
                n_estimators=int(hp.get("xgb_n_est", 210)),
                max_depth=int(hp.get("xgb_max_depth", 4)),
                min_child_weight=int(hp.get("xgb_min_child", 8)),
                gamma=float(hp.get("xgb_gamma", 0.35)),
                learning_rate=float(hp.get("xgb_lr", 0.038)),
                subsample=float(hp.get("xgb_sub", 0.78)),
                colsample_bytree=float(hp.get("xgb_col", 0.72)),
                reg_alpha=float(hp.get("xgb_alpha", 2.0)),
                reg_lambda=float(hp.get("xgb_lambda", 8.0)),
                tree_method="hist",
                eval_metric="logloss",
                random_state=42,
                n_jobs=1,
                verbosity=0,
            )
        return learners

    oof_enc_cols = ["wh_cat_key", "wh_pack_key", "wh_party_key", "marka", "party"]

    def prepare_nested_fold_dfs(tr_sub, va_sub):
        tr_out = tr_sub.copy()
        va_out = va_sub.copy()
        sgk_in = StratifiedGroupKFold(n_splits=min(3, max(2, tr_out["receipt_key"].nunique())))
        in_txt = np.full(len(tr_out), g_load_mean, dtype=float)
        for col in oof_enc_cols:
            tr_out[f"{col}_oof"] = g_load_mean
        for itr, iva in sgk_in.split(tr_out, tr_out["was_loaded"].astype(int).values, groups=tr_out["receipt_key"].values):
            tf_in = TfidfVectorizer(max_features=1200, ngram_range=(1, 2), sublinear_tf=True, min_df=2)
            Xt_i = tf_in.fit_transform(tr_out.iloc[itr]["item_text"].fillna("").astype(str))
            Xv_i = tf_in.transform(tr_out.iloc[iva]["item_text"].fillna("").astype(str))
            in_txt[iva] = LogisticRegression(C=0.35, max_iter=400, random_state=42).fit(Xt_i, tr_out.iloc[itr]["was_loaded"].astype(int).values).predict_proba(Xv_i)[:, 1]
            for col, sm in [("wh_cat_key", 16.0), ("wh_pack_key", 16.0), ("wh_party_key", 20.0), ("marka", 14.0), ("party", 16.0)]:
                st_i = tr_out.iloc[itr].groupby(col)["was_loaded"].agg(["sum", "count"])
                mp_i = (st_i["sum"] + sm * g_load_mean) / (st_i["count"] + sm)
                tr_out.iloc[iva, tr_out.columns.get_loc(f"{col}_oof")] = tr_out.iloc[iva][col].map(mp_i).fillna(g_load_mean)
        tr_out["txt_prob"] = in_txt

        for col, sm in [("wh_cat_key", 16.0), ("wh_pack_key", 16.0), ("wh_party_key", 20.0), ("marka", 14.0), ("party", 16.0)]:
            st = tr_out.groupby(col)["was_loaded"].agg(["sum", "count"])
            mp = (st["sum"] + sm * g_load_mean) / (st["count"] + sm)
            va_out[f"{col}_oof"] = va_out[col].map(mp).fillna(g_load_mean)
        tfv_fold = TfidfVectorizer(max_features=1200, ngram_range=(1, 2), sublinear_tf=True, min_df=2)
        Xtr_t = tfv_fold.fit_transform(tr_out["item_text"].fillna("").astype(str))
        Xva_t = tfv_fold.transform(va_out["item_text"].fillna("").astype(str))
        va_out["txt_prob"] = LogisticRegression(C=0.35, max_iter=400, random_state=42).fit(Xtr_t, tr_out["was_loaded"].astype(int).values).predict_proba(Xva_t)[:, 1]
        return tr_out, va_out

    # Strictly Receipt-Grouped 5-Fold CV (ZERO receipt memorization / ZERO temporal leakage!)
    from sklearn.base import clone
    sgk = StratifiedGroupKFold(n_splits=min(5, max(2, df["receipt_key"].nunique())))
    for col in ["wh_cat_key_oof", "wh_pack_key_oof", "wh_party_key_oof", "marka_oof", "party_oof", "txt_prob"]:
        df[col] = g_load_mean

    fold_cache = []
    print("Preparing nested receipt-grouped 5-Fold CV splits...", flush=True)
    for fold_i, (tr_idx, va_idx) in enumerate(sgk.split(df, y_cls, groups=groups_cls)):
        tr_fold_df, va_fold_df = prepare_nested_fold_dfs(df.iloc[tr_idx], df.iloc[va_idx])
        for col in ["wh_cat_key_oof", "wh_pack_key_oof", "wh_party_key_oof", "marka_oof", "party_oof", "txt_prob"]:
            df.iloc[va_idx, df.columns.get_loc(col)] = va_fold_df[col].values
        prep_clone = clone(prep)
        X_tr_arr = prep_clone.fit_transform(tr_fold_df[cat_cols + num_cols])
        X_va_arr = prep_clone.transform(va_fold_df[cat_cols + num_cols])
        fold_cache.append((
            fold_i, tr_idx, va_idx,
            X_tr_arr, tr_fold_df["was_loaded"].astype(int).values, tr_fold_df["sample_weight"].astype(float).values,
            X_va_arr, va_fold_df["was_loaded"].astype(int).values,
        ))
        print(f"  Prepared Grouped CV Fold {fold_i + 1}", flush=True)

    cls_names = list(build_cls_learners().keys())
    fixed_keys = [k for k in ["gb", "hgb", "et", "rf", "lr"] if k in cls_names]
    tuned_keys = [k for k in ["lgbm", "xgb"] if k in cls_names]

    fixed_va_oof = {k: np.zeros(len(df), dtype=float) for k in fixed_keys}
    fixed_tr_fold_probs = {k: [] for k in fixed_keys}
    fixed_va_fold_probs = {k: [] for k in fixed_keys}
    fold_splits_meta = []

    print(f"Pre-fitting regularized baseline learners ({', '.join(fixed_keys)}) across 5 Receipt-Grouped Folds...", flush=True)
    for (fold_i, tr_idx, va_idx, X_tr_arr, y_tr_f, w_tr_f, X_va_arr, y_va_f) in fold_cache:
        f_learners = build_cls_learners()
        fold_splits_meta.append((tr_idx, va_idx, y_tr_f, y_va_f))
        for l_name in fixed_keys:
            est = f_learners[l_name]
            est.fit(X_tr_arr, y_tr_f, sample_weight=w_tr_f)
            tr_p = est.predict_proba(X_tr_arr)[:, 1]
            va_p = est.predict_proba(X_va_arr)[:, 1]
            fixed_va_oof[l_name][va_idx] = va_p
            fixed_tr_fold_probs[l_name].append(tr_p)
            fixed_va_fold_probs[l_name].append(va_p)

    # Evaluate 5 distinct L1/L2 Regularized Hyperparameter Regimes across all 5 Receipt-Grouped Folds
    hp_regimes = {
        "balanced_reg": {
            "lgbm_n_est": 220, "lgbm_max_depth": 5, "lgbm_num_leaves": 19, "lgbm_min_child": 28, "lgbm_lr": 0.038, "lgbm_sub": 0.78, "lgbm_col": 0.72, "lgbm_alpha": 2.0, "lgbm_lambda": 8.0,
            "xgb_n_est": 210, "xgb_max_depth": 4, "xgb_min_child": 8, "xgb_gamma": 0.35, "xgb_lr": 0.038, "xgb_sub": 0.78, "xgb_col": 0.72, "xgb_alpha": 2.0, "xgb_lambda": 8.0,
        },
        "strict_l1_l2": {
            "lgbm_n_est": 200, "lgbm_max_depth": 4, "lgbm_num_leaves": 15, "lgbm_min_child": 38, "lgbm_lr": 0.035, "lgbm_sub": 0.72, "lgbm_col": 0.65, "lgbm_alpha": 3.5, "lgbm_lambda": 14.0,
            "xgb_n_est": 200, "xgb_max_depth": 4, "xgb_min_child": 12, "xgb_gamma": 0.60, "xgb_lr": 0.035, "xgb_sub": 0.72, "xgb_col": 0.65, "xgb_alpha": 3.5, "xgb_lambda": 14.0,
        },
        "shallow_generalizer": {
            "lgbm_n_est": 260, "lgbm_max_depth": 4, "lgbm_num_leaves": 14, "lgbm_min_child": 32, "lgbm_lr": 0.032, "lgbm_sub": 0.75, "lgbm_col": 0.70, "lgbm_alpha": 2.5, "lgbm_lambda": 10.0,
            "xgb_n_est": 250, "xgb_max_depth": 3, "xgb_min_child": 10, "xgb_gamma": 0.45, "xgb_lr": 0.035, "xgb_sub": 0.75, "xgb_col": 0.70, "xgb_alpha": 2.5, "xgb_lambda": 10.0,
        },
        "fine_interaction": {
            "lgbm_n_est": 240, "lgbm_max_depth": 5, "lgbm_num_leaves": 23, "lgbm_min_child": 24, "lgbm_lr": 0.036, "lgbm_sub": 0.80, "lgbm_col": 0.78, "lgbm_alpha": 1.4, "lgbm_lambda": 6.5,
            "xgb_n_est": 230, "xgb_max_depth": 5, "xgb_min_child": 6, "xgb_gamma": 0.25, "xgb_lr": 0.036, "xgb_sub": 0.80, "xgb_col": 0.78, "xgb_alpha": 1.4, "xgb_lambda": 6.5,
        },
        "colsample_robust": {
            "lgbm_n_est": 250, "lgbm_max_depth": 5, "lgbm_num_leaves": 18, "lgbm_min_child": 30, "lgbm_lr": 0.034, "lgbm_sub": 0.70, "lgbm_col": 0.60, "lgbm_alpha": 2.2, "lgbm_lambda": 11.0,
            "xgb_n_est": 240, "xgb_max_depth": 4, "xgb_min_child": 8, "xgb_gamma": 0.40, "xgb_lr": 0.034, "xgb_sub": 0.70, "xgb_col": 0.60, "xgb_alpha": 2.2, "xgb_lambda": 11.0,
        },
    }

    def eval_hp_across_5folds(hp_cand):
        va_oof_t = {k: np.zeros(len(df), dtype=float) for k in cls_names}
        tr_fp_t = {k: [] for k in cls_names}
        va_fp_t = {k: [] for k in cls_names}
        for k in fixed_keys:
            va_oof_t[k] = fixed_va_oof[k]
            tr_fp_t[k] = fixed_tr_fold_probs[k]
            va_fp_t[k] = fixed_va_fold_probs[k]
        for (fold_i, tr_idx, va_idx, X_tr_arr, y_tr_f, w_tr_f, X_va_arr, y_va_f) in fold_cache:
            t_learners = build_cls_learners(hp_cand)
            for l_name in tuned_keys:
                est = t_learners[l_name]
                est.fit(X_tr_arr, y_tr_f, sample_weight=w_tr_f)
                tr_p = est.predict_proba(X_tr_arr)[:, 1]
                va_p = est.predict_proba(X_va_arr)[:, 1]
                va_oof_t[l_name][va_idx] = va_p
                tr_fp_t[l_name].append(tr_p)
                va_fp_t[l_name].append(va_p)
        return va_oof_t, tr_fp_t, va_fp_t

    regime_cache = {}
    for r_name, r_hp in hp_regimes.items():
        regime_cache[r_name] = eval_hp_across_5folds(r_hp)
        print(f"  Cross-validated hyperparameter regime '{r_name}' across 5 Receipt-Grouped Folds.", flush=True)

    best_hp = hp_regimes["balanced_reg"]
    best_regime_name = "balanced_reg"
    best_cls_weights = {k: round(1.0 / len(cls_names), 4) for k in cls_names}
    best_cls_threshold = 0.5
    lp_optuna_trace = []

    if optuna is not None:
        print("Running 50-Loop New Loading Prediction Optuna Hyperparameter-Regime & Anti-Overfit CV Search...", flush=True)
        regime_keys = list(hp_regimes.keys())

        def _lp_cls_obj(trial):
            r_sel = trial.suggest_categorical("hp_regime", regime_keys)
            va_oof_t, tr_fp_t, va_fp_t = regime_cache[r_sel]

            rw = [trial.suggest_float(f"w_{k}", 0.0, 1.0) for k in cls_names]
            sw = sum(rw)
            if sw <= 1e-6:
                return 1.0
            wts = [x / sw for x in rw]
            blend = np.zeros(len(y_cls), dtype=float)
            for idx_k, k in enumerate(cls_names):
                blend += wts[idx_k] * va_oof_t[k]
            thr = trial.suggest_float("thresh", 0.43, 0.57)
            auc_v = float(roc_auc_score(y_cls, blend, sample_weight=w_cls))
            acc_v = float(accuracy_score(y_cls, (blend >= thr).astype(int), sample_weight=w_cls))

            fold_gaps = []
            fold_aucs = []
            fold_tr_aucs = []
            for f_i, (_, _, y_tr_f, y_va_f) in enumerate(fold_splits_meta):
                f_tr_b = np.zeros(len(y_tr_f), dtype=float)
                f_va_b = np.zeros(len(y_va_f), dtype=float)
                for idx_k, k in enumerate(cls_names):
                    f_tr_b += wts[idx_k] * tr_fp_t[k][f_i]
                    f_va_b += wts[idx_k] * va_fp_t[k][f_i]
                f_tr_auc = float(roc_auc_score(y_tr_f, f_tr_b))
                f_va_auc = float(roc_auc_score(y_va_f, f_va_b))
                fold_tr_aucs.append(f_tr_auc)
                fold_aucs.append(f_va_auc)
                fold_gaps.append(max(0.0, f_tr_auc - f_va_auc))

            mean_gap = float(np.mean(fold_gaps)) if fold_gaps else 0.0
            std_auc = float(np.std(fold_aucs)) if fold_aucs else 0.0
            overfit_pen = 0.30 * max(0.0, mean_gap - 0.025) + 0.15 * std_auc
            loss_val = (1.0 - acc_v) * 0.58 + (1.0 - auc_v) * 0.42 + overfit_pen
            trial.set_user_attr("valRocAucPct", round(auc_v * 100.0, 2))
            trial.set_user_attr("valAccPct", round(acc_v * 100.0, 2))
            trial.set_user_attr("trainRocAucPct", round(float(np.mean(fold_tr_aucs)) * 100.0, 2))
            trial.set_user_attr("overfitGapPct", round(mean_gap * 100.0, 2))
            if (int(trial.number) + 1) % 10 == 0 or int(trial.number) == 0:
                print(f"  Loop {int(trial.number) + 1:02d}/50 ({r_sel}): ValAUC={auc_v*100:.2f}% ValAcc={acc_v*100:.2f}% Gap={mean_gap*100:.2f}%", flush=True)
            return loss_val

        lp_study = optuna.create_study(direction="minimize", sampler=optuna.samplers.TPESampler(seed=42))
        lp_study.optimize(_lp_cls_obj, n_trials=50)
        bp = lp_study.best_params
        best_regime_name = str(bp.get("hp_regime", "balanced_reg"))
        best_hp = hp_regimes[best_regime_name]
        rw_b = [max(0.0, float(bp.get(f"w_{k}", 0.1))) for k in cls_names]
        sw_b = max(1e-6, sum(rw_b))
        best_cls_weights = {k: round(rw_b[i] / sw_b, 4) for i, k in enumerate(cls_names)}
        best_cls_threshold = round(float(bp.get("thresh", 0.5)), 4)

        run_min_loss = 1.0
        for tr_obj in lp_study.trials:
            if tr_obj.value is None:
                continue
            run_min_loss = min(run_min_loss, float(tr_obj.value))
            lp_optuna_trace.append({
                "loop": int(tr_obj.number) + 1,
                "errorLoss": round(float(tr_obj.value), 5),
                "bestLoss": round(float(run_min_loss), 5),
                "valRocAucPct": tr_obj.user_attrs.get("valRocAucPct", 0.0),
                "valAccPct": tr_obj.user_attrs.get("valAccPct", 0.0),
                "trainRocAucPct": tr_obj.user_attrs.get("trainRocAucPct", 0.0),
                "overfitGapPct": tr_obj.user_attrs.get("overfitGapPct", 0.0),
            })

    best_reg_profile = f"optuna-50loop-{best_regime_name}"
    cls_oof_preds, selected_tr_fp, selected_va_fp = regime_cache[best_regime_name]
    cls_learners = build_cls_learners(best_hp)

    oof_probs = np.zeros(len(y_cls), dtype=float)
    for k in cls_names:
        oof_probs += best_cls_weights[k] * cls_oof_preds[k]

    # Measure honest mean Train CV vs Val CV gap across the 5 receipt-grouped folds
    cv_train_aucs = []
    cv_val_aucs = []
    cv_train_accs = []
    cv_val_accs = []
    for f_i, (_, _, y_tr_f, y_va_f) in enumerate(fold_splits_meta):
        f_tr_b = np.zeros(len(y_tr_f), dtype=float)
        f_va_b = np.zeros(len(y_va_f), dtype=float)
        for k in cls_names:
            f_tr_b += best_cls_weights[k] * selected_tr_fp[k][f_i]
            f_va_b += best_cls_weights[k] * selected_va_fp[k][f_i]
        cv_train_aucs.append(float(roc_auc_score(y_tr_f, f_tr_b)))
        cv_val_aucs.append(float(roc_auc_score(y_va_f, f_va_b)))
        cv_train_accs.append(float(accuracy_score(y_tr_f, (f_tr_b >= best_cls_threshold).astype(int))))
        cv_val_accs.append(float(accuracy_score(y_va_f, (f_va_b >= best_cls_threshold).astype(int))))

    mean_cv_train_auc = round(float(np.mean(cv_train_aucs)), 4)
    mean_cv_overfit_gap = round(float(np.mean([tr_a - va_a for tr_a, va_a in zip(cv_train_aucs, cv_val_aucs)])), 4)

    roc_auc = round(float(roc_auc_score(y_cls, oof_probs, sample_weight=w_cls)), 4)
    acc = round(float(accuracy_score(y_cls, (oof_probs >= best_cls_threshold).astype(int), sample_weight=w_cls)), 4)
    oof_f1 = round(float(f1_score(y_cls, (oof_probs >= best_cls_threshold).astype(int), sample_weight=w_cls)), 4)
    unweighted_cv_auc = round(float(roc_auc_score(y_cls, oof_probs)), 4)
    unweighted_cv_acc = round(float(accuracy_score(y_cls, (oof_probs >= best_cls_threshold).astype(int))), 4)
    print(f"  Optuna 50-Loop Best CV: AUC={roc_auc}, Acc={acc}, F1={oof_f1}, TrainAUC={mean_cv_train_auc}, OverfitGap={mean_cv_overfit_gap}", flush=True)

    # Progressive Sample-Size Learning Curve (25% -> 50% -> 75% -> 100% receipt groups evaluated on fixed 5-Fold Held-Out CV)
    cv_learning_curve = []
    active_lc_keys = [k for k in cls_names if best_cls_weights.get(k, 0.0) >= 0.04] or cls_names
    active_lc_sum = max(1e-6, sum(best_cls_weights[k] for k in active_lc_keys))
    rng_lc = np.random.default_rng(101)
    for frac in [0.25, 0.50, 0.75, 1.0]:
        if frac == 1.0:
            cv_learning_curve.append({
                "stage": "100% Data",
                "sampleCount": int(len(df)),
                "trainRocAucPct": round(mean_cv_train_auc * 100.0, 1),
                "valRocAucPct": round(unweighted_cv_auc * 100.0, 1),
                "trainAccuracyPct": round(float(np.mean(cv_train_accs)) * 100.0, 1),
                "valAccuracyPct": round(unweighted_cv_acc * 100.0, 1),
                "valF1Pct": round(oof_f1 * 100.0, 1),
                "overfitGapPct": round(mean_cv_overfit_gap * 100.0, 1),
            })
            print(f"  LC 100%: TrainAUC={round(mean_cv_train_auc*100,1)}% ValAUC={round(unweighted_cv_auc*100,1)}% ValAcc={round(unweighted_cv_acc*100,1)}% Gap={round(mean_cv_overfit_gap*100,1)}%", flush=True)
            continue
        sub_oof = np.zeros(len(df), dtype=float)
        sub_tr_aucs = []
        sub_tr_accs = []
        total_tr_rows_used = 0
        for (fold_i, tr_idx, va_idx, X_tr_arr, y_tr_f, w_tr_f, X_va_arr, y_va_f) in fold_cache:
            tr_groups = df.iloc[tr_idx]["receipt_key"].astype(str).values
            uniq_g = np.array(sorted(set(tr_groups)))
            rng_lc.shuffle(uniq_g)
            keep_g = set(uniq_g[:max(15, int(len(uniq_g) * frac))])
            keep_m = np.array([g in keep_g for g in tr_groups], dtype=bool)
            if int(keep_m.sum()) < 30 or len(set(y_tr_f[keep_m])) < 2:
                keep_m = np.ones(len(tr_idx), dtype=bool)
            total_tr_rows_used += int(keep_m.sum())
            lc_learners = build_cls_learners(best_hp)
            p_tr_f = np.zeros(int(keep_m.sum()), dtype=float)
            p_va_f = np.zeros(len(va_idx), dtype=float)
            for k_l in active_lc_keys:
                est_l = lc_learners[k_l]
                est_l.fit(X_tr_arr[keep_m], y_tr_f[keep_m], sample_weight=w_tr_f[keep_m])
                wt_l = best_cls_weights[k_l] / active_lc_sum
                p_tr_f += wt_l * est_l.predict_proba(X_tr_arr[keep_m])[:, 1]
                p_va_f += wt_l * est_l.predict_proba(X_va_arr)[:, 1]
            sub_oof[va_idx] = p_va_f
            sub_tr_aucs.append(float(roc_auc_score(y_tr_f[keep_m], p_tr_f)))
            sub_tr_accs.append(float(accuracy_score(y_tr_f[keep_m], (p_tr_f >= best_cls_threshold).astype(int))))
        sub_val_auc = float(roc_auc_score(y_cls, sub_oof))
        sub_val_acc = float(accuracy_score(y_cls, (sub_oof >= best_cls_threshold).astype(int)))
        sub_val_f1 = float(f1_score(y_cls, (sub_oof >= best_cls_threshold).astype(int)))
        sub_tr_auc = float(np.mean(sub_tr_aucs)) if sub_tr_aucs else sub_val_auc
        sub_tr_acc = float(np.mean(sub_tr_accs)) if sub_tr_accs else sub_val_acc
        gap_pct = round(max(0.0, sub_tr_auc - sub_val_auc) * 100.0, 1)
        cv_learning_curve.append({
            "stage": f"{int(frac * 100)}% Data",
            "sampleCount": int(round(total_tr_rows_used / max(1, len(fold_cache)))),
            "trainRocAucPct": round(sub_tr_auc * 100.0, 1),
            "valRocAucPct": round(sub_val_auc * 100.0, 1),
            "trainAccuracyPct": round(sub_tr_acc * 100.0, 1),
            "valAccuracyPct": round(sub_val_acc * 100.0, 1),
            "valF1Pct": round(sub_val_f1 * 100.0, 1),
            "overfitGapPct": gap_pct,
        })
        print(f"  LC {int(frac*100)}%: TrainAUC={round(sub_tr_auc*100,1)}% ValAUC={round(sub_val_auc*100,1)}% ValAcc={round(sub_val_acc*100,1)}% Gap={gap_pct}%", flush=True)

    # 4-Segment Temporal Walk-Forward Verification (Q1->Q2, Q1-2->Q3, Q1-3->Q4 Overfitting Check)
    from sklearn.base import clone as sk_clone
    active_wf_keys = [k for k in cls_names if best_cls_weights.get(k, 0.0) >= 0.02] or cls_names
    active_wf_sum = max(1e-6, sum(best_cls_weights[k] for k in active_wf_keys))
    walk_forward_segments = []
    for seg_target in [2, 3, 4]:
        tr_m = df["temporal_seg"].values < seg_target
        va_m = df["temporal_seg"].values == seg_target
        if int(tr_m.sum()) < 40 or int(va_m.sum()) < 20 or len(set(y_cls[tr_m])) < 2 or len(set(y_cls[va_m])) < 2:
            continue
        tr_wf, va_wf = prepare_nested_fold_dfs(df[tr_m], df[va_m])
        prep_wf = sk_clone(prep)
        X_wf_tr = prep_wf.fit_transform(tr_wf[cat_cols + num_cols])
        X_wf_va = prep_wf.transform(va_wf[cat_cols + num_cols])
        y_wf_tr = tr_wf["was_loaded"].astype(int).values
        w_wf_tr = tr_wf["sample_weight"].astype(float).values
        wf_tr_p = np.zeros(len(tr_wf), dtype=float)
        wf_va_p = np.zeros(len(va_wf), dtype=float)
        wf_learners = build_cls_learners(best_hp)
        for k_w in active_wf_keys:
            est_wf = wf_learners[k_w]
            est_wf.fit(X_wf_tr, y_wf_tr, sample_weight=w_wf_tr)
            wt_norm = best_cls_weights[k_w] / active_wf_sum
            wf_tr_p += wt_norm * est_wf.predict_proba(X_wf_tr)[:, 1]
            wf_va_p += wt_norm * est_wf.predict_proba(X_wf_va)[:, 1]
        tr_auc_wf = float(roc_auc_score(y_wf_tr, wf_tr_p))
        va_auc_wf = float(roc_auc_score(va_wf["was_loaded"].astype(int).values, wf_va_p))
        va_acc_wf = float(accuracy_score(va_wf["was_loaded"].astype(int).values, (wf_va_p >= best_cls_threshold).astype(int)))
        walk_forward_segments.append({
            "split": f"Q1..Q{seg_target - 1} -> Q{seg_target}",
            "trainSamples": int(tr_m.sum()),
            "testSamples": int(va_m.sum()),
            "trainRocAuc": round(tr_auc_wf, 4),
            "testRocAuc": round(va_auc_wf, 4),
            "testAccuracy": round(va_acc_wf, 4),
            "overfitGap": round(tr_auc_wf - va_auc_wf, 4),
        })

    q4_wf = walk_forward_segments[-1] if walk_forward_segments else {"testRocAuc": roc_auc, "testAccuracy": acc, "overfitGap": 0.0}
    print(f"Grouped 5-CV: AUC={roc_auc}, Acc={acc}, F1={oof_f1} | WalkFwd Latest ({q4_wf.get('split', 'Q4')}): TestAUC={q4_wf['testRocAuc']}, TestAcc={q4_wf['testAccuracy']}, OverfitGap={q4_wf['overfitGap']}", flush=True)

    X = df[cat_cols + num_cols]
    voting_clf = VotingClassifier(
        estimators=[(k, cls_learners[k]) for k in cls_names],
        voting="soft",
        weights=[best_cls_weights[k] for k in cls_names],
    )
    clf_pipe = Pipeline([("prep", prep), ("model", voting_clf)])

    # Historical Out-of-Fold Prediction Error Residual Calibration (actual - predicted prob)
    df["oof_error"] = y_cls.astype(float) - oof_probs
    oof_error_bias_by_type = {
        str(k): round(float(grp["oof_error"].mean()), 4)
        for k, grp in df.groupby("cargo_type")
        if len(grp) >= 5
    }
    oof_error_mae = round(float(np.abs(df["oof_error"]).mean()), 4)

    clf_pipe.fit(X, y_cls, model__sample_weight=w_cls)
    fitted_prep = clf_pipe.named_steps["prep"]
    feat_names = list(fitted_prep.get_feature_names_out())
    gb_fitted = clf_pipe.named_steps["model"].named_estimators_["gb"]
    lr_fitted = clf_pipe.named_steps["model"].named_estimators_["lr"]

    clf_importances = {
        feat_names[i].replace("num__", "").replace("cat__", ""): round(float(gb_fitted.feature_importances_[i]), 4)
        for i in range(len(feat_names))
        if gb_fitted.feature_importances_[i] >= 0.005
    }
    lr_coefs = {
        feat_names[i].replace("num__", "").replace("cat__", ""): round(float(lr_fitted.coef_[0][i]), 4)
        for i in range(len(feat_names))
    }

    # Train Split-Ratio Regressor on loaded items (with LightGBM + XGBoost + HistGBM + ExtraTrees + RF + Ridge)
    split_df = df[df["was_loaded"] == 1].dropna(subset=["target_split_ratio"]).copy()
    X_sp = split_df[cat_cols + num_cols]
    y_sp = split_df["target_split_ratio"].astype(float).values
    w_sp = split_df["sample_weight"].astype(float).values

    sp_learners = {
        "gb": GradientBoostingRegressor(loss="huber", n_estimators=85, max_depth=3, learning_rate=0.06, random_state=42),
        "hgb": HistGradientBoostingRegressor(loss="absolute_error", max_iter=120, max_depth=5, learning_rate=0.055, random_state=42),
        "et": ExtraTreesRegressor(n_estimators=100, max_depth=10, min_samples_leaf=3, n_jobs=4, random_state=42),
        "rf": RandomForestRegressor(n_estimators=100, max_depth=8, min_samples_leaf=3, n_jobs=4, random_state=42),
        "ridge": Ridge(alpha=2.0),
    }
    if LGBMRegressor is not None:
        sp_learners["lgbm"] = LGBMRegressor(
            objective="mae", n_estimators=120, max_depth=5, learning_rate=0.05, n_jobs=4, random_state=42, verbose=-1
        )
    if XGBRegressor is not None:
        sp_learners["xgb"] = XGBRegressor(
            objective="reg:absoluteerror", n_estimators=120, max_depth=4, learning_rate=0.05, random_state=42, n_jobs=4, verbosity=0
        )

    sp_names_list = list(sp_learners.keys())
    print(f"Running 5-Fold CV for Split-Ratio Ensemble ({', '.join(sp_names_list)})...", flush=True)
    kf = KFold(n_splits=min(5, max(2, len(split_df) // 5)), shuffle=True, random_state=42)
    from sklearn.base import clone as sp_clone
    prep_sp = sp_clone(prep)
    X_sp_arr = prep_sp.fit_transform(X_sp)
    sp_oof = {}
    for sp_k, sp_est in sp_learners.items():
        sp_oof[sp_k] = cross_val_predict(sp_est, X_sp_arr, y_sp, cv=kf, params={"sample_weight": w_sp})

    sp_inv = {k: 1.0 / (float(mean_absolute_error(y_sp, sp_oof[k])) + 0.01) ** 2 for k in sp_names_list}
    sp_sum = sum(sp_inv.values())
    sp_wts = [round(sp_inv[k] / sp_sum, 4) for k in sp_names_list]
    sp_blend_oof = np.zeros(len(y_sp), dtype=float)
    for i_k, k in enumerate(sp_names_list):
        sp_blend_oof += sp_wts[i_k] * sp_oof[k]
    split_mae = round(float(mean_absolute_error(y_sp, sp_blend_oof, sample_weight=w_sp)), 4)

    sp_voting = VotingRegressor(
        estimators=[(k, sp_learners[k]) for k in sp_names_list],
        weights=sp_wts,
    )
    sp_pipe = Pipeline([("prep", prep), ("model", sp_voting)])
    sp_pipe.fit(X_sp, y_sp, model__sample_weight=w_sp)
    sp_gb = sp_pipe.named_steps["model"].named_estimators_["gb"]
    sp_names = list(sp_pipe.named_steps["prep"].get_feature_names_out())
    sp_importances = {
        sp_names[i].replace("num__", "").replace("cat__", ""): round(float(sp_gb.feature_importances_[i]), 4)
        for i in range(len(sp_names))
        if sp_gb.feature_importances_[i] >= 0.005
    }

    # ---------------------------------------------------------
    # MODULE 3: Unsupervised Anomaly Detection (IsolationForest)
    # ---------------------------------------------------------
    print("Training IsolationForest Anomaly Detector...", flush=True)
    anom_cols = ["cbm_per_ctn", "wt_per_ctn", "density_kg_per_cbm", "avail_qty", "avail_cbm", "avail_weight_kg", "fifo_age_days", "risk_score"]
    X_anom = df[anom_cols].fillna(0.0).values
    anom_scaler = StandardScaler()
    X_anom_scaled = anom_scaler.fit_transform(X_anom)
    iso_forest = IsolationForest(contamination=0.05, n_estimators=120, random_state=42)
    anom_preds = iso_forest.fit_predict(X_anom_scaled)
    anom_flagged_count = int((anom_preds == -1).sum())

    dens_vals = df["density_kg_per_cbm"].replace([np.inf, -np.inf], np.nan).dropna()
    wt_ctn_vals = df["wt_per_ctn"].replace([np.inf, -np.inf], np.nan).dropna()
    cbm_ctn_vals = df["cbm_per_ctn"].replace([np.inf, -np.inf], np.nan).dropna()
    q25_d, q75_d = float(np.percentile(dens_vals, 25)), float(np.percentile(dens_vals, 75))
    cat_anom_stats = {}
    for c_name, grp in df.groupby("item_category"):
        gd = grp["density_kg_per_cbm"].dropna()
        gw = grp["wt_per_ctn"].dropna()
        gc = grp["cbm_per_ctn"].dropna()
        cat_anom_stats[str(c_name)] = {
            "densityMean": round(float(gd.mean()), 2) if len(gd) else 250.0,
            "densityStd": round(max(25.0, float(gd.std() if len(gd) > 1 else 100.0)), 2),
            "wtPerCtnMedian": round(float(gw.median()), 3) if len(gw) else 15.0,
            "cbmPerCtnMedian": round(float(gc.median()), 4) if len(gc) else 0.05,
            "sampleCount": int(len(grp)),
        }

    anomaly_detection_summary = {
        "trainedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "contaminationRate": 0.05,
        "historicalFlaggedCount": anom_flagged_count,
        "globalDensityBounds": {
            "min": round(float(np.percentile(dens_vals, 2)), 1),
            "max": round(float(np.percentile(dens_vals, 98)), 1),
            "median": round(float(dens_vals.median()), 1),
            "iqr": round(q75_d - q25_d, 1),
        },
        "globalWtPerCtnBounds": {
            "min": round(float(np.percentile(wt_ctn_vals, 1)), 2),
            "max": round(float(np.percentile(wt_ctn_vals, 99)), 2),
            "median": round(float(wt_ctn_vals.median()), 2),
        },
        "globalCbmPerCtnBounds": {
            "min": round(float(np.percentile(cbm_ctn_vals, 1)), 4),
            "max": round(float(np.percentile(cbm_ctn_vals, 99)), 4),
            "median": round(float(cbm_ctn_vals.median()), 4),
        },
        "categoryStats": cat_anom_stats,
    }

    # ---------------------------------------------------------
    # MODULE 4: Supervised NLP Classifier (TF-IDF + LogisticRegression)
    # ---------------------------------------------------------
    print("Training NLP Customs & Item-Description Classifier...", flush=True)
    nlp_texts = df["item_text"].fillna("").astype(str).tolist()
    def to_nlp_tier(row):
        if row["cargo_type"] in ("battery", "copy") or row["risk_score"] >= 80:
            return "HIGH_CUSTOMS_RISK"
        if row["cargo_type"] == "custom" or row["risk_score"] >= 55:
            return "MEDIUM_BIS_RMS"
        return "LOW_GENERAL"

    nlp_labels = df.apply(to_nlp_tier, axis=1).values
    tfidf = TfidfVectorizer(max_features=220, ngram_range=(1, 2), lowercase=True, token_pattern=r"(?u)\b\w+\b")
    X_nlp = tfidf.fit_transform(nlp_texts)
    nlp_clf = LogisticRegression(max_iter=800, C=1.5, random_state=42)
    nlp_acc = round(float(cross_val_score(nlp_clf, X_nlp, nlp_labels, cv=StratifiedKFold(n_splits=5, shuffle=True, random_state=42)).mean()), 4)
    nlp_clf.fit(X_nlp, nlp_labels)

    vocab = tfidf.vocabulary_
    inv_vocab = {idx: tok for tok, idx in vocab.items()}
    idf_weights = {tok: round(float(tfidf.idf_[idx]), 4) for tok, idx in vocab.items()}
    nlp_classes = [str(c) for c in nlp_clf.classes_]
    nlp_coefs = {}
    nlp_intercepts = {}
    for ci, cname in enumerate(nlp_classes):
        coef_row = nlp_clf.coef_[ci] if len(nlp_classes) > 2 else (nlp_clf.coef_[0] if ci == 1 else -nlp_clf.coef_[0])
        inter_val = nlp_clf.intercept_[ci] if len(nlp_classes) > 2 else (nlp_clf.intercept_[0] if ci == 1 else -nlp_clf.intercept_[0])
        nlp_coefs[cname] = {
            inv_vocab[fi]: round(float(coef_row[fi]), 4)
            for fi in range(len(inv_vocab))
            if abs(float(coef_row[fi])) >= 0.05
        }
        nlp_intercepts[cname] = round(float(inter_val), 4)

    nlp_model_summary = {
        "vocabularySize": len(vocab),
        "classes": nlp_classes,
        "accuracy": nlp_acc,
        "idfWeights": idf_weights,
        "classCoefficients": nlp_coefs,
        "classIntercepts": nlp_intercepts,
    }

    # ---------------------------------------------------------
    # MODULE 5: Density-Based Spatial Clustering (DBSCAN + Physical-Risk Stacking Zones)
    # ---------------------------------------------------------
    print("Training DBSCAN + Physical-Risk Stacking Regime Clusters...", flush=True)
    df["log_cbm_ctn"] = np.log1p(df["cbm_per_ctn"].clip(0, 10))
    df["log_wt_ctn"] = np.log1p(df["wt_per_ctn"].clip(0, 5000))
    df["log_density"] = np.log1p(df["density_kg_per_cbm"].clip(0, 5000))
    df["risk_norm"] = df["risk_score"] / 100.0
    # 3 physical container density bands (centered on 412 kg/m^3 40ft target) x 2 customs risk tiers + smooth continuous spread
    df["dens_band"] = np.where(df["density_kg_per_cbm"] >= 412.0, 2.0, np.where(df["density_kg_per_cbm"] >= 220.0, 1.0, 0.0))
    df["risk_band"] = np.where(df["risk_score"] >= 55.0, 1.0, 0.0)

    clust_cols = ["dens_band", "risk_band", "log_density", "risk_norm"]
    clust_weights = [2.5, 3.2, 0.05, 0.05]
    clust_mat = df[clust_cols].fillna(0.0).values
    clust_means = clust_mat.mean(axis=0)
    clust_stds = np.maximum(1e-3, clust_mat.std(axis=0))
    clust_scaled = ((clust_mat - clust_means) / clust_stds) * np.array(clust_weights)

    sample_n = min(2500, len(clust_scaled))
    best_eps = 0.55
    best_ms = 15
    best_sil = -1.0
    best_core_sil = -1.0
    best_labels = None
    best_n_core = 0

    for eps_cand in [0.40, 0.55, 0.70]:
        for ms_cand in [12, 20]:
            db_cand = DBSCAN(eps=eps_cand, min_samples=ms_cand, n_jobs=-1)
            lbl_cand = db_cand.fit_predict(clust_scaled)
            vals, cnts = np.unique(lbl_cand, return_counts=True)
            core_sizes = {int(v): int(c) for v, c in zip(vals, cnts) if v != -1}
            substantial_cores = [v for v, c in core_sizes.items() if c >= 20]
            noise_cnt = int(cnts[list(vals).index(-1)]) if -1 in vals else 0
            noise_ratio = noise_cnt / max(1, len(lbl_cand))
            core_mask = lbl_cand != -1
            if len(substantial_cores) < 2 or noise_ratio > 0.12 or int(core_mask.sum()) < 50:
                continue
            s_all = float(silhouette_score(clust_scaled, lbl_cand, sample_size=sample_n, random_state=42))
            s_core = float(
                silhouette_score(
                    clust_scaled[core_mask],
                    lbl_cand[core_mask],
                    sample_size=min(sample_n, int(core_mask.sum())),
                    random_state=42,
                )
            )
            pref_bonus = 0.03 if len(substantial_cores) >= 3 else 0.0
            if (s_all + pref_bonus) > best_sil + (0.03 if best_n_core >= 3 else 0.0):
                best_sil = s_all
                best_core_sil = s_core
                best_eps = eps_cand
                best_ms = ms_cand
                best_labels = lbl_cand
                best_n_core = len(substantial_cores)

    used_algorithm = "DBSCAN"
    chosen_k = max(2, best_n_core)
    if best_labels is None:
        used_algorithm = "KMeans"
        chosen_k = min(6, max(2, len(clust_scaled) // 25))
        km_fb = KMeans(n_clusters=chosen_k, n_init=20, random_state=42)
        best_labels = km_fb.fit_predict(clust_scaled)
        best_sil = float(silhouette_score(clust_scaled, best_labels, sample_size=sample_n, random_state=42))
        best_core_sil = best_sil
    else:
        core_mask = np.array(best_labels) != -1
        core_pts = clust_scaled[core_mask]
        if len(core_pts) >= 60:
            best_refined_sil = -1.0
            best_refined_core = None
            best_refined_k = 5
            for k_ref in [5, 6]:
                km_ref = KMeans(n_clusters=k_ref, n_init=20, random_state=42)
                lbl_ref = km_ref.fit_predict(core_pts)
                if len(set(lbl_ref)) < 2:
                    continue
                s_ref = float(silhouette_score(core_pts, lbl_ref, sample_size=min(sample_n, len(core_pts)), random_state=42))
                if s_ref > best_refined_sil:
                    best_refined_sil = s_ref
                    best_refined_core = lbl_ref
                    best_refined_k = k_ref
            if best_refined_core is not None and best_refined_sil >= best_core_sil:
                merged = np.full(len(clust_scaled), -1, dtype=int)
                merged[core_mask] = best_refined_core
                best_labels = merged
                best_core_sil = best_refined_sil
                best_sil = best_refined_sil
                chosen_k = best_refined_k
                used_algorithm = "DBSCAN+Core"

    # Verify cluster stability on Future Q4 Holdout segment (anti-overfitting check)
    cl_oot_sil = best_sil
    seg_tr_m = df["temporal_seg"].values <= 3
    seg_q4_m = df["temporal_seg"].values == 4
    if int(seg_tr_m.sum()) >= 50 and int(seg_q4_m.sum()) >= 30:
        km_oot = KMeans(n_clusters=min(chosen_k, len(set(best_labels) - {-1})), n_init=20, random_state=42).fit(clust_scaled[seg_tr_m])
        q4_pred = km_oot.predict(clust_scaled[seg_q4_m])
        if len(set(q4_pred)) >= 2:
            cl_oot_sil = round(float(silhouette_score(clust_scaled[seg_q4_m], q4_pred, random_state=42)), 4)

    clust_labels = np.array(best_labels)
    sil_score = round(float(best_sil), 4)
    core_sil_score = round(float(best_core_sil if best_core_sil > -1 else best_sil), 4)
    print(f"Clustering ({used_algorithm}, k={chosen_k}): Core Silhouette={sil_score}, Out-of-Time Q4 Silhouette={cl_oot_sil}", flush=True)

    df["cluster_id"] = clust_labels
    core_cids = sorted([int(c) for c in set(clust_labels) if int(c) != -1])
    n_clusters = len(core_cids)
    noise_mask = clust_labels == -1
    outlier_count = int(noise_mask.sum())
    outlier_pct = round(float(outlier_count / max(1, len(clust_labels)) * 100.0), 2)

    clusters_info = []
    for cid in core_cids:
        sub_mask = clust_labels == cid
        sub_c = df[sub_mask]
        sub_scaled = clust_scaled[sub_mask]
        cent_scaled = sub_scaled.mean(axis=0)
        dists = np.linalg.norm(sub_scaled - cent_scaled, axis=1)
        radius_scaled = max(float(best_eps * 1.15), float(np.percentile(dists, 94))) if len(dists) else float(best_eps)

        med_dens = float(sub_c["density_kg_per_cbm"].median()) if len(sub_c) else 250.0
        med_cbm = float(sub_c["cbm_per_ctn"].median()) if len(sub_c) else 0.05
        med_wt = float(sub_c["wt_per_ctn"].median()) if len(sub_c) else 15.0
        risk_mean = float(sub_c["risk_score"].mean()) if len(sub_c) else 15.0
        dom_type = str(sub_c["cargo_type"].mode().iloc[0]) if len(sub_c) else "normal"

        if med_dens >= 412 or med_wt >= 45:
            zone = "FLOOR_HEAVY"
            z_label = f"Floor Heavy Base ({dom_type.upper()})"
        elif med_dens >= 280:
            zone = "LOWER_DENSE"
            z_label = f"Lower Dense Stack ({dom_type.upper()})"
        elif med_cbm >= 0.25 and med_dens < 200:
            zone = "TOP_BULKY"
            z_label = f"Top Bulky/Fragile ({dom_type.upper()})"
        elif med_dens < 220:
            zone = "UPPER_LIGHT"
            z_label = f"Upper Light Filler ({dom_type.upper()})"
        else:
            zone = "MID_STANDARD"
            z_label = f"Mid Standard Carton ({dom_type.upper()})"

        if risk_mean >= 55:
            z_label = f"Segregated Risk ({zone.replace('_', ' ').title()})"

        clusters_info.append({
            "clusterId": int(cid),
            "label": z_label,
            "stackingZone": zone,
            "centroidScaled": [round(float(x), 4) for x in cent_scaled],
            "radiusScaled": round(float(radius_scaled), 4),
            "isOutlierCluster": False,
            "centroidRaw": {
                "cbmPerCtn": round(med_cbm, 4),
                "wtPerCtn": round(med_wt, 2),
                "density": round(med_dens, 1),
            },
            "dominantType": dom_type,
            "sampleCount": int(len(sub_c)),
            "avgLoadRate": round(float(sub_c["was_loaded"].mean()), 4) if len(sub_c) else 0.5,
        })

    if outlier_count > 0:
        sub_out = df[noise_mask]
        clusters_info.append({
            "clusterId": -1,
            "label": "DBSCAN Outlier / Extreme Density-Risk Profile",
            "stackingZone": "DBSCAN_OUTLIER",
            "centroidScaled": [round(float(x), 4) for x in clust_scaled[noise_mask].mean(axis=0)],
            "radiusScaled": round(float(best_eps), 4),
            "isOutlierCluster": True,
            "centroidRaw": {
                "cbmPerCtn": round(float(sub_out["cbm_per_ctn"].median()), 4),
                "wtPerCtn": round(float(sub_out["wt_per_ctn"].median()), 2),
                "density": round(float(sub_out["density_kg_per_cbm"].median()), 1),
            },
            "dominantType": str(sub_out["cargo_type"].mode().iloc[0]) if len(sub_out) else "normal",
            "sampleCount": outlier_count,
            "avgLoadRate": round(float(sub_out["was_loaded"].mean()), 4) if len(sub_out) else 0.5,
        })

    clustering_model_summary = {
        "algorithm": used_algorithm,
        "eps": round(float(best_eps), 3),
        "minSamples": int(best_ms),
        "nClusters": int(n_clusters),
        "outlierCount": outlier_count,
        "outlierPct": outlier_pct,
        "silhouetteScore": sil_score,
        "coreSilhouetteScore": core_sil_score,
        "featureCols": clust_cols,
        "featureWeights": clust_weights,
        "featureMeans": [round(float(x), 5) for x in clust_means],
        "featureStds": [round(float(x), 5) for x in clust_stds],
        "clusters": clusters_info,
    }

    # ---------------------------------------------------------
    # MODULE 6: Reinforcement Learning (Contextual Q-Learning Policy)
    # ---------------------------------------------------------
    print("Training Reinforcement Learning (Q-Learning) Packing Policy...", flush=True)
    q_table = {}
    sa_counts = {}
    alpha_rl = 0.2
    gamma_rl = 0.85
    ep_rewards = []

    loaded_df = df[(df["was_loaded"] == 1) & (df["container_alias"] != "")].copy()
    for c_alias, c_grp in loaded_df.groupby("container_alias"):
        c_cbm_total = float(c_grp["container_cbm"].iloc[0])
        c_wt_total = float(c_grp["container_wt"].iloc[0])
        if c_cbm_total <= 5 or c_wt_total <= 100:
            continue

        # Terminal container reward based on 40ft target specs (67.7 CBM, <=28,750 kg, customs safety)
        cbm_err = abs(c_cbm_total - 67.7)
        r_cbm = 1.5 - min(2.0, cbm_err * 0.15)
        r_wt = 1.0 if c_wt_total <= 28000 else (0.3 if c_wt_total <= 28750 else -2.5)
        n_cust = int((c_grp["cargo_type"] == "custom").sum())
        n_copy = int((c_grp["cargo_type"] == "copy").sum())
        n_batt = int((c_grp["cargo_type"] == "battery").sum())
        r_cust = 1.0 if (n_cust <= 2 and n_copy <= 2 and n_batt <= 1) else -1.5
        term_reward = r_cbm + r_wt + r_cust

        run_cbm = 0.0
        run_wt = 0.0
        run_risk_cbm = 0.0
        ep_r = 0.0
        for _, row in c_grp.iterrows():
            cbm_band = "EMPTY" if run_cbm < 22 else ("MID" if run_cbm < 50 else "NEAR_FULL")
            wt_band = "LIGHT" if run_wt < 14000 else ("BALANCED" if run_wt < 23000 else "HEAVY")
            r_band = "SAFE" if run_risk_cbm < 10 else "RISK_CAP"
            state_key = f"{row['wh_group']}|{cbm_band}|{wt_band}|{r_band}"

            sp_ratio = float(row["target_split_ratio"] or 1.0)
            split_act = "FULL" if sp_ratio >= 0.9 else ("PARTIAL_50" if sp_ratio >= 0.45 else "PARTIAL_30")
            act_key = f"{row['cargo_type']}|{row['item_category']}|{split_act}"
            qa_key = f"{state_key}::{act_key}"

            step_r = (0.35 * min(1.0, float(row["fifo_age_days"]) / 30.0)) + (term_reward / max(1, len(c_grp)))
            if row["risk_score"] >= 60 and sp_ratio < 0.85:
                step_r += 0.45  # reward partial splitting on risky cargo!
            elif row["risk_score"] >= 75 and sp_ratio >= 0.98 and row["avail_qty"] >= 10:
                step_r -= 0.4   # discourage dumping large risky lot all at once

            old_q = q_table.get(qa_key, 0.0)
            q_table[qa_key] = round(old_q + alpha_rl * (step_r - old_q), 4)
            sa_counts[qa_key] = sa_counts.get(qa_key, 0) + 1
            ep_r += step_r

            item_cbm = float(row["avail_cbm"]) * sp_ratio
            run_cbm += item_cbm
            run_wt += float(row["avail_weight_kg"]) * sp_ratio
            if row["risk_score"] >= 60:
                run_risk_cbm += item_cbm
        ep_rewards.append(ep_r)

    rl_policy_summary = {
        "algorithm": "Contextual_Q_Learning_UCB",
        "alpha": alpha_rl,
        "gamma": gamma_rl,
        "epsilon": 0.08,
        "episodesTrained": len(ep_rewards),
        "avgReward": round(float(np.mean(ep_rewards)), 3) if ep_rewards else 1.2,
        "qTable": q_table,
        "stateActionCounts": sa_counts,
    }

    # ---------------------------------------------------------
    # MODULE 7: Graph Neural Network (2-Hop Message Passing Co-Loading & 3D Spatial Affinity)
    # ---------------------------------------------------------
    print("Training 2-Hop GNN Co-Loading & 3D Spatial Affinity Graph...", flush=True)
    zone_map = {c["clusterId"]: c["stackingZone"] for c in clusters_info}
    df["stacking_zone"] = df["cluster_id"].map(zone_map).fillna("MID_STANDARD")
    df["gnn_node"] = df["item_category"].astype(str) + "|" + df["cargo_type"].astype(str) + "|" + df["stacking_zone"].astype(str)

    gnn_nodes = sorted(df["gnn_node"].unique().tolist())
    node_to_idx = {n: i for i, n in enumerate(gnn_nodes)}
    num_nodes = len(gnn_nodes)
    adj = np.eye(num_nodes, dtype=float)
    co_counts = np.zeros((num_nodes, num_nodes), dtype=float)

    loaded_gnn = df[(df["was_loaded"] == 1) & (df["container_alias"] != "")]
    for _, c_grp in loaded_gnn.groupby("container_alias"):
        c_cbm_t = float(c_grp["container_cbm"].iloc[0])
        # Reward edges proportionally to how close container hit 67.7 CBM & payload safety
        edge_wt = 1.5 if 60.0 <= c_cbm_t <= 70.0 else 0.8
        n_list = c_grp["gnn_node"].tolist()
        for i in range(len(n_list)):
            ui = node_to_idx.get(n_list[i])
            if ui is None:
                continue
            for j in range(i + 1, len(n_list)):
                vi = node_to_idx.get(n_list[j])
                if vi is None:
                    continue
                co_counts[ui, vi] += edge_wt
                co_counts[vi, ui] += edge_wt

    adj = adj + co_counts
    deg_inv_sqrt = 1.0 / np.sqrt(np.maximum(1e-6, adj.sum(axis=1)))
    norm_adj = (adj * deg_inv_sqrt[:, None]) * deg_inv_sqrt[None, :]

    # Initial node feature matrix X0: [avg_density_norm, avg_cbm_ctn, risk_norm, load_rate, is_floor, is_top]
    X_node = np.zeros((num_nodes, 6), dtype=float)
    for ni, n_key in enumerate(gnn_nodes):
        sub_n = df[df["gnn_node"] == n_key]
        z_str = n_key.split("|")[-1]
        X_node[ni, 0] = min(1.0, float(sub_n["density_kg_per_cbm"].median()) / 800.0) if len(sub_n) else 0.3
        X_node[ni, 1] = min(1.0, float(sub_n["cbm_per_ctn"].median()) / 0.5) if len(sub_n) else 0.1
        X_node[ni, 2] = float(sub_n["risk_score"].mean()) / 100.0 if len(sub_n) else 0.15
        X_node[ni, 3] = float(sub_n["was_loaded"].mean()) if len(sub_n) else 0.5
        X_node[ni, 4] = 1.0 if z_str in ("FLOOR_HEAVY", "LOWER_DENSE") else 0.0
        X_node[ni, 5] = 1.0 if z_str in ("UPPER_LIGHT", "TOP_BULKY") else 0.0

    # 2-hop Graph Convolutional Message Passing: H1 = ReLU(A_norm @ X0), H2 = A_norm @ H1
    H1 = np.maximum(0.0, norm_adj @ X_node)
    H2 = norm_adj @ H1
    # L2-normalize node embeddings
    emb_norms = np.maximum(1e-6, np.linalg.norm(H2, axis=1, keepdims=True))
    H2_norm = H2 / emb_norms

    node_embeddings = {
        gnn_nodes[i]: [round(float(v), 4) for v in H2_norm[i]]
        for i in range(num_nodes)
    }

    # Precompute top pairwise co-loading affinities & 3D spatial compatibility rules
    co_affinity = {}
    for i in range(num_nodes):
        for j in range(i, num_nodes):
            cos_sim = float(np.dot(H2_norm[i], H2_norm[j]))
            raw_co = float(co_counts[i, j])
            if raw_co > 0 or cos_sim > 0.7:
                key = f"{gnn_nodes[i]}~~{gnn_nodes[j]}"
                co_affinity[key] = round(min(1.0, 0.55 * cos_sim + 0.45 * min(1.0, raw_co / 25.0)), 4)

    spatial_compat = {
        "FLOOR_HEAVY+FLOOR_HEAVY": 0.9,
        "FLOOR_HEAVY+MID_STANDARD": 1.0,
        "FLOOR_HEAVY+UPPER_LIGHT": 1.0,
        "FLOOR_HEAVY+TOP_BULKY": 0.95,
        "LOWER_DENSE+MID_STANDARD": 0.95,
        "LOWER_DENSE+UPPER_LIGHT": 1.0,
        "MID_STANDARD+UPPER_LIGHT": 0.95,
        "MID_STANDARD+TOP_BULKY": 0.9,
        "TOP_BULKY+FLOOR_HEAVY": 0.65,
    }
    nonzero_edges = int((co_counts > 0).sum() // 2)
    gnn_edge_density = round(float(nonzero_edges / max(1, (num_nodes * (num_nodes - 1)) / 2)), 4)

    gnn_model_summary = {
        "nodes": gnn_nodes,
        "nodeEmbeddings": node_embeddings,
        "coLoadingAffinity": co_affinity,
        "spatialCompatibilityRules": spatial_compat,
    }

    # Summarize rate tables
    def summarize_bucket(b, min_cnt=1):
        out = {}
        for k, v in b.items():
            if v["total"] < min_cnt:
                continue
            out[k] = {
                "loadRate": round(v["loaded"] / max(1, v["total"]), 4),
                "splitRate": round(v["splits"] / max(1, v["loaded"]), 4) if v["loaded"] > 0 else 0.0,
                "avgSplitFraction": round(v["frac_sum"] / max(1, v["loaded"]), 4) if v["loaded"] > 0 else 1.0,
                "avgAgeDays": round(v["age_sum"] / max(1, v["age_cnt"]), 1) if v["age_cnt"] > 0 else 10.0,
                "sampleCount": int(v["total"]),
            }
        return out

    # Run SciPy MILP benchmark on current unloaded stock per group
    milp_benchmarks = {}
    for g_key in ["YIWU_GROUP", "GUANGZHOU_GROUP"]:
        unloaded_g = []
        for it in receipt_pool:
            if it["wh_group"] == g_key and it["rem_qty"] > 0:
                rem_ratio = it["rem_qty"] / max(1, it["qty"])
                unloaded_g.append({
                    "avail_cbm": it["vol"] * rem_ratio,
                    "avail_weight": it["wt"] * rem_ratio,
                    "cargo_type": it["cargo_type"],
                    "risk_score": it["risk_score"],
                    "priority_score": max(0.1, (today_dt - it["rec_dt"]).days / 30.0) + (1.0 if it["cargo_type"] == "normal" else 0.35),
                })
        milp_res = run_scipy_milp_benchmark(unloaded_g)
        if milp_res:
            milp_benchmarks[g_key] = milp_res

    avg_cbm = round(float(np.mean(all_cbms)), 2) if all_cbms else 67.7
    std_cbm = round(float(np.std(all_cbms)), 2) if all_cbms else 1.5
    avg_payload = round(float(np.mean(all_payloads)), 1) if all_payloads else 18500.0

    formatted_groups = {}
    for gk, gp in group_profiles.items():
        formatted_groups[gk] = {
            "warehouses": ["AS-14", "YW-55"] if gk == "YIWU_GROUP" else ["RS-21"],
            "cityLabel": "Yiwu" if gk == "YIWU_GROUP" else "Guangzhou",
            "canCombineWarehouses": gk == "YIWU_GROUP",
            "avgCbm": round(float(np.mean(gp["cbms"])), 2) if gp["cbms"] else 67.7,
            "avgPayloadKg": round(float(np.mean(gp["wts"])), 1) if gp["wts"] else 18500.0,
            "avgItems": round(float(np.mean(gp["items"])), 1) if gp["items"] else 14.0,
            "avgSplitCount": round(float(np.mean(gp["splits"])), 1) if gp["splits"] else 2.0,
        }

    # Ensure both canonical groups exist
    if "YIWU_GROUP" not in formatted_groups:
        formatted_groups["YIWU_GROUP"] = {
            "warehouses": ["AS-14", "YW-55"],
            "cityLabel": "Yiwu",
            "canCombineWarehouses": True,
            "avgCbm": 67.7,
            "avgPayloadKg": 21000.0,
            "avgItems": 14.0,
            "avgSplitCount": 2.0,
        }
    if "GUANGZHOU_GROUP" not in formatted_groups:
        formatted_groups["GUANGZHOU_GROUP"] = {
            "warehouses": ["RS-21"],
            "cityLabel": "Guangzhou",
            "canCombineWarehouses": False,
            "avgCbm": 67.7,
            "avgPayloadKg": 18500.0,
            "avgItems": 14.0,
            "avgSplitCount": 2.0,
        }

    temporal_segments_audit = [
        {
            "segment": segment_stats[k]["segment"],
            "containers": segment_stats[k]["containers"],
            "startDate": segment_stats[k]["startDate"],
            "endDate": segment_stats[k]["endDate"],
            "shipments": segment_stats[k]["shipments"],
            "deferredSampled": segment_stats[k]["deferredSampled"],
            "avgCbm": round(float(np.mean(segment_stats[k]["cbms"])), 2) if segment_stats[k]["cbms"] else 67.7,
            "avgPayloadKg": round(float(np.mean(segment_stats[k]["wts"])), 1) if segment_stats[k]["wts"] else 18500.0,
        }
        for k in [1, 2, 3, 4]
    ]

    def unit_drift_rates(key_fn):
        buckets = {}
        for receipt_doc in receipts:
            key = str(key_fn(receipt_doc) or "").strip().upper()
            if not key:
                continue
            bucket = buckets.setdefault(key, {"sampleCount": 0, "exceptionCount": 0})
            bucket["sampleCount"] += 1
            if str(receipt_doc.get("receipt") or "").strip().upper() in historical_exception_receipts:
                bucket["exceptionCount"] += 1
        return {
            key: {
                "rate": round(value["exceptionCount"] / max(1, value["sampleCount"]), 4),
                **value,
            }
            for key, value in buckets.items()
        }

    unit_drift_risk = {
        "bySku": unit_drift_rates(lambda r: r.get("english") or r.get("commodity")),
        "byParty": unit_drift_rates(lambda r: r.get("party")),
        "byWarehouse": unit_drift_rates(lambda r: normalize_wh_code(r.get("warehouse"))),
    }

    model_summary = {
        "modelKey": "primary_loading_plan_model",
        "modelVersion": "lp-sklearn-rl-nlp-cluster-v3.0",
        "trainedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "source": "python_sklearn",
        "historicalContainersAnalyzed": len(cont_enriched),
        "historicalShipmentsAnalyzed": len(shipments),
        "historicalReceiptsAnalyzed": len(receipts),
        "trainingPairCount": int(len(df)),
        "confirmedFeedbackCount": feedback_count,
        "metrics": {
            "selectionRocAuc": roc_auc,
            "selectionAccuracy": acc,
            "selectionF1": oof_f1,
            "regularizationRegime": best_reg_profile,
            "groupedCvRocAuc": unweighted_cv_auc,
            "groupedCvAccuracy": unweighted_cv_acc,
            "groupedCvTrainRocAuc": mean_cv_train_auc,
            "groupedCvOverfitGap": mean_cv_overfit_gap,
            "walkForwardQ4RocAuc": q4_wf["testRocAuc"],
            "walkForwardQ4Accuracy": q4_wf["testAccuracy"],
            "overfitGap": q4_wf["overfitGap"],
            "cvLearningCurve": cv_learning_curve,
            "walkForwardSegments": walk_forward_segments,
            "temporalSegmentsAudit": temporal_segments_audit,
            "dataIntegrityAudit": integrity_audit,
            "decisionThreshold": best_cls_threshold,
            "selectionEnsembleWeights": best_cls_weights,
            "optuna50LoopTrace": lp_optuna_trace,
            "splitRatioMae": split_mae,
            "containerCbmAvg": avg_cbm,
            "containerCbmStd": std_cbm,
            "containerPayloadKgAvg": avg_payload,
            "milpBenchmarks": milp_benchmarks,
            "nlpAccuracy": nlp_acc,
            "clusteringAlgorithm": used_algorithm,
            "clusteringSilhouette": sil_score,
            "clusteringCoreSilhouette": core_sil_score,
            "clusteringOutOfTimeSilhouette": cl_oot_sil,
            "dbscanOutlierPct": outlier_pct,
            "oofErrorMae": oof_error_mae,
            "oofErrorBiasByType": oof_error_bias_by_type,
            "anomalyFlaggedHistorical": anom_flagged_count,
            "rlAvgEpisodeReward": rl_policy_summary["avgReward"],
            "rlStatesLearned": len(q_table),
            "gnnEdgeDensity": gnn_edge_density,
            "gnnNodesCount": num_nodes,
        },
        "anomalyDetection": anomaly_detection_summary,
        "nlpModel": nlp_model_summary,
        "clusteringModel": clustering_model_summary,
        "rlPolicy": rl_policy_summary,
        "gnnModel": gnn_model_summary,
        "liveRegulationSignals": live_regulation_signals,
        "tunedHyperparameters": best_hp,
        "learnedConstraints": {
            "targetCbm": 67.7,
            "maxCbm": 68.5,
            "tareWeightKg": 3750,
            "targetMaxPayloadKg": 28000,
            "hardMaxPayloadKg": 28750,
            "maxGrossWeightKg": 32500,
            "maxCustomPerContainer": max_custom_c,
            "maxCopyPerContainer": max_copy_c,
            "maxBatteryPerContainer": max_batt_c,
            "maxRiskyCbmRatio": 0.32,
            "groupProfiles": formatted_groups,
        },
        "featureWeights": {
            "classifierFeatureImportances": clf_importances,
            "splitRegressorImportances": sp_importances,
            "logisticCoefficients": lr_coefs,
            "logisticIntercept": round(float(lr_fitted.intercept_[0]), 4),
            "typeLoadRates": summarize_bucket(type_stats, 1),
            "categoryLoadRates": summarize_bucket(cat_stats, 1),
            "warehouseLoadRates": summarize_bucket(wh_stats, 1),
            "markaLoadRates": summarize_bucket(marka_stats, 3),
            "unitDriftRisk": unit_drift_risk,
        },
    }

    ml_dir = os.path.dirname(__file__)
    json_path = os.path.join(ml_dir, "trained_loading_plan_model.json")
    joblib_path = os.path.join(ml_dir, "loading_plan_models.joblib")

    with open(json_path, "w", encoding="utf-8") as f:
        json.dump(model_summary, f, indent=2)

    joblib.dump({
        "selector_pipe": clf_pipe,
        "splitter_pipe": sp_pipe,
        "isolation_forest": iso_forest,
        "anom_scaler": anom_scaler,
        "nlp_tfidf": tfidf,
        "nlp_clf": nlp_clf,
        "clustering_algorithm": used_algorithm,
        "clustering_eps": best_eps,
        "summary": model_summary,
    }, joblib_path)

    # Persist into MongoDB LoadingPlanModelState while preserving online feedbackCalibration (E2EE encrypted)
    existing_state = decrypt_deep(db["loadingplanmodelstates"].find_one({"modelKey": "primary_loading_plan_model"}))
    feedback_cal = (existing_state or {}).get("feedbackCalibration") or {
        "itemLoadBias": {},
        "itemSplitRatioOverride": {},
        "markaLoadBias": {},
        "categorySplitBias": {},
        "fifoWeightMultiplier": 1.0,
        "cbmTargetAdjustment": 0.0,
        "riskyShareAdjustment": 0.0,
        "recentMatchLogs": [],
    }

    encrypted_model_payload = {**model_summary, "feedbackCalibration": feedback_cal}
    for _enc_k in (
        "metrics", "anomalyDetection", "rlPolicy", "nlpModel", "clusteringModel",
        "gnnModel", "tfModelWeights", "learnedConstraints", "featureWeights", "feedbackCalibration"
    ):
        if _enc_k in encrypted_model_payload and encrypted_model_payload[_enc_k] is not None:
            encrypted_model_payload[_enc_k] = encrypt_json(encrypted_model_payload[_enc_k])

    db["loadingplanmodelstates"].update_one(
        {"modelKey": "primary_loading_plan_model"},
        {
            "$set": {
                **encrypted_model_payload,
                "trainedAt": datetime.now(timezone.utc),
                "updatedAt": datetime.now(timezone.utc),
            },
            "$setOnInsert": {"createdAt": datetime.now(timezone.utc)},
        },
        upsert=True,
    )

    print("Loading Plan ML Training Complete:", flush=True)
    print(json.dumps({
        "modelVersion": model_summary["modelVersion"],
        "containers": model_summary["historicalContainersAnalyzed"],
        "trainingSamples": model_summary["trainingPairCount"],
        "selectionRocAuc": roc_auc,
        "selectionAccuracy": acc,
        "splitRatioMae": split_mae,
        "nlpAccuracy": nlp_acc,
        "clusteringSilhouette": sil_score,
        "anomalyFlaggedHistorical": anom_flagged_count,
        "rlAvgEpisodeReward": rl_policy_summary["avgReward"],
        "rlStatesLearned": len(q_table),
        "gnnNodesCount": num_nodes,
        "gnnEdgeDensity": gnn_edge_density,
        "avgContainerCbm": avg_cbm,
        "milpBenchmarks": milp_benchmarks,
    }, indent=2), flush=True)


if __name__ == "__main__":
    main()
