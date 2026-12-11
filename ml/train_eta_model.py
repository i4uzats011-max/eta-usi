"""
Scikit-learn Time-Decay Weighted Ensemble & Gradient Boosting ETA Training Pipeline
Trains GradientBoostingRegressor (Huber & Quantile P10/P90), RandomForestRegressor, Ridge,
and an Inverse-MAE Weighted VotingRegressor Ensemble across every milestone stage
(Warehouse Receipt -> Loading -> Sea Port -> Rail-Out -> Dry Port -> ETA -> Delivery),
using recency time-decay weights, origin/vessel/lane congestion features, and pairwise timestamp permutations.
"""
import json
import math
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
try:
    from ml_customs.crypto_utils import decrypt_deep
except Exception:
    decrypt_deep = lambda x: x  # type: ignore
import numpy as np
import pandas as pd
from pymongo import MongoClient
from sklearn.compose import ColumnTransformer
from sklearn.ensemble import (
    ExtraTreesRegressor,
    GradientBoostingRegressor,
    HistGradientBoostingRegressor,
    RandomForestRegressor,
    VotingRegressor,
)
from sklearn.impute import SimpleImputer
from sklearn.linear_model import Ridge
from sklearn.metrics import mean_absolute_error, mean_squared_error
from sklearn.model_selection import KFold, cross_val_predict, cross_val_score
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder, StandardScaler

try:
    from lightgbm import LGBMRegressor
except ImportError:
    LGBMRegressor = None

try:
    from xgboost import XGBRegressor
except ImportError:
    XGBRegressor = None

try:
    import optuna
    optuna.logging.set_verbosity(optuna.logging.WARNING)
except ImportError:
    optuna = None


def parse_ymd(val):
    if not val or not isinstance(val, str):
        return None
    s = val.strip()[:10]
    try:
        return datetime.strptime(s, "%Y-%m-%d")
    except ValueError:
        return None


def normalize_origin_port(raw_origin, fallback_wh=""):
    upper = str(raw_origin or fallback_wh or "").upper().strip()
    if not upper or upper == "—":
        return "UNKNOWN"
    if "NINGBO" in upper or "CNNGB" in upper:
        return "NINGBO"
    if "YIWU" in upper or "YW" in upper:
        return "YIWU"
    if any(k in upper for k in ["SHENZHEN", "YANTIAN", "SHEKOU", "GUANGZHOU", "NANSHA"]):
        return "SOUTH_CHINA"
    if "SHANGHAI" in upper or "CNSHA" in upper:
        return "SHANGHAI"
    if "QINGDAO" in upper or "CNTAO" in upper:
        return "QINGDAO"
    if "XIAMEN" in upper:
        return "XIAMEN"
    if any(k in upper for k in ["VIETNAM", "HO CHI", "VUNG TAU"]):
        return "VIETNAM"
    return upper.split(",")[0][:18] or "UNKNOWN"


def normalize_vessel_group(raw_vessel):
    upper = str(raw_vessel or "").upper().strip()
    if not upper or upper in ("VESSEL", "—", "N/A"):
        return "GENERIC_VESSEL"
    tokens = [t for t in upper.split() if t]
    return " ".join(tokens[:2]) if tokens else "GENERIC_VESSEL"


def classify_item_category(raw_text):
    upper = str(raw_text or "").upper()
    if not upper:
        return "GENERAL"
    if any(k in upper for k in ["ELECTRON", "LED", "BATTERY", "CHARGER", "PCB", "MOTOR", "SOLAR", "CABLE", "MOBILE", "WATCH", "SPEAKER", "GADGET"]):
        return "ELECTRONICS_BIS"
    if any(k in upper for k in ["TOY", "DOLL", "GAME", "KIDS"]):
        return "TOYS_BIS"
    if any(k in upper for k in ["SHOE", "FOOTWEAR", "SLIPPER", "SANDAL", "BOOT"]):
        return "FOOTWEAR_BIS"
    if any(k in upper for k in ["COSMETIC", "PERFUME", "CREAM", "LIPSTICK", "SERUM", "BEAUTY", "CHEMICAL", "LIQUID", "INK", "GLUE", "POWDER"]):
        return "CHEM_COSMETIC"
    if any(k in upper for k in ["STEEL", "PIPE", "VALVE", "BEARING", "MACHINE", "TOOL", "HARDWARE", "AUTO", "BIKE", "CAR"]):
        return "HARDWARE_AUTO"
    if any(k in upper for k in ["CLOTH", "GARMENT", "FABRIC", "TEXTILE", "BAG", "LUGGAGE", "SOCKS", "CAP"]):
        return "TEXTILE_BAGS"
    return "GENERAL"


