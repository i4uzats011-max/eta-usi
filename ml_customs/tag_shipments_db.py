"""
Computes Item-Level & Container-Level ML Estimated Cost Tags (NEVER exposes ACTUAL BOE externally)
including:
  - Delivered receipts/shipments ALWAYS display ESTIMATED ML cost (never actual cost)
  - Historical AVG (and avgSampleCount: out of how many records)
  - Historical MIN + minTouchCount (how many times MIN was touched)
  - Historical MAX + maxTouchCount (how many times MAX was touched)
  - Today's Estimated Cost + todayVsAvgRatio + deltaPct
  - BCD / SWS / CAIDC / IGST / HSN / Uplift %
  - Why Today's Estimated Changed (reasons: BCD/CAIDC, Valuation Uplift, Customer/Party Gain or Loss, BIS/TR Risk, Customs Rules & Trade News)
Writes to:
  1. ml_customs/data/item_cost_tags.json (for instant Next.js Sales Head & Operations Head lookup)
  2. MongoDB collections: `customs_ml_cost_tags`, `shipments`, and `warehousereceipts`
"""
from __future__ import annotations

import json
import os
import re
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
from pymongo import UpdateOne

from .database import DATA_STORE_DIR, DB_PATH, VECTOR_INDEX_PATH, VECTOR_META_PATH, embed_texts, get_conn
from .mongo_sync import get_mongo_db
from .predict_engine import CustomsDecisionEngine, resolve_hsn_with_priors
from .train_models import MODELS_PATH, infer_packing_group

COST_TAGS_PATH = os.path.join(DATA_STORE_DIR, "item_cost_tags.json")


def _canon_container(c: str) -> str:
    s = str(c or "").upper().strip()
    m = re.search(r"(?:USSI|USI)[- ]?(\d+)", s)
    if m:
        return f"USI-{m.group(1)}"
    return s


SHIPPING_LINE_BASE_CHARGES_INR = {
    "MSC": (34000.0, 68000.0),
    "MAERSK": (35000.0, 70000.0),
    "CMA": (37000.0, 72000.0),
    "COSCO": (36500.0, 71000.0),
    "ONE": (35500.0, 69000.0),
    "HAPAG": (38000.0, 74000.0),
    "EVERGREEN": (35500.0, 70000.0),
    "WAN HAI": (34500.0, 68000.0),
    "OOCL": (36500.0, 71000.0),
    "YANG MING": (35000.0, 69000.0),
}
CHA_CHARGE_RANGE_INR = (50000.0, 65000.0, 80000.0)  # Min (50-60k), Avg, Max (70-80k)


def _compute_other_cost_profile(shipping_line: str = "", shipped_to: str = "", cont_cbm: float = 0.0, cont_gw: float = 0.0) -> Dict[str, Any]:
    sl_up = str(shipping_line or "").upper()
    dest_up = str(shipped_to or "").upper()
    is_icd = any(k in dest_up for k in ("KATHUWAS", "GARHI", "TKD", "DADRI", "PATLI", "ICD", "DELHI", "SONEPAT", "PIYALA", "LUDHIANA"))
    base_sea, base_icd = (36000.0, 70000.0)
    matched_line = "STD LINE"
    for k, vals in SHIPPING_LINE_BASE_CHARGES_INR.items():
        if k in sl_up:
            base_sea, base_icd = vals
            matched_line = k
            break
    line_raw = base_icd if is_icd else base_sea
    line_actual_12 = round(line_raw * 1.2, 2)  # User rule: multiply internet shipping line charge by 1.2x
    cha_min, cha_avg, cha_max = CHA_CHARGE_RANGE_INR
    eff_cbm = cont_cbm if 25.0 <= cont_cbm <= 76.0 else 65.0
    eff_gw = cont_gw if 5000.0 <= cont_gw <= 32000.0 else 18500.0

    tot_other_min = cha_min + line_actual_12
    tot_other_avg = cha_avg + line_actual_12
    tot_other_max = cha_max + line_actual_12

    return {
        "shippingLine": matched_line,
        "routeMode": "ICD" if is_icd else "SEA",
        "shippingLineBaseInr": line_raw,
        "shippingLineActual12Inr": line_actual_12,
        "chaMinInr": cha_min,
        "chaAvgInr": cha_avg,
        "chaMaxInr": cha_max,
        "otherMinContainerInr": round(tot_other_min, 2),
        "otherAvgContainerInr": round(tot_other_avg, 2),
        "otherMaxContainerInr": round(tot_other_max, 2),
        "otherMinPerCbm": round(tot_other_min / eff_cbm, 2),
        "otherAvgPerCbm": round(tot_other_avg / eff_cbm, 2),
        "otherMaxPerCbm": round(tot_other_max / eff_cbm, 2),
        "otherMinPerKg": round(tot_other_min / eff_gw, 2),
        "otherAvgPerKg": round(tot_other_avg / eff_gw, 2),
        "otherMaxPerKg": round(tot_other_max / eff_gw, 2),
    }


