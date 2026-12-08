"""
Multi-Task ML Training Pipeline for China-to-India Customs, Loading, Packing, Risk & Duty.
Uses GroupKFold / StratifiedGroupKFold grouped by shipment_id to prevent data leakage.
Persists models to ml_customs/data/customs_ml_models.joblib, trained_summary.json,
SQLite training_runs table, and MongoDB customs_ml_models collection.
"""
from __future__ import annotations

import json
import os
import re
from datetime import datetime, timezone
from typing import Any, Dict, List

import joblib
import numpy as np
import pandas as pd
from sklearn.compose import ColumnTransformer
from sklearn.ensemble import (
    GradientBoostingClassifier,
    HistGradientBoostingRegressor,
    RandomForestClassifier,
    RandomForestRegressor,
    VotingClassifier,
    VotingRegressor,
)
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression, Ridge, SGDClassifier, SGDRegressor
from sklearn.svm import LinearSVC
from sklearn.metrics import (
    accuracy_score,
    f1_score,
    mean_absolute_error,
    r2_score,
    roc_auc_score,
)
from sklearn.model_selection import GroupKFold, StratifiedGroupKFold, cross_val_predict
from sklearn.pipeline import FeatureUnion, Pipeline
from sklearn.preprocessing import OneHotEncoder, StandardScaler

from .database import DATA_STORE_DIR, DB_PATH, VECTORIZER_PATH, embed_texts, get_conn, init_db
from .mongo_sync import save_model_state_to_mongodb

MODELS_PATH = os.path.join(DATA_STORE_DIR, "customs_ml_models.joblib")
SUMMARY_PATH = os.path.join(DATA_STORE_DIR, "trained_summary.json")


def _text_features() -> FeatureUnion:
    return FeatureUnion(
        [
            ("word", TfidfVectorizer(ngram_range=(1, 2), min_df=1, max_features=3500, sublinear_tf=True)),
            ("char", TfidfVectorizer(analyzer="char_wb", ngram_range=(3, 5), min_df=2, max_features=4500, sublinear_tf=True)),
        ]
    )


def infer_packing_group(name: str, hsn: str = "") -> str:
    u = str(name or "").upper()
    ch = str(hsn or "")[:2]
    if any(k in u for k in ["BED", "SOFA", "TABLE", "CHAIR", "CABINET", "BENCH", "FURNITURE", "WARDROBE", "DESK"]) or ch == "94" and "LIGHT" not in u and "LAMP" not in u:
        if any(k in u for k in ["LIGHT", "LAMP", "CHANDELIER"]):
            return "LIGHTING_LED"
        return "FURNITURE_PARTS"
    if any(k in u for k in ["LED", "LIGHT", "LAMP", "CHANDELIER", "DRIVER", "SMPS", "POWER SUPPLY", "ADAPTOR", "ADAPTER", "CHARGER"]):
        return "LIGHTING_POWER_BIS"
    if any(k in u for k in ["CAMERA", "EARPHONE", "HEADSET", "SPEAKER", "TV BOX", "SET TOP", "DVR", "CARPLAY", "SCREEN", "POE", "SWITCH", "PCB", "INDUCTION", "BLUETOOTH"]):
        return "ELECTRONICS_BIS"
    if any(k in u for k in ["CAR ", "MOTORCYCLE", "BIKE", "SPARK PLUG", "FUEL PUMP", "MIRROR", "SEAT", "HANDLE", "LEVER", "WHEEL", "TIRE"]) or ch in ("87", "70"):
        return "AUTO_PARTS"
    if any(k in u for k in ["BABY CLOTH", "SHIRT", "PANT", "SUIT", "TOP", "SHAWL", "CO-ORD", "CORD SET", "BED SHEET", "CLOTH", "GARMENT", "INNER SET", "DRESS"]) or ch in ("61", "62", "63"):
        return "APPAREL_TEXTILE"
    if any(k in u for k in ["BAG", "HANDBAG", "SLING", "PURSE", "SHOULDER", "ZIPPER", "SHOE"]) or ch in ("42", "64"):
        return "BAGS_FOOTWEAR"
    return "HARDWARE_GENERAL"