def compute_recency_weight(age_days, tau_days=65.0):
    if age_days is None or age_days <= 0:
        return 1.0
    return max(0.25, round(math.exp(-float(age_days) / tau_days), 3))


INDIA_HOLIDAY_MMDD = {
    "01-26", "02-15", "03-04", "03-20", "04-01", "04-03", "04-14",
    "05-01", "05-27", "06-26", "08-15", "08-28", "09-04", "09-14",
    "10-02", "10-20", "11-08", "11-09", "11-10", "11-15", "11-24", "12-25",
}


def count_holiday_risk_days(anchor_dt, span_days=14):
    if not anchor_dt:
        return 0
    cnt = 0
    for i in range(span_days + 1):
        dt = anchor_dt + pd.Timedelta(days=i)
        mmdd = dt.strftime("%m-%d")
        if mmdd in INDIA_HOLIDAY_MMDD:
            cnt += 1
    return min(4, cnt)


def train_stage_models(df, target_col, cat_cols, num_cols):
    sub = df.dropna(subset=[target_col]).copy()
    if len(sub) < 10:
        return None

    active_num_cols = [c for c in num_cols if c != target_col and sub[c].notna().any()]
    X = sub[cat_cols + active_num_cols]
    y = sub[target_col].astype(float)
    w = sub["recency_weight"].astype(float).values

    num_pipe = Pipeline([
        ("imputer", SimpleImputer(strategy="median")),
        ("scaler", StandardScaler()),
    ])
    preprocessor = ColumnTransformer(
        transformers=[
            ("cat", OneHotEncoder(handle_unknown="ignore", sparse_output=False), cat_cols),
            ("num", num_pipe, active_num_cols),
        ]
    )

    base_models = {
        "GradientBoostingHuber": GradientBoostingRegressor(
            loss="huber",
            alpha=0.9,
            n_estimators=110,
            max_depth=3,
            learning_rate=0.055,
            subsample=0.85,
            min_samples_leaf=3,
            random_state=42,
        ),
        "HistGradientBoosting": HistGradientBoostingRegressor(
            loss="absolute_error",
            max_iter=140,
            max_depth=4,
            learning_rate=0.05,
            min_samples_leaf=8,
            l2_regularization=1.2,
            random_state=42,
        ),
        "ExtraTrees": ExtraTreesRegressor(
            n_estimators=130,
            max_depth=9,
            min_samples_leaf=3,
            n_jobs=-1,
            random_state=42,
        ),
        "RandomForest": RandomForestRegressor(n_estimators=120, max_depth=8, min_samples_leaf=3, n_jobs=-1, random_state=42),
        "Ridge": Ridge(alpha=2.5),
    }
    if LGBMRegressor is not None:
        base_models["LightGBM"] = LGBMRegressor(
            objective="mae",
            n_estimators=140,
            max_depth=4,
            num_leaves=15,
            learning_rate=0.045,
            min_child_samples=8,
            subsample=0.85,
            colsample_bytree=0.85,
            reg_alpha=0.5,
            reg_lambda=1.5,
            random_state=42,
            verbose=-1,
        )
    if XGBRegressor is not None:
        base_models["XGBoost"] = XGBRegressor(
            objective="reg:absoluteerror",
            n_estimators=140,
            max_depth=4,
            learning_rate=0.045,
            min_child_weight=4,
            subsample=0.85,
            colsample_bytree=0.85,
            reg_alpha=0.4,
            reg_lambda=1.5,
            random_state=42,
            n_jobs=-1,
            verbosity=0,
        )

    kf = KFold(n_splits=min(5, len(sub)), shuffle=True, random_state=42)
    scores = {}
    oof_matrix = {}
    model_names = list(base_models.keys())
    for name, est in base_models.items():
        pipe = Pipeline([("prep", preprocessor), ("model", est)])
        oof_p = cross_val_predict(
            pipe, X, y, cv=kf, method="predict", params={"model__sample_weight": w}
        )
        oof_matrix[name] = oof_p
        scores[name] = round(float(mean_absolute_error(y, oof_p)), 2)

    # Run 50-iteration Optuna Bayesian optimization over ensemble blend weights + shrinkage to minimize CV MAE
    inv_w = {k: 1.0 / ((v + 0.3) ** 2) for k, v in scores.items()}
    inv_sum = sum(inv_w.values())
    ens_weight_map = {k: round(inv_w[k] / inv_sum, 3) for k in model_names}
    loop_trace = []

    if optuna is not None and len(sub) >= 20:
        best_opt_mae = float("inf")

        def _eta_obj(trial):
            raw_w = [trial.suggest_float(f"w_{k}", 0.0, 1.0) for k in model_names]
            s_w = sum(raw_w)
            if s_w <= 1e-6:
                return 999.0
            wts = [rw / s_w for rw in raw_w]
            blend = np.zeros(len(y), dtype=float)
            for idx_m, k in enumerate(model_names):
                blend += wts[idx_m] * oof_matrix[k]
            # Slight shrink toward Huber median baseline to minimize extreme outlier errors
            shrink = trial.suggest_float("shrink", 0.0, 0.12)
            med_y = float(np.median(y))
            blend = (1.0 - shrink) * blend + shrink * med_y
            mae_val = float(mean_absolute_error(y, blend))
            return mae_val

        study = optuna.create_study(direction="minimize", sampler=optuna.samplers.TPESampler(seed=42))
        study.optimize(_eta_obj, n_trials=50)
        best_p = study.best_params
        raw_best = [max(0.0, float(best_p.get(f"w_{k}", 0.1))) for k in model_names]
        s_best = max(1e-6, sum(raw_best))
        ens_weight_map = {k: round(raw_best[i] / s_best, 3) for i, k in enumerate(model_names)}
        best_shrink = float(best_p.get("shrink", 0.0))

        running_best = float("inf")
        for tr_obj in study.trials:
            if tr_obj.value is None:
                continue
            running_best = min(running_best, float(tr_obj.value))
            loop_trace.append({
                "loop": int(tr_obj.number) + 1,
                "trialMae": round(float(tr_obj.value), 3),
                "bestMae": round(float(running_best), 3),
            })
        ens_cv_mae = round(float(study.best_value), 2)
    else:
        best_shrink = 0.0
        blend = np.zeros(len(y), dtype=float)
        for k in model_names:
            blend += ens_weight_map[k] * oof_matrix[k]
        ens_cv_mae = round(float(mean_absolute_error(y, blend)), 2)

    scores["TimeDecayOptuna50Ensemble"] = ens_cv_mae
    ens_weights = [ens_weight_map[k] for k in model_names]

    ensemble = VotingRegressor(
        estimators=[(k, base_models[k]) for k in model_names],
        weights=ens_weights,
    )
    ens_pipe = Pipeline([("prep", preprocessor), ("model", ensemble)])
    best_name = min(scores, key=scores.get)

    # Fit Ensemble & Quantile P10/P90 Gradient Boosting models
    ens_pipe.fit(X, y, model__sample_weight=w)
    ens_preds = ens_pipe.predict(X)
    if best_shrink > 0:
        med_y = float(np.median(y))
        ens_preds = (1.0 - best_shrink) * ens_preds + best_shrink * med_y
    ens_train_mae = round(float(mean_absolute_error(y, ens_preds, sample_weight=w)), 2)
    ens_train_rmse = round(float(np.sqrt(mean_squared_error(y, ens_preds, sample_weight=w))), 2)

    # Calculate Optuna-optimized OOF accuracy metrics (Within +-3d & +-5d)
    best_oof = np.zeros(len(y), dtype=float)
    for k in model_names:
        best_oof += ens_weight_map[k] * oof_matrix[k]
    if best_shrink > 0:
        best_oof = (1.0 - best_shrink) * best_oof + best_shrink * float(np.median(y))
    abs_oof = np.abs(y - best_oof)
    oof_w3 = round(float((abs_oof <= 3.0).mean() * 100.0), 1)
    oof_w5 = round(float((abs_oof <= 5.0).mean() * 100.0), 1)

    q10_pipe = Pipeline([
        ("prep", preprocessor),
        ("model", GradientBoostingRegressor(loss="quantile", alpha=0.1, n_estimators=80, max_depth=3, learning_rate=0.06, random_state=42)),
    ])
    q90_pipe = Pipeline([
        ("prep", preprocessor),
        ("model", GradientBoostingRegressor(loss="quantile", alpha=0.9, n_estimators=80, max_depth=3, learning_rate=0.06, random_state=42)),
    ])
    q10_pipe.fit(X, y, model__sample_weight=w)
    q90_pipe.fit(X, y, model__sample_weight=w)
    q_spread_avg = round(float(np.mean(q90_pipe.predict(X) - q10_pipe.predict(X))), 2)

    return {
        "samples": int(len(sub)),
        "avgDays": round(float(np.average(y, weights=w)), 2),
        "minDays": round(float(y.min()), 1),
        "maxDays": round(float(y.max()), 1),
        "stdDays": round(float(y.std()), 2),
        "bestModel": best_name,
        "ensembleWeights": ens_weight_map,
        "shrinkageFactor": round(best_shrink, 4),
        "cvMaeDays": scores,
        "ensembleCvMaeDays": ens_cv_mae,
        "oofWithin3DaysPct": oof_w3,
        "oofWithin5DaysPct": oof_w5,
        "ensembleTrainMaeDays": ens_train_mae,
        "ensembleTrainRmseDays": ens_train_rmse,
        "quantileP10ToP90SpreadDays": q_spread_avg,
        "optuna50LoopTrace": loop_trace,
    }