def _compute_touch_stats(values: List[float], tol_rel: float = 0.03, filter_outliers: bool = False) -> Dict[str, Any]:
    clean = sorted([float(v) for v in values if v is not None and v > 0 and np.isfinite(v)])
    if not clean:
        return {
            "avg": 0.0,
            "avgSampleCount": 0,
            "min": 0.0,
            "minTouchCount": 0,
            "max": 0.0,
            "maxTouchCount": 0,
        }
    arr = np.array(clean, dtype=float)
    if filter_outliers and len(arr) >= 4:
        med = float(np.median(arr))
        q1, q3 = float(np.percentile(arr, 25)), float(np.percentile(arr, 75))
        iqr = max(med * 0.4, q3 - q1)
        upper = min(max(q3 + 2.5 * iqr, med * 3.5), 450.0 if med < 150.0 else med * 3.5)
        lower = max(0.5, med * 0.12)
        inliers = arr[(arr >= lower) & (arr <= upper)]
        if len(inliers) >= 2:
            arr = inliers
    elif filter_outliers and len(arr) >= 2:
        med = float(np.median(arr))
        inliers = arr[arr <= max(med * 4.0, 250.0)]
        if len(inliers) >= 1:
            arr = inliers

    vmin = float(np.min(arr))
    vmax = float(np.max(arr))
    vavg = float(np.mean(arr))
    min_tol = max(0.5, vmin * tol_rel)
    max_tol = max(0.5, vmax * tol_rel)
    min_touches = int(np.sum(np.abs(arr - vmin) <= min_tol))
    max_touches = int(np.sum(np.abs(arr - vmax) <= max_tol))
    return {
        "avg": round(vavg, 2),
        "avgSampleCount": int(len(arr)),
        "min": round(vmin, 2),
        "minTouchCount": min_touches,
        "max": round(vmax, 2),
        "maxTouchCount": max_touches,
    }


def _resolve_true_boe_kg(b: Dict[str, Any], sr: Dict[str, Any]) -> Tuple[float, str]:
    """
    Recover true item weight (KG) for a BOE row, guarding against shifted v2.xlsm columns
    (where `qty_kgs` accidentally holds unit_price_usd like 0.52 or qty_pcs holds KG).
    """
    uqc = str(b.get("uqc") or "").strip().upper()
    q_col = float(b.get("qty") or 0)
    q_pcs = float(b.get("qty_pcs") or 0)
    q_kgs = float(b.get("qty_kgs") or 0)
    up = float(b.get("unit_price_usd") or 0)
    av = float(b.get("assess_val") or 0)
    td = float(b.get("total_duty") or 0)

    ship_gw = float(sr.get("total_loading_gw") or sr.get("bl_gw") or 0)
    ship_av = float(sr.get("tot_ass_val") or 0)
    pro_rata_kg = (av / ship_av * ship_gw) if (ship_av > 0 and ship_gw > 10 and av > 0) else 0.0

    chosen = q_kgs
    basis = "boe_qty_kgs"

    # Guard 1: qty_kgs literally equals unit_price_usd (column shift in USI-229 / USI-232)
    if (chosen <= 0 or (up > 0 and abs(chosen - up) <= 0.03 and (q_col > 5 or q_pcs > 5))):
        if uqc == "KGS" and q_col > 2:
            chosen = q_col
            basis = "v2_qty_kgs_col"
        elif q_pcs > 5 and chosen <= 2:
            chosen = q_pcs
            basis = "v2_qty_pcs_recovered"

    # Guard 2: tiny weight yielding > ₹350/kg when UOM=KGS or container pro-rata share is much higher
    if chosen > 0 and td > 0 and (td / chosen) > 350.0:
        if uqc == "KGS" and q_col > chosen * 3:
            chosen = q_col
            basis = "v2_qty_col_fallback"
        elif pro_rata_kg > chosen * 3:
            chosen = pro_rata_kg
            basis = "container_prorata_gw"
        elif q_pcs > chosen * 3 and (td / q_pcs) <= 350.0:
            chosen = q_pcs
            basis = "v2_pcs_weight_recovered"

    if chosen <= 0:
        if uqc == "KGS" and q_col > 0:
            chosen = q_col
            basis = "v2_qty_col"
        elif pro_rata_kg > 0:
            chosen = pro_rata_kg
            basis = "container_prorata_gw"
        elif q_pcs > 0:
            chosen = q_pcs
            basis = "qty_pcs_fallback"

    return chosen, basis


def _fetch_trade_news_alerts(db) -> List[str]:
    if db is None:
        return []
    try:
        docs = list(db["tradenews"].find({}, {"title": 1, "category": 1}).sort("publishedAt", -1).limit(5))
        return [str(d.get("title", "")).strip() for d in docs if d.get("title")]
    except Exception:
        return []