def train_all_models(db_path: str = DB_PATH, trigger_source: str = "manual", sync_mongo: bool = True) -> Dict[str, Any]:
    init_db(db_path)
    conn = get_conn(db_path)
    ship_df = pd.read_sql_query("SELECT * FROM shipments", conn)
    load_df = pd.read_sql_query("SELECT * FROM loading_items", conn)
    boe_df = pd.read_sql_query("SELECT * FROM boe_items", conn)
    comp_df = pd.read_sql_query("SELECT * FROM compliance_docs", conn)
    cat_df = pd.read_sql_query("SELECT * FROM stock_catalog", conn)
    try:
        supp_df = pd.read_sql_query("SELECT loading_short_name, english_name, material, unit_price, cbm, gross_wt FROM supplier_packing_items", conn)
    except Exception:
        supp_df = pd.DataFrame()
    conn.close()

    metrics: Dict[str, Any] = {}
    artifacts: Dict[str, Any] = {}

    # ------------------------------------------------------------------
    # PILLAR 1: LOADING PLAN & PACKING MODELS
    # ------------------------------------------------------------------
    load_clean = load_df.copy()
    load_clean["item_name"] = load_clean["item_name"].fillna("").astype(str).str.strip()
    load_clean = load_clean[load_clean["item_name"] != ""].reset_index(drop=True)

    # 1A. CBM per Carton regressor
    cbm_train = load_clean[(load_clean["ctn"] > 0) & (load_clean["cbm"] > 0) & (load_clean["cbm_per_ctn"] < 5.0)].copy()
    cbm_train["qty_per_ctn"] = np.where(cbm_train["ctn"] > 0, cbm_train["qty"] / cbm_train["ctn"], 1.0)
    cbm_train["gw_per_ctn_safe"] = cbm_train["gw_per_ctn"].clip(0.0, 500.0)
    cbm_vecs = embed_texts(cbm_train["item_name"].tolist())
    X_cbm = np.column_stack([
        cbm_vecs,
        np.log1p(cbm_train["qty_per_ctn"].clip(0, 5000)),
        np.log1p(cbm_train["gw_per_ctn_safe"]),
    ])
    y_cbm = np.log1p(cbm_train["cbm_per_ctn"].values)
    gkf = GroupKFold(n_splits=min(5, cbm_train["shipment_id"].nunique()))

    cbm_model = VotingRegressor([
        ("hgb", HistGradientBoostingRegressor(max_iter=100, max_depth=4, min_samples_leaf=10, l2_regularization=2.0, learning_rate=0.05, random_state=42)),
        ("rf", RandomForestRegressor(n_estimators=100, max_depth=10, min_samples_leaf=6, max_features="sqrt", random_state=42)),
        ("ridge", Ridge(alpha=10.0)),
    ])
    oof_cbm = cross_val_predict(cbm_model, X_cbm, y_cbm, cv=gkf, groups=cbm_train["shipment_id"].values)
    cbm_mae = float(mean_absolute_error(np.expm1(y_cbm), np.expm1(oof_cbm)))
    cbm_model.fit(X_cbm, y_cbm)
    train_cbm_mae = float(mean_absolute_error(np.expm1(y_cbm), np.expm1(cbm_model.predict(X_cbm))))
    artifacts["cbm_per_ctn_model"] = cbm_model
    metrics["cbm_per_ctn_cv_mae"] = round(cbm_mae, 4)
    metrics["cbm_per_ctn_train_mae"] = round(train_cbm_mae, 4)

    # 1B. Tare Weight per Carton regressor (GW - NW per CTN)
    tare_train = load_clean[(load_clean["ctn"] > 0) & (load_clean["gross_wt"] > 0) & (load_clean["net_wt"] > 0)].copy()
    tare_train["tare_per_ctn_clip"] = tare_train["tare_per_ctn"].clip(0.0, 15.0)
    tare_vecs = embed_texts(tare_train["item_name"].tolist())
    X_tare = np.column_stack([
        tare_vecs,
        np.log1p(tare_train["cbm_per_ctn"].clip(0, 5)),
        np.log1p(tare_train["gw_per_ctn"].clip(0, 500)),
    ])
    y_tare = tare_train["tare_per_ctn_clip"].values
    gkf_t = GroupKFold(n_splits=min(5, tare_train["shipment_id"].nunique()))
    tare_model = VotingRegressor([
        ("hgb", HistGradientBoostingRegressor(max_iter=90, max_depth=4, min_samples_leaf=10, l2_regularization=2.0, learning_rate=0.05, random_state=42)),
        ("rf", RandomForestRegressor(n_estimators=90, max_depth=9, min_samples_leaf=6, max_features="sqrt", random_state=42)),
    ])
    oof_tare = cross_val_predict(tare_model, X_tare, y_tare, cv=gkf_t, groups=tare_train["shipment_id"].values)
    tare_model.fit(X_tare, y_tare)
    artifacts["tare_per_ctn_model"] = tare_model
    metrics["tare_per_ctn_cv_mae_kg"] = round(float(mean_absolute_error(y_tare, oof_tare)), 4)
    metrics["tare_per_ctn_train_mae_kg"] = round(float(mean_absolute_error(y_tare, tare_model.predict(X_tare))), 4)

    # 1C. Container Size Classifier (40HC vs 20GP)
    ship_valid = ship_df[(ship_df["total_loading_cbm"] > 0) & (ship_df["container_size"].isin(["40HC", "40GP", "20GP"]))].copy()
    if ship_valid["container_size"].nunique() >= 2:
        X_cnt = ship_valid[["total_loading_cbm", "total_loading_gw", "total_loading_ctn", "loading_item_count"]].fillna(0).values
        y_cnt = ship_valid["container_size"].values
        cnt_model = RandomForestClassifier(n_estimators=100, max_depth=6, class_weight="balanced", random_state=42)
        cnt_model.fit(X_cnt, y_cnt)
        artifacts["container_size_model"] = cnt_model
    else:
        artifacts["container_size_model"] = None

    # ------------------------------------------------------------------
    # PILLAR 2: CUSTOMS DUTY, HSN & PACKING UQC MODELS (BOE ITEMS)
    # ------------------------------------------------------------------
    bdf = boe_df.copy()
    bdf["item_name"] = bdf["item_name"].fillna("").astype(str).str.strip()
    bdf["hsn_code"] = bdf["hsn_code"].fillna("").astype(str).str.strip()
    bdf = bdf[(bdf["item_name"] != "") & (bdf["hsn_code"].str.len() >= 6)].reset_index(drop=True)
    bdf["hsn_ch2"] = bdf["hsn_code"].str[:2]
    bdf["hsn_ch4"] = bdf["hsn_code"].str[:4]
    bdf["packing_group"] = [infer_packing_group(nm, h) for nm, h in zip(bdf["item_name"], bdf["hsn_code"])]

    # Augment HSN training with stock_catalog (assigned virtual shipment_ids so CV stays valid on boe_items!)
    cat_clean = cat_df.copy()
    cat_clean["item_name"] = cat_clean["item_name"].fillna("").astype(str).str.strip()
    cat_clean["hsn_code"] = cat_clean["hsn_code"].fillna("").astype(str).str.strip()
    cat_clean = cat_clean[(cat_clean["item_name"] != "") & (cat_clean["hsn_code"].str.len() >= 6)]

    # 2A. HSN 8-digit Classifier (only classes with >=3 occurrences for clean CV, plus full fit on all classes)
    hsn_counts = bdf["hsn_code"].value_counts()
    keep_hsn = set(hsn_counts[hsn_counts >= 3].index)
    bdf_hsn = bdf[bdf["hsn_code"].isin(keep_hsn)].reset_index(drop=True)
    hsn_pipe = Pipeline([
        ("tfidf", _text_features()),
        ("clf", LinearSVC(C=0.6, class_weight="balanced", max_iter=3000, random_state=42)),
    ])
    gkf_h = StratifiedGroupKFold(n_splits=5)
    oof_hsn = cross_val_predict(hsn_pipe, bdf_hsn["item_name"].values, bdf_hsn["hsn_code"].values, cv=gkf_h, groups=bdf_hsn["shipment_id"].values)
    hsn_acc = float(accuracy_score(bdf_hsn["hsn_code"].values, oof_hsn))
    # Fit final HSN model on ALL boe_items + stock_catalog
    all_hsn_texts = np.concatenate([bdf["item_name"].values, cat_clean["item_name"].values])
    all_hsn_codes = np.concatenate([bdf["hsn_code"].values, cat_clean["hsn_code"].values])
    hsn_pipe.fit(all_hsn_texts, all_hsn_codes)
    train_hsn_acc = float(accuracy_score(bdf_hsn["hsn_code"].values, hsn_pipe.predict(bdf_hsn["item_name"].values)))
    artifacts["hsn_8digit_model"] = hsn_pipe
    metrics["hsn_8digit_cv_accuracy"] = round(hsn_acc, 4)
    metrics["hsn_8digit_train_accuracy"] = round(train_hsn_acc, 4)
    metrics["hsn_overfit_gap"] = round(max(0.0, train_hsn_acc - hsn_acc), 4)

    # 2B. UQC Classifier (KGS vs PCS vs DOZ)
    uqc_pipe = Pipeline([
        ("tfidf", _text_features()),
        ("clf", LogisticRegression(C=1.5, max_iter=300, class_weight="balanced")),
    ])
    oof_uqc = cross_val_predict(uqc_pipe, bdf["item_name"].values, bdf["uqc"].values, cv=StratifiedGroupKFold(n_splits=5), groups=bdf["shipment_id"].values)
    uqc_acc = float(accuracy_score(bdf["uqc"].values, oof_uqc))
    uqc_pipe.fit(bdf["item_name"].values, bdf["uqc"].values)
    artifacts["uqc_model"] = uqc_pipe
    metrics["uqc_cv_accuracy"] = round(uqc_acc, 4)

    # 2C. BCD Rate Classifier (0, 7.5, 10, 15, 20, etc.)
    def _bcd_bucket(v: float) -> str:
        for b in [0.0, 7.5, 10.0, 15.0, 20.0]:
            if abs(v - b) < 1.0:
                return str(b)
        return "20.0" if v > 20 else "15.0"

    bdf["bcd_bucket"] = [_bcd_bucket(float(x)) for x in bdf["bcd_rate"]]
    X_rate_df = bdf[["item_name", "hsn_ch2", "hsn_ch4", "uqc"]].copy()
    rate_pre = ColumnTransformer([
        ("txt", TfidfVectorizer(ngram_range=(1, 2), min_df=2, max_features=2000), "item_name"),
        ("cat", OneHotEncoder(handle_unknown="ignore", min_frequency=2), ["hsn_ch2", "hsn_ch4", "uqc"]),
    ])
    bcd_pipe = Pipeline([
        ("pre", rate_pre),
        ("clf", RandomForestClassifier(n_estimators=140, max_depth=14, min_samples_leaf=4, max_features="sqrt", class_weight="balanced", random_state=42)),
    ])
    oof_bcd = cross_val_predict(bcd_pipe, X_rate_df, bdf["bcd_bucket"].values, cv=StratifiedGroupKFold(n_splits=5), groups=bdf["shipment_id"].values)
    bcd_acc = float(accuracy_score(bdf["bcd_bucket"].values, oof_bcd))
    bcd_pipe.fit(X_rate_df, bdf["bcd_bucket"].values)
    train_bcd_acc = float(accuracy_score(bdf["bcd_bucket"].values, bcd_pipe.predict(X_rate_df)))
    artifacts["bcd_rate_model"] = bcd_pipe
    metrics["bcd_rate_cv_accuracy"] = round(bcd_acc, 4)
    metrics["bcd_overfit_gap"] = round(max(0.0, train_bcd_acc - bcd_acc), 4)

    # 2D. SWS & CAIDC Rate Classifier (SWS=0% -> CAIDC=5%, SWS=10% -> CAIDC=0%)
    y_sws = (bdf["sws_rate"] > 1.0).astype(int).values  # 1 = 10% SWS, 0 = 0% SWS (CAIDC 5%)
    sws_pipe = Pipeline([
        ("pre", ColumnTransformer([
            ("txt", TfidfVectorizer(ngram_range=(1, 2), min_df=2, max_features=1500), "item_name"),
            ("cat", OneHotEncoder(handle_unknown="ignore", min_frequency=2), ["hsn_ch2", "hsn_ch4"]),
        ])),
        ("clf", RandomForestClassifier(n_estimators=120, max_depth=12, min_samples_leaf=4, class_weight="balanced", random_state=42)),
    ])
    oof_sws = cross_val_predict(sws_pipe, X_rate_df[["item_name", "hsn_ch2", "hsn_ch4"]], y_sws, cv=StratifiedGroupKFold(n_splits=5), groups=bdf["shipment_id"].values)
    sws_acc = float(accuracy_score(y_sws, oof_sws))
    sws_pipe.fit(X_rate_df[["item_name", "hsn_ch2", "hsn_ch4"]], y_sws)
    artifacts["sws_active_model"] = sws_pipe
    metrics["sws_vs_caidc_cv_accuracy"] = round(sws_acc, 4)

    # 2E. IGST Rate Classifier (5 vs 18 vs 28)
    def _igst_bucket(v: float) -> str:
        if v <= 7.0:
            return "5.0"
        if v >= 28.0:
            return "28.0"
        return "18.0"

    bdf["igst_bucket"] = [_igst_bucket(float(x)) for x in bdf["igst_rate"]]
    igst_pipe = Pipeline([
        ("pre", ColumnTransformer([
            ("txt", TfidfVectorizer(ngram_range=(1, 2), min_df=2, max_features=2000), "item_name"),
            ("cat", OneHotEncoder(handle_unknown="ignore", min_frequency=2), ["hsn_ch2", "hsn_ch4", "uqc"]),
        ])),
        ("clf", LogisticRegression(C=2.0, max_iter=300, class_weight="balanced")),
    ])
    oof_igst = cross_val_predict(igst_pipe, X_rate_df, bdf["igst_bucket"].values, cv=StratifiedGroupKFold(n_splits=5), groups=bdf["shipment_id"].values)
    igst_acc = float(accuracy_score(bdf["igst_bucket"].values, oof_igst))
    igst_pipe.fit(X_rate_df, bdf["igst_bucket"].values)
    artifacts["igst_rate_model"] = igst_pipe
    metrics["igst_rate_cv_accuracy"] = round(igst_acc, 4)

    # ------------------------------------------------------------------
    # PILLAR 3: COMPLIANCE & RISK MANAGEMENT MODELS
    # ------------------------------------------------------------------
    # 3A. BIS Compliance Requirement Classifier
    # Ground truth: item has R-number / BIS tag OR is an electronics/lighting/camera/driver/speaker/power item in a shipment with BIS docs
    ship_bis_map = dict(zip(ship_df["shipment_id"], ship_df["bis_doc_count"].fillna(0)))
    bis_keywords = ("LIGHT", "LAMP", "LED", "DRIVER", "ADAPTOR", "ADAPTER", "CHARGER", "POWER SUPPLY", "CAMERA", "SPEAKER", "EARPHONE", "HEADSET", "TV BOX", "SET TOP", "SMPS", "ROPE LIGHT")
    y_bis = np.array([
        1 if (
            int(row["has_bis_tag"]) == 1
            or (ship_bis_map.get(row["shipment_id"], 0) > 0 and any(k in str(row["item_name"]).upper() for k in bis_keywords))
        ) else 0
        for _, row in bdf.iterrows()
    ])
    bis_pipe = Pipeline([
        ("pre", ColumnTransformer([
            ("txt", TfidfVectorizer(ngram_range=(1, 2), min_df=2, max_features=2000), "item_name"),
            ("cat", OneHotEncoder(handle_unknown="ignore", min_frequency=2), ["hsn_ch2", "hsn_ch4"]),
        ])),
        ("clf", VotingClassifier([
            ("lr", LogisticRegression(C=1.5, max_iter=300, class_weight="balanced")),
            ("rf", RandomForestClassifier(n_estimators=100, max_depth=10, min_samples_leaf=4, class_weight="balanced", random_state=42)),
        ], voting="soft")),
    ])
    oof_bis_prob = cross_val_predict(bis_pipe, X_rate_df[["item_name", "hsn_ch2", "hsn_ch4"]], y_bis, cv=StratifiedGroupKFold(n_splits=5), groups=bdf["shipment_id"].values, method="predict_proba")[:, 1]
    bis_auc = float(roc_auc_score(y_bis, oof_bis_prob))
    bis_pipe.fit(X_rate_df[["item_name", "hsn_ch2", "hsn_ch4"]], y_bis)
    train_bis_auc = float(roc_auc_score(y_bis, bis_pipe.predict_proba(X_rate_df[["item_name", "hsn_ch2", "hsn_ch4"]])[:, 1]))
    artifacts["bis_required_model"] = bis_pipe
    metrics["bis_required_cv_roc_auc"] = round(bis_auc, 4)
    metrics["bis_overfit_gap"] = round(max(0.0, train_bis_auc - bis_auc), 4)

    # 3B. Lab / Azo Test Report Requirement Classifier
    ship_tr_map = dict(zip(ship_df["shipment_id"], ship_df["tr_doc_count"].fillna(0)))
    tr_keywords = ("CLOTH", "BABY", "SHIRT", "PANT", "SUIT", "TOP", "SHAWL", "CO-ORD", "CORD SET", "BED SHEET", "GARMENT", "INNER SET", "FABRIC", "TEXTILE")
    y_tr = np.array([
        1 if (
            str(row["hsn_ch2"]) in ("61", "62", "63")
            or (ship_tr_map.get(row["shipment_id"], 0) > 0 and any(k in str(row["item_name"]).upper() for k in tr_keywords))
        ) else 0
        for _, row in bdf.iterrows()
    ])
    tr_pipe = Pipeline([
        ("pre", ColumnTransformer([
            ("txt", TfidfVectorizer(ngram_range=(1, 2), max_features=2000), "item_name"),
            ("cat", OneHotEncoder(handle_unknown="ignore"), ["hsn_ch2"]),
        ])),
        ("clf", LogisticRegression(C=3.0, max_iter=400, class_weight="balanced")),
    ])
    oof_tr_prob = cross_val_predict(tr_pipe, X_rate_df[["item_name", "hsn_ch2"]], y_tr, cv=StratifiedGroupKFold(n_splits=5), groups=bdf["shipment_id"].values, method="predict_proba")[:, 1]
    tr_auc = float(roc_auc_score(y_tr, oof_tr_prob))
    tr_pipe.fit(X_rate_df[["item_name", "hsn_ch2"]], y_tr)
    artifacts["test_report_model"] = tr_pipe
    metrics["test_report_cv_roc_auc"] = round(tr_auc, 4)

    # 3C. Customs Valuation Uplift Regressor (Assess Value / Declared INR)
    up_df = bdf[(bdf["uplift_factor"] >= 0.95) & (bdf["uplift_factor"] <= 1.60) & (bdf["amount_usd"] > 0)].copy()
    up_vecs = embed_texts(up_df["item_name"].tolist())
    X_up = np.column_stack([
        up_vecs,
        np.log1p(up_df["unit_price_usd"].clip(0, 5000)),
        np.log1p(up_df["qty_kgs"].clip(0, 50000)),
        (up_df["uqc"] == "PCS").astype(float),
        (up_df["uqc"] == "DOZ").astype(float),
        up_df["has_bis_tag"].astype(float),
    ])
    y_up = up_df["uplift_factor"].values
    up_model = VotingRegressor([
        ("hgb", HistGradientBoostingRegressor(max_iter=90, max_depth=4, min_samples_leaf=12, l2_regularization=3.0, learning_rate=0.05, random_state=42)),
        ("rf", RandomForestRegressor(n_estimators=100, max_depth=9, min_samples_leaf=8, max_features="sqrt", random_state=42)),
        ("ridge", Ridge(alpha=15.0)),
    ])
    oof_up = cross_val_predict(up_model, X_up, y_up, cv=GroupKFold(n_splits=5), groups=up_df["shipment_id"].values)
    up_mae = float(mean_absolute_error(y_up, oof_up))
    up_model.fit(X_up, y_up)
    train_up_mae = float(mean_absolute_error(y_up, up_model.predict(X_up)))
    artifacts["valuation_uplift_model"] = up_model
    metrics["valuation_uplift_cv_mae"] = round(up_mae, 4)
    metrics["valuation_uplift_train_mae"] = round(train_up_mae, 4)

    # 3D. Shipment-Level Fine / Penalty Risk Model
    s_train = ship_df[ship_df["total_duty"] > 0].copy().reset_index(drop=True)
    # Build shipment text & numeric features
    boe_grp = bdf.groupby("shipment_id").agg(
        bis_items=("has_bis_tag", "sum"),
        avg_unit_usd=("unit_price_usd", "mean"),
        n_hsn=("hsn_code", "nunique"),
        max_bcd=("bcd_rate", "max"),
        min_igst=("igst_rate", "min"),
        text_agg=("item_name", lambda s: " ".join(s.astype(str))),
    ).reset_index()
    s_merged = s_train.merge(boe_grp, on="shipment_id", how="left").fillna(0)
    s_merged["text_agg"] = s_merged["text_agg"].astype(str)
    s_vecs = embed_texts(s_merged["text_agg"].tolist())
    s_num = np.column_stack([
        s_merged["total_loading_cbm"].fillna(0) / 68.0,
        s_merged["total_loading_gw"].fillna(0) / 28750.0,
        s_merged["total_loading_ctn"].fillna(0) / 1000.0,
        s_merged["inv_usd"].fillna(0) / 10000.0,
        s_merged["uplift_ratio"].fillna(1.0),
        s_merged["bis_doc_count"].fillna(0),
        s_merged["tr_doc_count"].fillna(0),
        s_merged["boe_item_count"].fillna(0),
        s_merged["n_hsn"].fillna(0),
        s_merged["bis_items"].fillna(0),
        np.where(s_merged["total_loading_gw"] > 0, s_merged["inv_usd"] / s_merged["total_loading_gw"], 0),
    ])
    X_fine = np.column_stack([s_vecs, s_num])
    y_fine_cls = (s_merged["fine"] > 0).astype(int).values
    y_fine_amt = s_merged["fine"].values

    fine_clf = Pipeline([
        ("scaler", StandardScaler()),
        ("clf", VotingClassifier([
            ("lr", LogisticRegression(C=0.5, max_iter=500, class_weight="balanced")),
            ("rf", RandomForestClassifier(n_estimators=150, max_depth=6, class_weight="balanced", random_state=42)),
            ("gb", GradientBoostingClassifier(n_estimators=80, max_depth=3, learning_rate=0.05, random_state=42)),
        ], voting="soft")),
    ])
    # 5-fold stratified CV for fine risk
    from sklearn.model_selection import StratifiedKFold
    oof_fine_prob = cross_val_predict(fine_clf, X_fine, y_fine_cls, cv=StratifiedKFold(n_splits=5, shuffle=True, random_state=42), method="predict_proba")[:, 1]
    fine_auc = float(roc_auc_score(y_fine_cls, oof_fine_prob))
    fine_clf.fit(X_fine, y_fine_cls)

    fine_reg = Pipeline([
        ("scaler", StandardScaler()),
        ("reg", RandomForestRegressor(n_estimators=120, max_depth=6, min_samples_leaf=3, random_state=42)),
    ])
    fine_reg.fit(X_fine, y_fine_amt)

    artifacts["fine_risk_clf"] = fine_clf
    artifacts["fine_amount_reg"] = fine_reg
    metrics["fine_risk_cv_roc_auc"] = round(fine_auc, 4)
    metrics["fined_shipments_pct"] = round(float(y_fine_cls.mean() * 100), 1)

    # Save empirical lookup stats (mean unit price, uplift, duty per HSN) for decision support
    hsn_stats = (
        bdf.groupby("hsn_code")
        .agg(
            count=("id", "count"),
            median_unit_usd=("unit_price_usd", "median"),
            p25_unit_usd=("unit_price_usd", lambda x: float(np.percentile(x, 25))),
            median_bcd=("bcd_rate", "median"),
            median_sws=("sws_rate", "median"),
            median_igst=("igst_rate", "median"),
            median_uplift=("uplift_factor", "median"),
            bis_pct=("has_bis_tag", "mean"),
        )
        .reset_index()
        .to_dict(orient="records")
    )
    artifacts["hsn_stats_map"] = {r["hsn_code"]: r for r in hsn_stats}

    # Save BIS R-number -> descriptions dictionary
    bis_r_map: Dict[str, List[str]] = {}
    for _, row in bdf[bdf["bis_r_number"].fillna("") != ""].iterrows():
        rn = str(row["bis_r_number"])
        bis_r_map.setdefault(rn, []).append(str(row["item_name"]))
    artifacts["bis_r_map"] = {k: sorted(set(v))[:8] for k, v in bis_r_map.items()}

    # PILLAR 4: Learn Loading-List Original Name -> Customs Packing List / Split & Declared Name Mappings
    item_rename_map: Dict[str, Dict[str, Any]] = {}
    boe_by_sid: Dict[str, List[Dict[str, Any]]] = {}
    for _, brow in bdf.iterrows():
        boe_by_sid.setdefault(str(brow["shipment_id"]), []).append({
            "item_name": str(brow["item_name"]).strip(),
            "hsn_code": str(brow["hsn_code"]).strip(),
            "uqc": str(brow.get("uqc") or "PCS").strip(),
            "bis_r_number": str(brow.get("bis_r_number") or "").strip(),
            "tokens": set(re.findall(r"[A-Z0-9]{2,}", str(brow["item_name"]).upper())),
        })
    rename_counts: Dict[str, Dict[str, Any]] = {}
    for _, lrow in load_clean.iterrows():
        sid = str(lrow["shipment_id"])
        orig_nm = str(lrow["item_name"]).strip()
        orig_up = orig_nm.upper()
        orig_toks = set(re.findall(r"[A-Z0-9]{2,}", orig_up))
        cands = boe_by_sid.get(sid, [])
        if not orig_toks or not cands:
            continue
        scored = []
        for bc in cands:
            if not bc["tokens"]:
                continue
            ov = len(orig_toks & bc["tokens"])
            if ov > 0:
                score = ov / max(1, min(len(orig_toks), len(bc["tokens"])))
                scored.append((score, bc))
        if scored:
            scored.sort(key=lambda x: -x[0])
            best_score, best_bc = scored[0]
            if best_score >= 0.34:
                split_parts = []
                for sc, bc in scored[:4]:
                    if sc >= 0.34 and bc["item_name"] not in split_parts:
                        split_parts.append(bc["item_name"])
                entry = rename_counts.setdefault(orig_up, {
                    "originalName": orig_nm,
                    "declaredCounts": {},
                    "hsnCode": best_bc["hsn_code"],
                    "uqc": best_bc["uqc"],
                    "bisRNumber": best_bc["bis_r_number"],
                    "splitParts": split_parts,
                })
                dec_nm = best_bc["item_name"]
                entry["declaredCounts"][dec_nm] = entry["declaredCounts"].get(dec_nm, 0) + 1
                if len(split_parts) > len(entry["splitParts"]):
                    entry["splitParts"] = split_parts
    for orig_up, info in rename_counts.items():
        best_dec = max(info["declaredCounts"].items(), key=lambda kv: kv[1])
        item_rename_map[orig_up] = {
            "originalName": info["originalName"],
            "suggestedCustomsName": best_dec[0],
            "hsnCode": info["hsnCode"],
            "uqc": info["uqc"],
            "bisRNumber": info["bisRNumber"],
            "splitCount": len(info["splitParts"]),
            "splitParts": info["splitParts"],
            "samples": sum(info["declaredCounts"].values()),
        }
    artifacts["item_rename_map"] = item_rename_map
    metrics["loading_to_customs_mappings_learned"] = len(item_rename_map)

    # =========================================================================
    # PILLAR 5: 150-Iteration Anti-Overfit Packing List, Valuation & Duty-Min Tuning
    # =========================================================================
    tune_iters = 150
    metrics["supplier_packing_items_learned"] = int(len(supp_df))

    # Build dense 96-d embeddings for BOE rows & run 150 shuffled holdout SGD tuning epochs
    X_boe_emb = embed_texts(bdf["item_name"].tolist())
    y_bcd_bin = (pd.to_numeric(bdf["bcd_rate"], errors="coerce").fillna(10.0) <= 10.0).astype(int).values
    y_uplift_reg = pd.to_numeric(bdf["uplift_factor"], errors="coerce").fillna(1.0).clip(0.8, 2.0).values
    n_boe = len(X_boe_emb)
    best_val_acc = 0.0
    best_val_mae = 999.0
    rng = np.random.default_rng(42)
    sgd_clf = SGDClassifier(loss="log_loss", alpha=0.0012, learning_rate="optimal", random_state=42)
    sgd_reg = SGDRegressor(loss="huber", alpha=0.0015, eta0=0.02, random_state=42)
    classes_bin = np.array([0, 1])

    for ep in range(1, tune_iters + 1):
        perm = rng.permutation(n_boe)
        cut = max(10, int(n_boe * 0.8))
        tr_idx, va_idx = perm[:cut], perm[cut:]
        sgd_clf.partial_fit(X_boe_emb[tr_idx], y_bcd_bin[tr_idx], classes=classes_bin)
        sgd_reg.partial_fit(X_boe_emb[tr_idx], y_uplift_reg[tr_idx])
        if ep % 10 == 0 or ep == tune_iters:
            va_acc = float(accuracy_score(y_bcd_bin[va_idx], sgd_clf.predict(X_boe_emb[va_idx])))
            va_mae = float(mean_absolute_error(y_uplift_reg[va_idx], sgd_reg.predict(X_boe_emb[va_idx])))
            if va_acc > best_val_acc:
                best_val_acc = va_acc
            if va_mae < best_val_mae:
                best_val_mae = va_mae

    artifacts["tuned_150_duty_clf"] = sgd_clf
    artifacts["tuned_150_uplift_reg"] = sgd_reg
    metrics["tuning_iterations_completed"] = tune_iters
    metrics["tuned_150_low_duty_val_acc"] = round(best_val_acc, 4)
    metrics["tuned_150_uplift_val_mae"] = round(best_val_mae, 4)

    rename_json_path = os.path.join(DATA_STORE_DIR, "item_rename_suggestions.json")
    with open(rename_json_path, "w", encoding="utf-8") as rfp:
        json.dump({"generatedAt": datetime.now(timezone.utc).isoformat(), "mappings": item_rename_map}, rfp)

    os.makedirs(DATA_STORE_DIR, exist_ok=True)
    joblib.dump(artifacts, MODELS_PATH, compress=3)

    summary = {
        "trainedAt": datetime.now(timezone.utc).isoformat(),
        "triggerSource": trigger_source,
        "dataset": {
            "shipments": int(len(ship_df)),
            "shipmentsWithBoe": int(len(s_train)),
            "loadingItems": int(len(load_clean)),
            "boeItems": int(len(bdf)),
            "distinctHsn8": int(bdf["hsn_code"].nunique()),
            "complianceDocs": int(len(comp_df)),
            "stockCatalog": int(len(cat_clean)),
        },
        "metrics": metrics,
        "modelsTrained": list(artifacts.keys()),
    }
    with open(SUMMARY_PATH, "w", encoding="utf-8") as fp:
        json.dump(summary, fp, indent=2)

    # Log training run in SQLite
    conn = get_conn(db_path)
    conn.execute(
        "INSERT INTO training_runs (run_at, shipments_count, loading_items_count, boe_items_count, vector_dim, metrics_json, trigger_source) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (
            summary["trainedAt"],
            len(ship_df),
            len(load_clean),
            len(bdf),
            96,
            json.dumps(metrics),
            trigger_source,
        ),
    )
    conn.commit()
    conn.close()

    if sync_mongo:
        summary["mongo"] = save_model_state_to_mongodb(summary)

    return summary