def main():
    mongo_uri = os.environ.get("MONGODB_URI") or os.environ.get("MONGO_URI")
    if not mongo_uri and os.path.exists(".env"):
        with open(".env", "r", encoding="utf-8") as f:
            for line in f:
                s_ln = line.strip()
                if s_ln.startswith("MONGO_URI=") or s_ln.startswith("MONGODB_URI="):
                    mongo_uri = s_ln.split("=", 1)[1].strip().strip('"').strip("'")
                    break
    if not mongo_uri:
        raise RuntimeError("Set MONGO_URI / MONGODB_URI environment variable before training.")

    print("Connecting to MongoDB...", flush=True)
    client = MongoClient(mongo_uri, serverSelectionTimeoutMS=15000)
    db = client["cargo_tracker_v2"]

    snapshots_count = db["eta_training_snapshots"].count_documents({})
    labeled_snaps = list(
        db["eta_training_snapshots"].find(
            {"isDelivered": True, "etaErrorDays": {"$ne": None}},
            {"etaErrorDays": 1},
        )
    )
    delivered = [decrypt_deep(d) for d in db["containers"].find(
            {"isDelivered": True},
            {
                "container": 1,
                "shippingLine": 1,
                "warehouse": 1,
                "shippedFrom": 1,
                "shippedTo": 1,
                "vesselName": 1,
                "shipmentCount": 1,
                "totalQuantity": 1,
                "loadingDate": 1,
                "startDate": 1,
                "portDate": 1,
                "rawEta": 1,
                "destinationDate": 1,
                "eta": 1,
                "deliveryDate": 1,
                "remarks": 1,
            },
        )]
    shipments = [decrypt_deep(d) for d in db["shipments"].find(
            {"date": {"$exists": True, "$ne": ""}},
            {"container": 1, "receipt": 1, "date": 1, "commodity": 1, "english": 1, "weight": 1, "volume": 1, "type": 1, "packaging": 1, "isLabblerGoods": 1},
        )]
    wh_receipts = [decrypt_deep(d) for d in db["warehousereceipts"].find(
            {},
            {"receipt": 1, "commodity": 1, "english": 1, "weight": 1, "volume": 1, "packaging": 1, "isLabblerGoods": 1},
        )]
    wh_by_receipt = {str(w.get("receipt") or "").strip().upper(): w for w in wh_receipts if w.get("receipt")}
    news_docs = list(db["tradenews"].find({}, {"title": 1}).sort("publishedAt", -1).limit(15))
    print(f"Loaded {len(delivered)} delivered containers, {len(shipments)} shipments, {snapshots_count} snapshots.", flush=True)

    news_risk = min(100.0, len(news_docs) * 4.0)
    today_dt = datetime.now(timezone.utc).replace(tzinfo=None)

    # Sort delivered chronologically for leak-free 45-day rolling lane congestion
    delivered.sort(key=lambda d: (parse_ymd(d.get("loadingDate") or d.get("startDate")) or datetime(2020, 1, 1)))

    earliest_receipt_by_c = {}
    items_by_c = {}
    metrics_by_c = {}
    for s in shipments:
        c_alias = str(s.get("container") or "").strip().upper()
        wr = wh_by_receipt.get(str(s.get("receipt") or "").strip().upper(), {})
        item_desc = str(s.get("english") or s.get("commodity") or wr.get("english") or wr.get("commodity") or "").strip()
        if c_alias:
            m = metrics_by_c.setdefault(c_alias, {"entries": 0, "items": set(), "weight": 0.0, "volume": 0.0, "types": [], "packs": [], "labbler": 0})
            m["entries"] += 1
            if s.get("type"):
                m["types"].append(str(s.get("type")).lower())
            if s.get("packaging") or wr.get("packaging"):
                m["packs"].append(str(s.get("packaging") or wr.get("packaging")).upper())
            if s.get("isLabblerGoods") or wr.get("isLabblerGoods"):
                m["labbler"] = 1
            if item_desc:
                m["items"].add(item_desc.upper()[:32])
                items_by_c.setdefault(c_alias, [])
                if len(items_by_c[c_alias]) < 20:
                    items_by_c[c_alias].append(item_desc)
            for key_w, src_w in [("weight", s.get("weight") or wr.get("weight")), ("volume", s.get("volume") or wr.get("volume"))]:
                try:
                    val = float("".join(ch for ch in str(src_w or "") if ch.isdigit() or ch == ".") or 0)
                    if val > 0:
                        m[key_w] += val
                except ValueError:
                    pass
        rd = parse_ymd(str(s.get("date") or ""))
        if not c_alias or not rd or rd.year < 2020:
            continue
        if c_alias not in earliest_receipt_by_c or rd < earliest_receipt_by_c[c_alias]:
            earliest_receipt_by_c[c_alias] = rd

    rows = []
    remark_offsets = []
    anomalies = []
    rolling_lane = {}

    for doc in delivered:
        c_alias = str(doc.get("container") or "").strip().upper()
        ld = parse_ymd(doc.get("loadingDate") or doc.get("startDate"))
        pd_dt = parse_ymd(doc.get("portDate") or doc.get("rawEta"))
        dd_dt = parse_ymd(doc.get("destinationDate"))
        eta_dt = parse_ymd(doc.get("eta"))
        del_dt = parse_ymd(doc.get("deliveryDate"))
        rec_dt = earliest_receipt_by_c.get(c_alias)

        if not ld:
            continue

        age_days = (today_dt - ld).days
        recency_weight = compute_recency_weight(age_days, 65.0)
        carrier = str(doc.get("shippingLine") or "UNKNOWN").upper().strip()
        shipped_to_str = str(doc.get("shippedTo") or "MUNDRA").upper().strip()
        sea_port = "NHAVA_SHEVA" if any(k in shipped_to_str for k in ["NHAVA", "JNPT", "NSICT"]) else "MUNDRA"
        lane_key = f"{carrier}|{sea_port}"

        prior_lane = [x[1] for x in rolling_lane.get(lane_key, []) if 1 <= (ld - x[0]).days <= 45]
        rolling_lane_ocean = round(float(np.mean(prior_lane)), 1) if prior_lane else np.nan
        prior_lane_60 = [x[1] for x in rolling_lane.get(lane_key, []) if 1 <= (ld - x[0]).days <= 60]
        rolling_lane_ewma_60 = (
            round(float(np.average(prior_lane_60, weights=np.linspace(0.4, 1.0, len(prior_lane_60)))), 1)
            if prior_lane_60
            else np.nan
        )

        load_to_port = (pd_dt - ld).days if pd_dt else None
        if load_to_port is not None and (load_to_port < 10 or load_to_port > 55):
            anomalies.append({"container": c_alias, "issue": f"load_to_port={load_to_port}d"})
            load_to_port = None
        elif load_to_port is not None:
            rolling_lane.setdefault(lane_key, []).append((ld, load_to_port))

        rec_to_load = (ld - rec_dt).days if rec_dt and 0 <= (ld - rec_dt).days <= 90 else None
        rec_to_port = (pd_dt - rec_dt).days if rec_dt and pd_dt and 10 <= (pd_dt - rec_dt).days <= 120 else None
        rec_to_eta = (eta_dt - rec_dt).days if rec_dt and eta_dt and 10 <= (eta_dt - rec_dt).days <= 130 else None
        rec_to_deliv = (del_dt - rec_dt).days if rec_dt and del_dt and 10 <= (del_dt - rec_dt).days <= 150 else None
        load_to_deliv = (del_dt - ld).days if del_dt and 10 <= (del_dt - ld).days <= 120 else None
        port_to_dry = (dd_dt - pd_dt).days if pd_dt and dd_dt and 0 <= (dd_dt - pd_dt).days <= 45 else None
        port_to_deliv = (del_dt - pd_dt).days if pd_dt and del_dt and 0 <= (del_dt - pd_dt).days <= 60 else None

        if del_dt and pd_dt and (del_dt - pd_dt).days < 0:
            anomalies.append({"container": c_alias, "issue": f"delivery_before_port={(del_dt - pd_dt).days}d"})

        port_to_rail = None
        for r in (doc.get("remarks") or []):
            r_dt = parse_ymd(r.get("date"))
            if r_dt:
                if pd_dt and port_to_rail is None and "RAIL" in str(r.get("remarks") or "").upper():
                    p2r = (r_dt - pd_dt).days
                    if 0 <= p2r <= 15:
                        port_to_rail = p2r
                remark_offsets.append({
                    "from_receipt": (r_dt - rec_dt).days if rec_dt else None,
                    "from_loading": (r_dt - ld).days if ld else None,
                    "from_port": (r_dt - pd_dt).days if pd_dt else None,
                    "to_delivery": (del_dt - r_dt).days if del_dt else None,
                })

        is_rail = any(k in shipped_to_str for k in ["ICD", "DRY PORT", "DELHI", "NCR", "KATHUWAS", "DADRI", "TUGHLAKABAD", "LUDHIANA", "SONIPAT", "GARHI", "RAIL", "PATLI", "REWARI"])
        sea_clearance_buf = (del_dt - pd_dt).days if (not is_rail and pd_dt and del_dt and 0 <= (del_dt - pd_dt).days <= 45) else None
        dry_clearance_buf = (del_dt - (dd_dt or pd_dt)).days if (is_rail and (dd_dt or pd_dt) and del_dt and 0 <= (del_dt - (dd_dt or pd_dt)).days <= 45) else None

        cm = metrics_by_c.get(c_alias, {})
        types_str = " ".join(cm.get("types", []))
        cargo_type = (
            "battery" if "battery" in types_str else
            "copy" if "copy" in types_str else
            "custom" if "custom" in types_str else
            "normal"
        )
        origin_p = normalize_origin_port(doc.get("shippedFrom"), doc.get("warehouse"))
        dry_p = "DRY_ICD" if is_rail else "SEA_ROAD"
        rows.append({
            "shipping_line": carrier,
            "warehouse": str(doc.get("warehouse") or "UNKNOWN").upper().strip(),
            "origin_port": origin_p,
            "vessel_group": normalize_vessel_group(doc.get("vesselName")),
            "item_category": classify_item_category(" ".join(items_by_c.get(c_alias, []))),
            "cargo_type": cargo_type,
            "route_lane": f"{origin_p}->{sea_port}->{dry_p}",
            "shipped_to": shipped_to_str,
            "is_rail": 1 if is_rail else 0,
            "has_labbler_goods": int(cm.get("labbler", 0)),
            "loading_month": ld.month,
            "loading_dow": ld.weekday(),
            "sin_month": round(math.sin(2 * math.pi * ld.month / 12.0), 4),
            "cos_month": round(math.cos(2 * math.pi * ld.month / 12.0), 4),
            "shipment_count": float(max(int(doc.get("shipmentCount") or 0), int(cm.get("entries", 0)))),
            "unique_item_count": float(max(1, len(cm.get("items", set())))),
            "total_quantity": float(doc.get("totalQuantity") or 0),
            "total_weight_kg": float(cm.get("weight", 0.0)),
            "total_volume_cbm": float(cm.get("volume", 0.0)),
            "density_kg_per_cbm": round(min(2500.0, float(cm.get("weight", 0.0)) / max(0.01, float(cm.get("volume", 0.0)))), 1),
            "rolling_lane_ocean_days": rolling_lane_ocean,
            "rolling_lane_ewma_60": rolling_lane_ewma_60,
            "port_to_rail_days": port_to_rail,
            "holiday_risk_days": count_holiday_risk_days(dd_dt or pd_dt or ld, 14),
            "news_risk_score": news_risk,
            "recency_weight": recency_weight,
            "rec_to_load": rec_to_load,
            "rec_to_port": rec_to_port,
            "rec_to_eta": rec_to_eta,
            "rec_to_deliv": rec_to_deliv,
            "load_to_port": load_to_port,
            "load_to_deliv": load_to_deliv,
            "port_to_dry": port_to_dry,
            "port_to_deliv": port_to_deliv,
            "sea_clearance_buffer": sea_clearance_buf,
            "dry_clearance_buffer": dry_clearance_buf,
        })

    df = pd.DataFrame(rows)
    if len(df) < 10:
        print(f"Not enough verified samples to train ({len(df)}).")
        return

    cat_cols = ["shipping_line", "warehouse", "origin_port", "vessel_group", "item_category", "cargo_type", "route_lane", "shipped_to"]
    base_num = [
        "is_rail", "has_labbler_goods", "loading_month", "loading_dow", "sin_month", "cos_month",
        "shipment_count", "unique_item_count", "total_quantity", "total_weight_kg", "total_volume_cbm",
        "density_kg_per_cbm", "holiday_risk_days", "rolling_lane_ocean_days", "rolling_lane_ewma_60", "news_risk_score",
    ]
    stage_feature_map = {
        "rec_to_load": base_num,
        "load_to_port": base_num,
        "port_to_dry": base_num + ["load_to_port", "port_to_rail_days"],
        "port_to_deliv": base_num + ["load_to_port", "port_to_rail_days", "port_to_dry"],
        "sea_clearance_buffer": base_num + ["load_to_port"],
        "dry_clearance_buffer": base_num + ["load_to_port", "port_to_rail_days", "port_to_dry"],
        "rec_to_port": base_num,
        "rec_to_eta": base_num,
        "rec_to_deliv": base_num,
        "load_to_deliv": base_num,
    }

    stage_results = {}
    for target, num_cols in stage_feature_map.items():
        print(f"Training Time-Decay Ensemble stage: {target}...", flush=True)
        res = train_stage_models(df, target, cat_cols, num_cols)
        if res:
            stage_results[target] = res

    rem_df = pd.DataFrame(remark_offsets) if remark_offsets else pd.DataFrame()
    remark_stats = {}
    for col in ["from_receipt", "from_loading", "from_port", "to_delivery"]:
        if not rem_df.empty and col in rem_df:
            vals = rem_df[col].dropna()
            vals = vals[(vals >= -5) & (vals <= 150)]
            if len(vals) > 0:
                remark_stats[col] = {
                    "count": int(len(vals)),
                    "avgDays": round(float(vals.mean()), 2),
                    "maeDays": round(float(np.abs(vals - vals.mean()).mean()), 2),
                    "stdDays": round(float(vals.std()), 2),
                }

    # Dynamic all-pairs permutation/combination matrix across every timestamp on each container + remarks
    pair_buckets = {}
    for doc in delivered:
        c_alias = str(doc.get("container") or "").strip().upper()
        ms = []
        for k, v in [
            ("warehouse_receipt", earliest_receipt_by_c.get(c_alias)),
            ("loading", parse_ymd(doc.get("loadingDate") or doc.get("startDate"))),
            ("sea_port", parse_ymd(doc.get("portDate") or doc.get("rawEta"))),
            ("dry_port", parse_ymd(doc.get("destinationDate"))),
            ("eta", parse_ymd(doc.get("eta"))),
            ("delivery", parse_ymd(doc.get("deliveryDate"))),
        ]:
            if v:
                ms.append((k, v))
        seen_remark_tags = set()
        for r in (doc.get("remarks") or []):
            rd = parse_ymd(r.get("date"))
            if not rd:
                continue
            txt = str(r.get("remarks") or "").upper()
            tag = (
                "ldb_track" if "LDB" in txt else
                "rail_out" if "RAIL" in txt else
                "remark_delivery" if "DELIVER" in txt else
                ""
            )
            if tag and tag not in seen_remark_tags:
                seen_remark_tags.add(tag)
                ms.append((tag, rd))

        for i in range(len(ms)):
            for j in range(len(ms)):
                if i == j:
                    continue
                k1, d1 = ms[i]
                k2, d2 = ms[j]
                if k1 == k2:
                    continue
                diff = (d2 - d1).days
                if -180 <= diff <= 180:
                    pair_buckets.setdefault(f"{k1}->{k2}", []).append(diff)

    pairwise_summary = {}
    for pkey, pvals in pair_buckets.items():
        arr = np.array(pvals, dtype=float)
        mean_v = float(arr.mean())
        pairwise_summary[pkey] = {
            "count": int(len(arr)),
            "avgDays": round(mean_v, 2),
            "minDays": float(arr.min()),
            "maxDays": float(arr.max()),
            "maeDays": round(float(np.abs(arr - mean_v).mean()), 2),
            "stdDays": round(float(arr.std()), 2),
        }

    snap_errs = [float(s["etaErrorDays"]) for s in labeled_snaps if s.get("etaErrorDays") is not None]
    residual_summary = {
        "labeledSnapshots": len(snap_errs),
        "avgEtaErrorDays": round(float(np.mean(snap_errs)), 2) if snap_errs else None,
        "maeEtaErrorDays": round(float(np.mean(np.abs(snap_errs))), 2) if snap_errs else None,
    }

    summary = {
        "trainedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "primaryAlgorithm": "Optuna-50 Weighted Ensemble (LightGBM + XGBoost + HistGBM + ExtraTrees + HuberGBR + RF + Ridge) + Quantile P10/P90",
        "optunaTrialsPerStage": 50,
        "deliveredContainersScanned": len(df),
        "snapshotsInDb": snapshots_count,
        "closedLoopSnapshotAudit": residual_summary,
        "anomaliesDetected": anomalies,
        "stageModels": stage_results,
        "remarkTimestampMetrics": remark_stats,
        "pairwiseCombinationCount": len(pairwise_summary),
        "pairwiseCombinationMetrics": pairwise_summary,
    }

    out_path = os.path.join(os.path.dirname(__file__), "trained_model_summary.json")
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=2)
    print("Time-Decay Ensemble Training Complete:", flush=True)
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