def compute_and_sync_cost_tags(exchange_rate: float = 95.9, sync_mongo: bool = True) -> Dict[str, Any]:
    eng = CustomsDecisionEngine()
    conn = get_conn(DB_PATH)
    ship_rows = {r["shipment_id"]: dict(r) for r in conn.execute("SELECT * FROM shipments")}
    boe_items = [dict(r) for r in conn.execute("SELECT * FROM boe_items")]
    load_items = [dict(r) for r in conn.execute("SELECT shipment_id, item_name, cbm, gross_wt FROM loading_items")]
    conn.close()

    # Build shipment-level & item-level density (kg/CBM) so BOE duties map cleanly to BOTH /kg AND /CBM
    ship_cbm_map: Dict[str, float] = {}
    ship_gw_map: Dict[str, float] = {}
    for sid, sr in ship_rows.items():
        if float(sr.get("total_loading_cbm") or 0) > 0:
            ship_cbm_map[sid] = float(sr["total_loading_cbm"])
        if float(sr.get("total_loading_gw") or sr.get("bl_gw") or 0) > 0:
            ship_gw_map[sid] = float(sr.get("total_loading_gw") or sr.get("bl_gw"))
    for li in load_items:
        sid = li["shipment_id"]
        if float(li.get("cbm") or 0) > 0:
            ship_cbm_map[sid] = ship_cbm_map.get(sid, 0.0) or float(li["cbm"])
        if float(li.get("gross_wt") or 0) > 0:
            ship_gw_map[sid] = ship_gw_map.get(sid, 0.0) or float(li["gross_wt"])

    # Build historical cost/kg, cost/CBM & duty% distributions per HSN (with shifted-column & outlier guard)
    hsn_costs_kg: Dict[str, List[float]] = {}
    hsn_costs_cbm: Dict[str, List[float]] = {}
    hsn_duty_pcts: Dict[str, List[float]] = {}
    boe_by_ship: Dict[str, List[Dict[str, Any]]] = {}
    for b in boe_items:
        sid = b["shipment_id"]
        boe_by_ship.setdefault(sid, []).append(b)
        hsn = str(b.get("hsn_code") or "").strip()
        av = float(b.get("assess_val") or 0)
        td = float(b.get("total_duty") or 0)
        sr = ship_rows.get(sid, {})
        kg, _ = _resolve_true_boe_kg(b, sr)
        if hsn and av > 0 and td > 0:
            hsn_duty_pcts.setdefault(hsn, []).append(td / av * 100.0)
            if kg > 0:
                cost_kg = td / kg
                # Reject corrupted unrecoverable rows (> ₹500/kg for general cargo)
                if cost_kg <= 500.0:
                    hsn_costs_kg.setdefault(hsn, []).append(cost_kg)
                    s_cbm = ship_cbm_map.get(sid, 0.0)
                    s_gw = ship_gw_map.get(sid, 0.0)
                    dens = (s_gw / s_cbm) if (s_cbm > 0 and s_gw > 10) else 245.0
                    dens = max(80.0, min(650.0, dens))
                    hsn_costs_cbm.setdefault(hsn, []).append(cost_kg * dens)

    client, db = get_mongo_db() if sync_mongo else (None, None)
    news_headlines = _fetch_trade_news_alerts(db)

    # Load live MongoDB containers, shipments, and warehouse receipts
    mongo_containers: Dict[str, Dict[str, Any]] = {}
    live_shipments: List[Dict[str, Any]] = []
    live_wh: List[Dict[str, Any]] = []
    party_counts: Dict[str, int] = {}

    from ml_customs.crypto_utils import decrypt_deep, encrypt_json, encrypt_string

    if db is not None:
        for c in db["containers"].find({}, {"container": 1, "containerNumber": 1, "isDelivered": 1, "status": 1, "shippingLine": 1, "shippedTo": 1, "totalVolume": 1, "totalWeight": 1}):
            c = decrypt_deep(c)
            k1 = _canon_container(c.get("container", ""))
            if k1:
                mongo_containers[k1] = c
            k2 = str(c.get("containerNumber") or "").upper().strip()
            if k2:
                mongo_containers[k2] = c
        live_shipments = [decrypt_deep(d) for d in db["shipments"].find({}, {
            "_id": 1, "receipt": 1, "container": 1, "containerNumber": 1, "english": 1, "commodity": 1,
            "party": 1, "quantity": 1, "weight": 1, "volume": 1, "salesRate": 1, "isDelivered": 1, "status": 1
        })]
        live_wh = [decrypt_deep(d) for d in db["warehousereceipts"].find({}, {
            "_id": 1, "receipt": 1, "english": 1, "commodity": 1, "party": 1, "quantity": 1,
            "weight": 1, "volume": 1, "salesRate": 1, "status": 1
        })]
        for doc in live_shipments + live_wh:
            pt = str(doc.get("party") or "").strip().upper()
            if pt:
                party_counts[pt] = party_counts.get(pt, 0) + 1

    # Batch predict ML estimates for all live shipment + warehouse items
    all_live = [("shipment", d) for d in live_shipments] + [("warehouse", d) for d in live_wh]
    tags_by_receipt: Dict[str, Dict[str, Any]] = {}
    tags_by_item: Dict[str, Dict[str, Any]] = {}

    if all_live:
        texts = [
            f"{d.get('english', '')} {d.get('commodity', '')}".strip() or "General Merchandise"
            for _, d in all_live
        ]
        vecs = eng.npz["boe_vecs"]
        qvecs = embed_texts(texts)
        sims_mat = qvecs @ vecs.T if vecs.shape[0] > 0 else np.zeros((len(texts), 0))

        # Vectorized ML predictions
        hsn_preds = eng.models["hsn_8digit_model"].predict(texts)
        uqc_preds = eng.models["uqc_model"].predict(texts)

        # Build rate df
        import pandas as pd
        resolved_hsns = []
        for idx, txt in enumerate(texts):
            b_matches = []
            if sims_mat.shape[1] > 0:
                best_ix = int(np.argmax(sims_mat[idx]))
                rec = dict(eng.vmeta["boe_items"][best_ix])
                rec["similarity"] = float(sims_mat[idx, best_ix])
                b_matches = [rec]
            h_code, _ = resolve_hsn_with_priors(txt, str(hsn_preds[idx]), b_matches, eng.stock_lookup)
            resolved_hsns.append(h_code)

        rate_df = pd.DataFrame({
            "item_name": texts,
            "hsn_ch2": [h[:2] for h in resolved_hsns],
            "hsn_ch4": [h[:4] for h in resolved_hsns],
            "uqc": list(uqc_preds),
        })
        bcd_preds = eng.models["bcd_rate_model"].predict(rate_df)
        sws_preds = eng.models["sws_active_model"].predict(rate_df[["item_name", "hsn_ch2", "hsn_ch4"]])
        igst_preds = eng.models["igst_rate_model"].predict(rate_df)
        bis_probs = eng.models["bis_required_model"].predict_proba(rate_df[["item_name", "hsn_ch2", "hsn_ch4"]])[:, 1]
        tr_probs = eng.models["test_report_model"].predict_proba(rate_df[["item_name", "hsn_ch2"]])[:, 1]

        sh_ops = []
        wh_ops = []
        tag_ops = []
        now_iso = datetime.now(timezone.utc).isoformat()

        for idx, (src_kind, doc) in enumerate(all_live):
            rec_no = str(doc.get("receipt") or "").strip()
            txt = texts[idx]
            hsn = resolved_hsns[idx]
            cnt_key = _canon_container(doc.get("container", ""))
            cnt_num = str(doc.get("containerNumber") or "").upper().strip()
            cnt_doc = mongo_containers.get(cnt_key) or mongo_containers.get(cnt_num) or {}
            # Check if container is delivered; BOE records are used STRICTLY internally for ML calibration.
            # NEVER expose actual BOE / actual bill cost externally — always output ESTIMATED_ML.
            is_delivered = bool(
                doc.get("isDelivered")
                or cnt_doc.get("isDelivered")
                or str(doc.get("status") or "").strip().lower() == "delivered"
                or str(cnt_doc.get("status") or "").strip().lower() == "delivered"
            )
            boe_ship = ship_rows.get(cnt_key)

            # Vector neighbor historical stats (top 15 similar BOE items)
            hist_duty_kg = []
            hist_duty_cbm = []
            hist_duty_pct = []
            hist_uplifts = []
            if sims_mat.shape[1] > 0:
                top_idxs = np.argsort(-sims_mat[idx])[:15]
                for bix in top_idxs:
                    if sims_mat[idx, bix] < 0.35:
                        continue
                    bm = eng.vmeta["boe_items"][int(bix)]
                    bu = float(bm.get("uplift_factor") or 1.0)
                    bb = float(bm.get("bcd_rate") or 0)
                    bs = float(bm.get("sws_rate") or 0)
                    bi = float(bm.get("igst_rate") or 18)
                    bc = 5.0 if (bs == 0 and str(bm.get("hsn_code", "")).startswith("94")) else 0.0
                    eff_pct = ((1 + bb / 100.0 * (1 + bs / 100.0) + bc / 100.0) * (1 + bi / 100.0) - 1.0) * 100.0
                    hist_duty_pct.append(eff_pct)
                    hist_uplifts.append(bu)
            if hsn in hsn_costs_kg:
                hist_duty_kg.extend(hsn_costs_kg[hsn])
            if hsn in hsn_costs_cbm:
                hist_duty_cbm.extend(hsn_costs_cbm[hsn])
            if not hist_duty_kg:
                hstat = eng.models.get("hsn_stats_map", {}).get(hsn, {})
                med_usd = float(hstat.get("median_unit_usd") or 0.75)
                hist_duty_kg = [med_usd * exchange_rate * 1.08 * (p / 100.0) for p in (hist_duty_pct or [35.0])]

            wt_kg = float(re.sub(r"[^\d.]", "", str(doc.get("weight") or "0")) or 0)
            vol_cbm = float(re.sub(r"[^\d.]", "", str(doc.get("volume") or "0")) or 0)
            ctn = float(re.sub(r"[^\d.]", "", str(doc.get("quantity") or "0")) or 0)
            has_live_density = bool(wt_kg > 1 and vol_cbm > 0.05)
            raw_density = (wt_kg / vol_cbm) if has_live_density else 245.0
            item_density = max(80.0, min(650.0, raw_density))
            density_src = f"{wt_kg:g}kg/{vol_cbm:g}m3" if has_live_density else "std 245 kg/m3"
            if not hist_duty_cbm:
                hist_duty_cbm = [k * item_density for k in hist_duty_kg]

            touch_kg = _compute_touch_stats(hist_duty_kg, filter_outliers=True)
            touch_cbm = _compute_touch_stats(hist_duty_cbm, filter_outliers=True)
            touch_pct = _compute_touch_stats(hist_duty_pct or [35.0], filter_outliers=True)

            bcd_r = float(bcd_preds[idx])
            sws_r = 10.0 if int(sws_preds[idx]) == 1 else 0.0
            caidc_r = 5.0 if (sws_r == 0.0 and hsn.startswith("94")) else 0.0
            igst_r = float(igst_preds[idx])
            est_uplift = float(np.median(hist_uplifts)) if hist_uplifts else 1.085
            est_eff_pct = ((1 + bcd_r / 100.0 * (1 + sws_r / 100.0) + caidc_r / 100.0) * (1 + igst_r / 100.0) - 1.0) * 100.0

            rate_factor = max(0.5, min(2.2, est_eff_pct / max(touch_pct["avg"], 10.0)))
            uplift_factor_rel = max(0.85, min(1.35, est_uplift / 1.085))
            today_est_kg = round(touch_kg["avg"] * rate_factor * uplift_factor_rel, 2)
            if today_est_kg <= 0 or today_est_kg > 500.0:
                hstat = eng.models.get("hsn_stats_map", {}).get(hsn, {})
                med_usd = min(8.0, float(hstat.get("median_unit_usd") or 0.75))
                today_est_kg = round(med_usd * exchange_rate * est_uplift * (est_eff_pct / 100.0), 2)
            today_est_cbm = round(today_est_kg * item_density, 2)

            # Strictly use ESTIMATED_ML for BOTH delivered and active receipts/shipments (never expose actual BOE cost)
            mode = "ESTIMATED_ML"
            delivery_status = "DELIVERED" if is_delivered else "ACTIVE"
            if boe_ship:
                # Calibrate HSN & tax percentages internally without exposing raw BOE total_duty
                for bi in boe_by_ship.get(cnt_key, []):
                    if any(w in str(bi.get("item_name", "")).upper() for w in txt.upper().split()[:2]):
                        bcd_r = float(bi.get("bcd_rate") or bcd_r)
                        sws_r = float(bi.get("sws_rate") or sws_r)
                        igst_r = float(bi.get("igst_rate") or igst_r)
                        hsn = str(bi.get("hsn_code") or hsn)
                        est_uplift = float(bi.get("uplift_factor") or est_uplift)
                        break

            display_cost_kg = today_est_kg
            display_cost_cbm = round(display_cost_kg * item_density, 2)
            avg_kg = touch_kg["avg"] if touch_kg["avg"] > 0 else display_cost_kg
            avg_cbm = touch_cbm["avg"] if touch_cbm["avg"] > 0 else display_cost_cbm
            ratio_vs_avg = round(display_cost_kg / avg_kg, 2) if avg_kg > 0 else 1.0
            ratio_vs_avg_cbm = round(display_cost_cbm / avg_cbm, 2) if avg_cbm > 0 else 1.0
            delta_pct = round((ratio_vs_avg - 1.0) * 100.0, 1)

            # Separate Duty vs Other (CHA ₹50k-₹80k + Shipping Line × 1.2) = Total Cost (MIN/AVG/MAX for CBM & KG)
            cont_cbm_val = float(re.sub(r"[^\d.]", "", str(cnt_doc.get("totalVolume") or "0")) or 0)
            cont_gw_val = float(re.sub(r"[^\d.]", "", str(cnt_doc.get("totalWeight") or "0")) or 0)
            other_prof = _compute_other_cost_profile(
                shipping_line=str(cnt_doc.get("shippingLine") or doc.get("shippingLine") or "MSC"),
                shipped_to=str(cnt_doc.get("shippedTo") or ""),
                cont_cbm=cont_cbm_val,
                cont_gw=cont_gw_val,
            )

            other_cbm_min = other_prof["otherMinPerCbm"]
            other_cbm_avg = other_prof["otherAvgPerCbm"]
            other_cbm_max = other_prof["otherMaxPerCbm"]
            other_kg_min = other_prof["otherMinPerKg"]
            other_kg_avg = other_prof["otherAvgPerKg"]
            other_kg_max = other_prof["otherMaxPerKg"]

            # Split CHA (₹50k-80k) vs Shipping Line (×1.2) + Explicit Risk/BIS/Customs Policy Component
            cha_cbm = round(other_cbm_avg * 0.52, 2)
            line_cbm = round(max(0.0, other_cbm_avg - cha_cbm), 2)
            cha_kg = round(other_kg_avg * 0.52, 2)
            line_kg = round(max(0.0, other_kg_avg - cha_kg), 2)

            bis_prob_v = float(bis_probs[idx])
            tr_prob_v = float(tr_probs[idx])
            risk_policy_pct = 3.5 + (4.5 if bis_prob_v >= 0.45 else 0.0) + (3.0 if tr_prob_v >= 0.45 else 0.0) + (3.0 if est_uplift >= 1.12 else 0.0)
            risk_policy_pct = round(min(18.0, risk_policy_pct), 2)

            risk_cbm_est = round((display_cost_cbm + other_cbm_avg) * (risk_policy_pct / 100.0), 2)
            risk_cbm_min = round(risk_cbm_est * 0.65, 2)
            risk_cbm_max = round(risk_cbm_est * 1.45, 2)

            risk_kg_est = round((display_cost_kg + other_kg_avg) * (risk_policy_pct / 100.0), 2)
            risk_kg_min = round(risk_kg_est * 0.65, 2)
            risk_kg_max = round(risk_kg_est * 1.45, 2)

            total_est_cbm = round(display_cost_cbm + other_cbm_avg + risk_cbm_est, 2)
            total_min_cbm = round(touch_cbm["min"] + other_cbm_min + risk_cbm_min, 2)
            total_avg_cbm = round(avg_cbm + other_cbm_avg + risk_cbm_est, 2)
            total_max_cbm = round(touch_cbm["max"] + other_cbm_max + risk_cbm_max, 2)

            total_est_kg = round(display_cost_kg + other_kg_avg + risk_kg_est, 2)
            total_min_kg = round(touch_kg["min"] + other_kg_min + risk_kg_min, 2)
            total_avg_kg = round(avg_kg + other_kg_avg + risk_kg_est, 2)
            total_max_kg = round(touch_kg["max"] + other_kg_max + risk_kg_max, 2)

            above_std_15k = bool(total_est_cbm > 15000.0)

            # Total Amounts (KG-wise * weight AND CBM-wise * volume) for MIN, AVG, MAX, & Today/Est Total
            min_total_kg = round(total_min_kg * wt_kg, 2) if wt_kg > 0 else 0.0
            avg_total_kg = round(total_avg_kg * wt_kg, 2) if wt_kg > 0 else 0.0
            max_total_kg = round(total_max_kg * wt_kg, 2) if wt_kg > 0 else 0.0
            today_total_kg = round(total_est_kg * wt_kg, 2) if wt_kg > 0 else 0.0

            min_total_cbm = round(total_min_cbm * vol_cbm, 2) if vol_cbm > 0 else 0.0
            avg_total_cbm = round(total_avg_cbm * vol_cbm, 2) if vol_cbm > 0 else 0.0
            max_total_cbm = round(total_max_cbm * vol_cbm, 2) if vol_cbm > 0 else 0.0
            today_total_cbm = round(total_est_cbm * vol_cbm, 2) if vol_cbm > 0 else 0.0

            # Plain Human-Readable Costing Explanation (Est First -> Avg -> Max -> Min)
            implied_cif_kg = round(display_cost_kg / max(est_eff_pct / 100.0, 0.05), 2)
            reasons: List[str] = []
            reasons.append(
                f"Estimated Cost As-On-Today: Duty ₹{display_cost_cbm:,.0f}/CBM (₹{display_cost_kg}/kg at {est_eff_pct:.1f}% tariff on ~₹{implied_cif_kg}/kg CIF) + CHA & Line (×1.2) ₹{other_cbm_avg:,.0f}/CBM (₹{other_kg_avg}/kg) + Risk & BIS Policy Reserve ({risk_policy_pct:.1f}%) ₹{risk_cbm_est:,.0f}/CBM = Total ₹{total_est_cbm:,.0f}/CBM (₹{total_est_kg}/kg)"
            )
            reasons.append(
                f"Actual Historical Range: Avg ₹{total_avg_cbm:,.0f}/CBM (₹{total_avg_kg}/kg) · Max ₹{total_max_cbm:,.0f}/CBM (₹{total_max_kg}/kg) · Min ₹{total_min_cbm:,.0f}/CBM (₹{total_min_kg}/kg) from {touch_kg['avgSampleCount']}x verified bills"
            )
            reasons.append(
                f"Clearance Breakdown ({other_prof['shippingLine']} {other_prof['routeMode']}): CHA ₹50k–80k (Avg ₹65k) + Shipping Line ₹{other_prof['shippingLineBaseInr']:,.0f} × 1.2 (₹{other_prof['shippingLineActual12Inr']:,.0f}) = ₹{other_prof['otherAvgContainerInr']:,.0f} per container"
            )
            if total_est_cbm > 15000.0:
                hi_reasons = []
                if item_density > 260:
                    hi_reasons.append(f"Heavy Cargo ({item_density:.0f} kg/m³ vs standard 245 kg/m³)")
                if est_eff_pct >= 32.0:
                    hi_reasons.append(f"Higher Customs Duty Rate ({est_eff_pct:.1f}%)")
                if bis_prob_v >= 0.45:
                    hi_reasons.append(f"BIS Compliance Reserve ({bis_prob_v*100:.0f}%)")
                if est_uplift >= 1.08:
                    hi_reasons.append(f"Customs Value Uplift (+{(est_uplift - 1.0) * 100:.0f}%)")
                if other_cbm_avg >= 1800:
                    hi_reasons.append(f"CHA + Line Expense ₹{other_cbm_avg:,.0f}/CBM")
                if touch_kg["avg"] > 55.0:
                    hi_reasons.append(f"Past Bill Avg ₹{touch_kg['avg']}/kg for HSN {hsn}")
                if not hi_reasons:
                    hi_reasons.append(f"HSN {hsn} Duty + Weight Density")
                reasons.append(f"Why Above ₹12k–₹15k/CBM Standard (₹{total_est_cbm:,.0f}/CBM): {', '.join(hi_reasons)}")
            else:
                reasons.append(f"Within Standard ₹12k–₹15k/CBM Benchmark: Total ₹{total_est_cbm:,.0f}/CBM")
            if est_uplift > 1.02:
                reasons.append(f"Customs Valuation Uplift +{(est_uplift - 1.0) * 100:.1f}%")
            pt = str(doc.get("party") or "").strip().upper()
            if pt and party_counts.get(pt, 0) <= 2:
                reasons.append("New/Low-Frequency Customer (Rate Buffer Applied)")
            elif pt and party_counts.get(pt, 0) > 10:
                reasons.append(f"Repeat Customer ({party_counts[pt]}x shipments)")
            if bis_probs[idx] >= 0.50:
                reasons.append(f"BIS Compliance Req ({bis_probs[idx]*100:.0f}%)")
            if tr_probs[idx] >= 0.50:
                reasons.append(f"Lab Test Report Req ({tr_probs[idx]*100:.0f}%)")
            if abs(delta_pct) >= 5.0:
                reasons.append(f"Today Est {'+' if delta_pct > 0 else ''}{delta_pct:.1f}% vs {touch_kg['avgSampleCount']}x Past AVG")
            if news_headlines:
                reasons.append(f"Market/Law Sync: {news_headlines[0][:65]}")

            deliv_badge = " · DELIVERED EST" if is_delivered else ""
            tag_str = (
                f"[ESTIMATED_ML{deliv_badge}] Est Total ₹{total_est_cbm:,.0f}/CBM (₹{total_est_kg}/kg) [Duty+Other+Risk] | "
                f"CBM Avg ₹{total_avg_cbm:,.0f} · Max ₹{total_max_cbm:,.0f} · Min ₹{total_min_cbm:,.0f} | "
                f"KG Avg ₹{total_avg_kg} · Max ₹{total_max_kg} · Min ₹{total_min_kg}"
            )

            details = {
                "mode": mode,
                "deliveryStatus": delivery_status,
                "hsnCode": hsn,
                "bcdRate": bcd_r,
                "swsRate": sws_r,
                "caidcRate": caidc_r,
                "igstRate": igst_r,
                "upliftPct": round((est_uplift - 1.0) * 100.0, 2),
                "densityKgPerCbm": round(item_density, 1),
                "displayCostPerKg": total_est_kg,
                "todayEstimatedPerKg": total_est_kg,
                "displayCostPerCbm": total_est_cbm,
                "todayEstimatedPerCbm": total_est_cbm,
                "dutyPerKg": display_cost_kg,
                "dutyMinPerKg": touch_kg["min"],
                "dutyAvgPerKg": avg_kg,
                "dutyMaxPerKg": touch_kg["max"],
                "dutyPerCbm": display_cost_cbm,
                "dutyMinPerCbm": touch_cbm["min"],
                "dutyAvgPerCbm": avg_cbm,
                "dutyMaxPerCbm": touch_cbm["max"],
                "otherPerKg": other_kg_avg,
                "otherMinPerKg": other_kg_min,
                "otherAvgPerKg": other_kg_avg,
                "otherMaxPerKg": other_kg_max,
                "otherPerCbm": other_cbm_avg,
                "otherMinPerCbm": other_cbm_min,
                "otherAvgPerCbm": other_cbm_avg,
                "otherMaxPerCbm": other_cbm_max,
                "chaPerKg": cha_kg,
                "chaPerCbm": cha_cbm,
                "linePerKg": line_kg,
                "linePerCbm": line_cbm,
                "riskPolicyReservePct": risk_policy_pct,
                "riskPerKg": risk_kg_est,
                "riskMinPerKg": risk_kg_min,
                "riskAvgPerKg": risk_kg_est,
                "riskMaxPerKg": risk_kg_max,
                "riskPerCbm": risk_cbm_est,
                "riskMinPerCbm": risk_cbm_min,
                "riskAvgPerCbm": risk_cbm_est,
                "riskMaxPerCbm": risk_cbm_max,
                "otherContainerBreakdown": other_prof,
                "totalEstPerKg": total_est_kg,
                "totalMinPerKg": total_min_kg,
                "totalAvgPerKg": total_avg_kg,
                "totalMaxPerKg": total_max_kg,
                "totalEstPerCbm": total_est_cbm,
                "totalMinPerCbm": total_min_cbm,
                "totalAvgPerCbm": total_avg_cbm,
                "totalMaxPerCbm": total_max_cbm,
                "aboveStd15kCbm": above_std_15k,
                "stdBenchmarkBand": "12000-15000",
                "estimatedTotalDutyInr": today_total_kg if today_total_kg > 0 else today_total_cbm,
                "minTotalKgInr": min_total_kg,
                "avgTotalKgInr": avg_total_kg,
                "maxTotalKgInr": max_total_kg,
                "minTotalCbmInr": min_total_cbm,
                "avgTotalCbmInr": avg_total_cbm,
                "maxTotalCbmInr": max_total_cbm,
                "todayTotalCbmInr": today_total_cbm,
                "itemWeightKg": round(wt_kg, 2),
                "itemVolumeCbm": round(vol_cbm, 3),
                "pastAvgPerKg": total_avg_kg,
                "avgSampleCount": touch_kg["avgSampleCount"],
                "pastMinPerKg": total_min_kg,
                "minTouchCount": touch_kg["minTouchCount"],
                "pastMaxPerKg": total_max_kg,
                "maxTouchCount": touch_kg["maxTouchCount"],
                "pastAvgPerCbm": total_avg_cbm,
                "avgCbmSampleCount": touch_cbm["avgSampleCount"],
                "pastMinPerCbm": total_min_cbm,
                "minCbmTouchCount": touch_cbm["minTouchCount"],
                "pastMaxPerCbm": total_max_cbm,
                "maxCbmTouchCount": touch_cbm["maxTouchCount"],
                "todayVsAvgRatio": ratio_vs_avg,
                "todayVsAvgCbmRatio": ratio_vs_avg_cbm,
                "deltaVsAvgPct": delta_pct,
                "whyChangedReasons": reasons,
                "updatedAt": now_iso,
            }

            if rec_no:
                tags_by_receipt[rec_no] = {"costTag": tag_str, "costTagDetails": details}
            tags_by_item[txt.upper()] = {"costTag": tag_str, "costTagDetails": details}

            if db is not None:
                enc_tag_str = encrypt_string(tag_str)
                enc_details = encrypt_json(details)
                if src_kind == "shipment":
                    sh_ops.append(UpdateOne({"_id": doc["_id"]}, {"$set": {"costTag": enc_tag_str, "costTagDetails": enc_details}}))
                else:
                    wh_ops.append(UpdateOne({"_id": doc["_id"]}, {"$set": {"costTag": enc_tag_str, "costTagDetails": enc_details}}))
                if rec_no:
                    tag_ops.append(
                        UpdateOne(
                            {"receipt": rec_no, "sourceKind": src_kind},
                            {"$set": {"receipt": rec_no, "sourceKind": src_kind, "itemName": encrypt_string(txt), "container": cnt_key, "costTag": enc_tag_str, "costTagDetails": enc_details}},
                            upsert=True,
                        )
                    )

        if db is not None:
            for i in range(0, len(sh_ops), 500):
                db["shipments"].bulk_write(sh_ops[i : i + 500], ordered=False)
            for i in range(0, len(wh_ops), 500):
                db["warehousereceipts"].bulk_write(wh_ops[i : i + 500], ordered=False)
            for i in range(0, len(tag_ops), 500):
                db["customs_ml_cost_tags"].bulk_write(tag_ops[i : i + 500], ordered=False)

    # Also store HSN-level KG & CBM touch benchmarks (outlier-filtered) for fallback on brand-new receipts
    hsn_benchmarks: Dict[str, Any] = {}
    hsn_cbm_benchmarks: Dict[str, Any] = {}
    for hsn, vals in hsn_costs_kg.items():
        hsn_benchmarks[hsn] = _compute_touch_stats(vals, filter_outliers=True)
    for hsn, vals in hsn_costs_cbm.items():
        hsn_cbm_benchmarks[hsn] = _compute_touch_stats(vals, filter_outliers=True)

    payload = {
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "receiptTags": tags_by_receipt,
        "itemTags": tags_by_item,
        "hsnBenchmarks": hsn_benchmarks,
        "hsnCbmBenchmarks": hsn_cbm_benchmarks,
    }
    os.makedirs(DATA_STORE_DIR, exist_ok=True)
    with open(COST_TAGS_PATH, "w", encoding="utf-8") as fp:
        json.dump(payload, fp)

    if client is not None:
        try:
            client.close()
        except Exception:
            pass

    return {
        "tagged_shipments": len(live_shipments),
        "tagged_warehouse": len(live_wh),
        "unique_receipt_tags": len(tags_by_receipt),
        "hsn_benchmarks": len(hsn_benchmarks),
        "mongo_synced": db is not None,
    }
