"""
Computes Item-Level & Container-Level Cost Tags (ACTUAL BOE vs ESTIMATED ML)
including:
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


def _compute_touch_stats(values: List[float], tol_rel: float = 0.03) -> Dict[str, Any]:
    clean = [float(v) for v in values if v is not None and v > 0 and np.isfinite(v)]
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
    vmin = float(np.min(arr))
    vmax = float(np.max(arr))
    vavg = float(np.mean(arr))
    min_tol = max(0.5, vmin * tol_rel)
    max_tol = max(0.5, vmax * tol_rel)
    min_touches = int(np.sum(np.abs(arr - vmin) <= min_tol))
    max_touches = int(np.sum(np.abs(arr - vmax) <= max_tol))
    return {
        "avg": round(vavg, 2),
        "avgSampleCount": len(clean),
        "min": round(vmin, 2),
        "minTouchCount": min_touches,
        "max": round(vmax, 2),
        "maxTouchCount": max_touches,
    }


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

    # Build historical cost/kg, cost/CBM & duty% distributions per HSN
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
        kg = float(b.get("qty_kgs") or 0) or float(b.get("qty_pcs") or 0)
        if hsn and av > 0 and td > 0:
            hsn_duty_pcts.setdefault(hsn, []).append(td / av * 100.0)
            if kg > 0:
                cost_kg = td / kg
                hsn_costs_kg.setdefault(hsn, []).append(cost_kg)
                s_cbm = ship_cbm_map.get(sid, 0.0)
                s_gw = ship_gw_map.get(sid, 0.0)
                dens = (s_gw / s_cbm) if (s_cbm > 0 and s_gw > 10) else 245.0
                dens = max(60.0, min(950.0, dens))
                hsn_costs_cbm.setdefault(hsn, []).append(cost_kg * dens)

    client, db = get_mongo_db() if sync_mongo else (None, None)
    news_headlines = _fetch_trade_news_alerts(db)

    # Load live MongoDB containers, shipments, and warehouse receipts
    mongo_containers: Dict[str, Dict[str, Any]] = {}
    live_shipments: List[Dict[str, Any]] = []
    live_wh: List[Dict[str, Any]] = []
    party_counts: Dict[str, int] = {}

    if db is not None:
        for c in db["containers"].find({}, {"container": 1, "containerNumber": 1, "isDelivered": 1, "status": 1}):
            k1 = _canon_container(c.get("container", ""))
            if k1:
                mongo_containers[k1] = c
            k2 = str(c.get("containerNumber") or "").upper().strip()
            if k2:
                mongo_containers[k2] = c
        live_shipments = list(db["shipments"].find({}, {
            "_id": 1, "receipt": 1, "container": 1, "containerNumber": 1, "english": 1, "commodity": 1,
            "party": 1, "quantity": 1, "weight": 1, "volume": 1, "salesRate": 1, "isDelivered": 1, "status": 1
        }))
        live_wh = list(db["warehousereceipts"].find({}, {
            "_id": 1, "receipt": 1, "english": 1, "commodity": 1, "party": 1, "quantity": 1,
            "weight": 1, "volume": 1, "salesRate": 1, "status": 1
        }))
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
            is_delivered = bool(doc.get("isDelivered") or cnt_doc.get("isDelivered"))

            # Check if we have an ACTUAL BOE in our 157 folders for this container
            boe_ship = ship_rows.get(cnt_key)
            has_actual_boe = bool(boe_ship and float(boe_ship.get("total_duty") or 0) > 0 and (is_delivered or src_kind == "shipment"))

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
            item_density = max(60.0, min(950.0, wt_kg / vol_cbm)) if (wt_kg > 0 and vol_cbm > 0.01) else 245.0
            if not hist_duty_cbm:
                hist_duty_cbm = [k * item_density for k in hist_duty_kg]

            touch_kg = _compute_touch_stats(hist_duty_kg)
            touch_cbm = _compute_touch_stats(hist_duty_cbm)
            touch_pct = _compute_touch_stats(hist_duty_pct or [35.0])

            bcd_r = float(bcd_preds[idx])
            sws_r = 10.0 if int(sws_preds[idx]) == 1 else 0.0
            caidc_r = 5.0 if (sws_r == 0.0 and hsn.startswith("94")) else 0.0
            igst_r = float(igst_preds[idx])
            est_uplift = float(np.median(hist_uplifts)) if hist_uplifts else 1.085
            est_eff_pct = ((1 + bcd_r / 100.0 * (1 + sws_r / 100.0) + caidc_r / 100.0) * (1 + igst_r / 100.0) - 1.0) * 100.0

            today_est_kg = round(touch_kg["avg"] * (est_eff_pct / max(touch_pct["avg"], 1.0)) * (est_uplift / 1.085), 2)
            if today_est_kg <= 0:
                today_est_kg = round(0.75 * exchange_rate * est_uplift * (est_eff_pct / 100.0), 2)
            today_est_cbm = round(today_est_kg * item_density, 2)

            mode = "ACTUAL_BOE" if has_actual_boe else "ESTIMATED_ML"
            actual_duty_kg = 0.0
            actual_duty_cbm = 0.0
            if has_actual_boe and boe_ship:
                mode = "ACTUAL_BOE"
                s_gw = float(boe_ship.get("total_loading_gw") or boe_ship.get("bl_gw") or 0)
                s_cbm = float(boe_ship.get("total_loading_cbm") or 0)
                s_duty = float(boe_ship.get("total_duty") or 0)
                if s_gw > 0 and s_duty > 0:
                    actual_duty_kg = round(s_duty / s_gw, 2)
                if s_cbm > 0 and s_duty > 0:
                    actual_duty_cbm = round(s_duty / s_cbm, 2)
                # Use exact BOE item match if available
                for bi in boe_by_ship.get(cnt_key, []):
                    if any(w in str(bi.get("item_name", "")).upper() for w in txt.upper().split()[:2]):
                        bcd_r = float(bi.get("bcd_rate") or bcd_r)
                        sws_r = float(bi.get("sws_rate") or sws_r)
                        igst_r = float(bi.get("igst_rate") or igst_r)
                        hsn = str(bi.get("hsn_code") or hsn)
                        est_uplift = float(bi.get("uplift_factor") or est_uplift)
                        bk = float(bi.get("qty_kgs") or 0)
                        if bk > 0 and float(bi.get("total_duty") or 0) > 0:
                            actual_duty_kg = round(float(bi["total_duty"]) / bk, 2)
                            actual_duty_cbm = round(actual_duty_kg * item_density, 2)
                        break

            display_cost_kg = actual_duty_kg if (mode == "ACTUAL_BOE" and actual_duty_kg > 0) else today_est_kg
            display_cost_cbm = actual_duty_cbm if (mode == "ACTUAL_BOE" and actual_duty_cbm > 0) else round(display_cost_kg * item_density, 2)
            avg_kg = touch_kg["avg"] if touch_kg["avg"] > 0 else display_cost_kg
            avg_cbm = touch_cbm["avg"] if touch_cbm["avg"] > 0 else display_cost_cbm
            ratio_vs_avg = round(display_cost_kg / avg_kg, 2) if avg_kg > 0 else 1.0
            ratio_vs_avg_cbm = round(display_cost_cbm / avg_cbm, 2) if avg_cbm > 0 else 1.0
            delta_pct = round((ratio_vs_avg - 1.0) * 100.0, 1)

            # Total Amounts (KG-wise * weight AND CBM-wise * volume) for MIN, AVG, MAX, & Today/Actual
            min_total_kg = round(touch_kg["min"] * wt_kg, 2) if wt_kg > 0 else 0.0
            avg_total_kg = round(avg_kg * wt_kg, 2) if wt_kg > 0 else 0.0
            max_total_kg = round(touch_kg["max"] * wt_kg, 2) if wt_kg > 0 else 0.0
            today_total_kg = round(display_cost_kg * wt_kg, 2) if wt_kg > 0 else 0.0

            min_total_cbm = round(touch_cbm["min"] * vol_cbm, 2) if vol_cbm > 0 else 0.0
            avg_total_cbm = round(avg_cbm * vol_cbm, 2) if vol_cbm > 0 else 0.0
            max_total_cbm = round(touch_cbm["max"] * vol_cbm, 2) if vol_cbm > 0 else 0.0
            today_total_cbm = round(display_cost_cbm * vol_cbm, 2) if vol_cbm > 0 else 0.0

            # Reasons why Today's Estimated changed / costing explanation
            reasons: List[str] = []
            reasons.append(f"BCD {bcd_r:g}% + SWS {sws_r:g}%{' + CAIDC 5%' if caidc_r > 0 else ''} + IGST {igst_r:g}% (HSN {hsn})")
            if est_uplift > 1.02:
                reasons.append(f"Customs Valuation Uplift +{(est_uplift - 1.0) * 100:.1f}%")
            pt = str(doc.get("party") or "").strip().upper()
            if pt and party_counts.get(pt, 0) <= 2:
                reasons.append("New/Low-Frequency Customer Gain (Risk/Rate Buffer)")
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

            tag_str = (
                f"[{mode}] ₹{display_cost_kg}/kg · ₹{display_cost_cbm}/CBM | "
                f"BCD {bcd_r:g}%{'+CAIDC5%' if caidc_r > 0 else ''} IGST {igst_r:g}% | "
                f"KG AVG ₹{avg_kg} ({touch_kg['avgSampleCount']}x) MIN ₹{touch_kg['min']} ({touch_kg['minTouchCount']}x) MAX ₹{touch_kg['max']} ({touch_kg['maxTouchCount']}x) | "
                f"CBM AVG ₹{avg_cbm} ({touch_cbm['avgSampleCount']}x) MIN ₹{touch_cbm['min']} MAX ₹{touch_cbm['max']} | "
                f"Today {ratio_vs_avg}x ({'+' if delta_pct >= 0 else ''}{delta_pct}%)"
            )

            details = {
                "mode": mode,
                "hsnCode": hsn,
                "bcdRate": bcd_r,
                "swsRate": sws_r,
                "caidcRate": caidc_r,
                "igstRate": igst_r,
                "upliftPct": round((est_uplift - 1.0) * 100.0, 2),
                "densityKgPerCbm": round(item_density, 1),
                "displayCostPerKg": display_cost_kg,
                "todayEstimatedPerKg": today_est_kg,
                "actualBoePerKg": actual_duty_kg,
                "displayCostPerCbm": display_cost_cbm,
                "todayEstimatedPerCbm": today_est_cbm,
                "actualBoePerCbm": actual_duty_cbm,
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
                "pastAvgPerKg": avg_kg,
                "avgSampleCount": touch_kg["avgSampleCount"],
                "pastMinPerKg": touch_kg["min"],
                "minTouchCount": touch_kg["minTouchCount"],
                "pastMaxPerKg": touch_kg["max"],
                "maxTouchCount": touch_kg["maxTouchCount"],
                "pastAvgPerCbm": avg_cbm,
                "avgCbmSampleCount": touch_cbm["avgSampleCount"],
                "pastMinPerCbm": touch_cbm["min"],
                "minCbmTouchCount": touch_cbm["minTouchCount"],
                "pastMaxPerCbm": touch_cbm["max"],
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
                if src_kind == "shipment":
                    sh_ops.append(UpdateOne({"_id": doc["_id"]}, {"$set": {"costTag": tag_str, "costTagDetails": details}}))
                else:
                    wh_ops.append(UpdateOne({"_id": doc["_id"]}, {"$set": {"costTag": tag_str, "costTagDetails": details}}))
                if rec_no:
                    tag_ops.append(
                        UpdateOne(
                            {"receipt": rec_no, "sourceKind": src_kind},
                            {"$set": {"receipt": rec_no, "sourceKind": src_kind, "itemName": txt, "container": cnt_key, "costTag": tag_str, "costTagDetails": details}},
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

    # Also store HSN-level KG & CBM touch benchmarks for fallback on brand-new receipts
    hsn_benchmarks: Dict[str, Any] = {}
    hsn_cbm_benchmarks: Dict[str, Any] = {}
    for hsn, vals in hsn_costs_kg.items():
        hsn_benchmarks[hsn] = _compute_touch_stats(vals)
    for hsn, vals in hsn_costs_cbm.items():
        hsn_cbm_benchmarks[hsn] = _compute_touch_stats(vals)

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
