"""
Unified Prediction & Decision Engine for:
  1. Loading Plan & Container Optimization (with Bay/Layer stowage)
  2. Packing List & Commercial Invoice Generation (UQC, Tare, Grouping, HSN)
  3. Risk Management & Compliance Audit (BIS, Test Report, Uplift, Fine Risk)
  4. Estimated Cost of Duties & Landed Cost (BCD + SWS + CAIDC + IGST)
Backed by trained ML models + Vector Similarity Retrieval (vector_index.npz).
"""
from __future__ import annotations

import json
import math
import os
import re
from typing import Any, Dict, List, Optional

import joblib
import numpy as np
import pandas as pd

from .database import (
    DATA_STORE_DIR,
    DB_PATH,
    VECTOR_INDEX_PATH,
    VECTOR_META_PATH,
    embed_texts,
    get_conn,
)
from .parsers import parse_loading_excel, parse_num
from .train_models import MODELS_PATH, infer_packing_group

CONTAINER_SPECS = {
    "20GP": {"cbm": 33.0, "max_payload_kg": 28000.0, "tare_kg": 2300.0},
    "40GP": {"cbm": 58.0, "max_payload_kg": 26500.0, "tare_kg": 3750.0},
    "40HC": {"cbm": 68.0, "max_payload_kg": 28500.0, "tare_kg": 3850.0},
}

KEYWORD_HSN_PRIORS = (
    (re.compile(r"\b(CAMERA|WEBCAM|DVR|NVR|DASH\s*CAM|AVM\s*CAMERA)\b", re.I), "85258900"),
    (re.compile(r"\b(BUILDING\s*BLOCKS?|BRICK\s*TOYS?|DOLL|PUZZLE|ACTION\s*FIGURE|KIDS\s*TOY)\b", re.I), "95030030"),
    (re.compile(r"\b(LED\s*BULB|LED\s*TUBE|FLOOD\s*LIGHT|PANEL\s*LIGHT|CEILING\s*LIGHT|DOWNLIGHT)\b", re.I), "94054290"),
)


def _compute_touch_stats(values: List[float], tol_rel: float = 0.03, filter_outliers: bool = True) -> Dict[str, Any]:
    clean = sorted([float(v) for v in values if v is not None and v > 0 and np.isfinite(v)])
    if not clean:
        return {"avg": 0.0, "avgSampleCount": 0, "min": 0.0, "minTouchCount": 0, "max": 0.0, "maxTouchCount": 0}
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

    vmin, vmax, vavg = float(np.min(arr)), float(np.max(arr)), float(np.mean(arr))
    min_tol, max_tol = max(0.5, vmin * tol_rel), max(0.5, vmax * tol_rel)
    return {
        "avg": round(vavg, 2),
        "avgSampleCount": int(len(arr)),
        "min": round(vmin, 2),
        "minTouchCount": int(np.sum(np.abs(arr - vmin) <= min_tol)),
        "max": round(vmax, 2),
        "maxTouchCount": int(np.sum(np.abs(arr - vmax) <= max_tol)),
    }


def _resolve_boe_row_kg(row: Any, ship_gw: float = 0.0, ship_av: float = 0.0) -> float:
    uqc = str(row["uqc"] or "").strip().upper() if "uqc" in row.keys() else ""
    q_col = float(row["qty"] or 0) if "qty" in row.keys() else 0.0
    q_pcs = float(row["qty_pcs"] or 0)
    q_kgs = float(row["qty_kgs"] or 0)
    up = float(row["unit_price_usd"] or 0) if "unit_price_usd" in row.keys() else 0.0
    av = float(row["assess_val"] or 0) if "assess_val" in row.keys() else 0.0
    td = float(row["total_duty"] or 0)
    chosen = q_kgs
    if chosen <= 0 or (up > 0 and abs(chosen - up) <= 0.03 and (q_col > 5 or q_pcs > 5)):
        if uqc == "KGS" and q_col > 2:
            chosen = q_col
        elif q_pcs > 5 and chosen <= 2:
            chosen = q_pcs
    if chosen > 0 and td > 0 and (td / chosen) > 350.0:
        pro_rata = (av / ship_av * ship_gw) if (ship_av > 0 and ship_gw > 10 and av > 0) else 0.0
        if uqc == "KGS" and q_col > chosen * 3:
            chosen = q_col
        elif pro_rata > chosen * 3:
            chosen = pro_rata
        elif q_pcs > chosen * 3 and (td / q_pcs) <= 350.0:
            chosen = q_pcs
    return chosen if chosen > 0 else (q_pcs if q_pcs > 0 else q_col)


def resolve_hsn_with_priors(name: str, ml_hsn: str, boe_matches: List[Dict[str, Any]], stock_lookup: Dict[str, Dict[str, Any]]) -> tuple[str, str]:
    up_nm = name.strip().upper()
    if up_nm in stock_lookup:
        return stock_lookup[up_nm]["hsn_code"], "stock_catalog"
    top_sim = boe_matches[0].get("similarity", 0.0) if boe_matches else 0.0
    top_hsn = str(boe_matches[0].get("hsn_code", "")) if boe_matches else ""
    if top_sim >= 0.90 and len(top_hsn) >= 6:
        return top_hsn, "vector_knn"
    for pat, hsn_code in KEYWORD_HSN_PRIORS:
        if pat.search(up_nm):
            return hsn_code, "domain_prior"
    if top_sim >= 0.72 and len(top_hsn) >= 6:
        return top_hsn, "vector_knn"
    return str(ml_hsn), "ml_classifier"


class CustomsDecisionEngine:
    def __init__(self) -> None:
        self.models = joblib.load(MODELS_PATH)
        self.npz = np.load(VECTOR_INDEX_PATH)
        with open(VECTOR_META_PATH, "r", encoding="utf-8") as fp:
            self.vmeta = json.load(fp)
        self.stock_lookup: Dict[str, Dict[str, Any]] = {}
        for c in self.vmeta.get("catalog_items", []):
            self.stock_lookup[str(c["item_name"]).strip().upper()] = c
        self.hsn_costs_kg: Dict[str, List[float]] = {}
        self.hsn_costs_cbm: Dict[str, List[float]] = {}
        try:
            conn = get_conn(DB_PATH)
            ship_dens: Dict[str, float] = {}
            ship_meta: Dict[str, tuple] = {}
            for sr in conn.execute("SELECT shipment_id, total_loading_cbm, total_loading_gw, bl_gw, tot_ass_val FROM shipments"):
                scbm = float(sr["total_loading_cbm"] or 0)
                sgw = float(sr["total_loading_gw"] or sr["bl_gw"] or 0)
                sav = float(sr["tot_ass_val"] or 0)
                ship_meta[sr["shipment_id"]] = (sgw, sav)
                if scbm > 0 and sgw > 10:
                    ship_dens[sr["shipment_id"]] = max(80.0, min(650.0, sgw / scbm))
            for row in conn.execute("SELECT shipment_id, hsn_code, uqc, qty, qty_kgs, qty_pcs, unit_price_usd, assess_val, total_duty FROM boe_items"):
                h = str(row["hsn_code"] or "").strip()
                sgw, sav = ship_meta.get(row["shipment_id"], (0.0, 0.0))
                kg = _resolve_boe_row_kg(row, sgw, sav)
                td = float(row["total_duty"] or 0)
                if h and kg > 0 and td > 0:
                    ckg = td / kg
                    if ckg <= 500.0:
                        self.hsn_costs_kg.setdefault(h, []).append(ckg)
                        dens = ship_dens.get(row["shipment_id"], 245.0)
                        self.hsn_costs_cbm.setdefault(h, []).append(ckg * dens)
            conn.close()
        except Exception:
            pass

    def _vector_neighbors(self, item_vecs: np.ndarray, top_k: int = 3) -> List[Dict[str, Any]]:
        boe_mat = self.npz["boe_vecs"]
        load_mat = self.npz["load_vecs"]
        boe_meta = self.vmeta["boe_items"]
        load_meta = self.vmeta["loading_items"]

        results = []
        for qv in item_vecs:
            b_hits = []
            if boe_mat.shape[0] > 0:
                sims = boe_mat @ qv
                idxs = np.argsort(-sims)[:top_k]
                for ix in idxs:
                    rec = dict(boe_meta[int(ix)])
                    rec["similarity"] = round(float(sims[int(ix)]), 4)
                    b_hits.append(rec)
            l_hits = []
            if load_mat.shape[0] > 0:
                lsims = load_mat @ qv
                lidxs = np.argsort(-lsims)[:top_k]
                for ix in lidxs:
                    rec = dict(load_meta[int(ix)])
                    rec["similarity"] = round(float(lsims[int(ix)]), 4)
                    l_hits.append(rec)
            results.append({"boe_matches": b_hits, "loading_matches": l_hits})
        return results

    def _similar_shipments(self, mean_emb: np.ndarray, ship_num_vec: np.ndarray, top_k: int = 5) -> List[Dict[str, Any]]:
        smat = self.npz["ship_vecs"]
        if smat.shape[0] == 0:
            return []
        q = np.concatenate([mean_emb, ship_num_vec]).astype(np.float32)
        nrm = np.linalg.norm(q)
        if nrm > 0:
            q = q / nrm
        sims = smat @ q
        idxs = np.argsort(-sims)[:top_k]
        out = []
        for ix in idxs:
            rec = dict(self.vmeta["shipments"][int(ix)])
            rec["similarity"] = round(float(sims[int(ix)]), 4)
            out.append(rec)
        return out

    def predict_from_excel(self, excel_path: str, **kwargs: Any) -> Dict[str, Any]:
        parsed = parse_loading_excel(excel_path)
        items = parsed["loading_items"]
        if not items and parsed["grouped_items"]:
            items = parsed["grouped_items"]
        return self.predict_items(items, **kwargs)

    def predict_items(
        self,
        raw_items: List[Dict[str, Any]],
        exchange_rate: float = 95.9,
        available_bis_r_numbers: Optional[List[str]] = None,
        has_test_reports: bool = False,
        container_preference: str = "AUTO",
        target_port: str = "INCML6",
    ) -> Dict[str, Any]:
        if not raw_items:
            return {"error": "No items provided for prediction."}

        avail_r = {str(r).strip().upper() for r in (available_bis_r_numbers or []) if str(r).strip()}
        names = [str(it.get("item_name") or it.get("description") or "").strip() for it in raw_items]
        item_vecs = embed_texts(names)
        neighbors = self._vector_neighbors(item_vecs, top_k=3)

        # 1. Predict HSN (hybrid: exact catalog -> high-sim vector neighbor -> ML classifier)
        hsn_clf = self.models["hsn_8digit_model"]
        ml_hsns = hsn_clf.predict(names)
        uqc_clf = self.models["uqc_model"]
        ml_uqcs = uqc_clf.predict(names)

        resolved_hsns: List[str] = []
        resolved_uqcs: List[str] = []
        hsn_sources: List[str] = []
        for idx, nm in enumerate(names):
            b_hits = neighbors[idx]["boe_matches"]
            explicit_hsn = re.sub(r"\D", "", str(raw_items[idx].get("hsn_code") or ""))[:8]
            if len(explicit_hsn) >= 6:
                resolved_hsns.append(explicit_hsn)
                hsn_sources.append("provided")
            else:
                h_code, h_src = resolve_hsn_with_priors(nm, str(ml_hsns[idx]), b_hits, self.stock_lookup)
                resolved_hsns.append(h_code)
                hsn_sources.append(h_src)

            raw_uqc = str(raw_items[idx].get("uqc") or "").strip().upper()
            resolved_uqcs.append(raw_uqc if raw_uqc in ("PCS", "KGS", "DOZ") else str(ml_uqcs[idx]))

        # 2. Predict missing physical packing attributes (CBM/CTN, Tare/CTN)
        qty_arr = np.array([max(parse_num(it.get("qty"), 1.0), 1.0) for it in raw_items], dtype=float)
        ctn_arr = np.array([max(parse_num(it.get("ctn"), 1.0), 1.0) for it in raw_items], dtype=float)
        gw_arr = np.array([parse_num(it.get("gross_wt"), 0.0) for it in raw_items], dtype=float)
        nw_arr = np.array([parse_num(it.get("net_wt"), 0.0) for it in raw_items], dtype=float)
        cbm_arr = np.array([parse_num(it.get("cbm"), 0.0) for it in raw_items], dtype=float)

        # Estimate missing GW from vector loading neighbor if 0
        for idx in range(len(raw_items)):
            l_hits = neighbors[idx]["loading_matches"]
            if gw_arr[idx] <= 0 and l_hits and l_hits[0].get("gw_per_ctn", 0) > 0:
                gw_arr[idx] = round(l_hits[0]["gw_per_ctn"] * ctn_arr[idx], 2)
            elif gw_arr[idx] <= 0:
                gw_arr[idx] = round(ctn_arr[idx] * 18.0, 2)

        gw_per_ctn = np.where(ctn_arr > 0, gw_arr / ctn_arr, gw_arr)
        qty_per_ctn = np.where(ctn_arr > 0, qty_arr / ctn_arr, qty_arr)

        X_cbm_pred = np.column_stack([
            item_vecs,
            np.log1p(np.clip(qty_per_ctn, 0, 5000)),
            np.log1p(np.clip(gw_per_ctn, 0, 500)),
        ])
        pred_cbm_per_ctn = np.expm1(self.models["cbm_per_ctn_model"].predict(X_cbm_pred))
        pred_cbm_per_ctn = np.clip(pred_cbm_per_ctn, 0.01, 3.0)

        cbm_imputed_flags = []
        for idx in range(len(raw_items)):
            if cbm_arr[idx] <= 0:
                cbm_arr[idx] = round(float(pred_cbm_per_ctn[idx] * ctn_arr[idx]), 3)
                cbm_imputed_flags.append(True)
            else:
                cbm_imputed_flags.append(False)

        cbm_per_ctn = np.where(ctn_arr > 0, cbm_arr / ctn_arr, cbm_arr)
        X_tare_pred = np.column_stack([
            item_vecs,
            np.log1p(np.clip(cbm_per_ctn, 0, 5)),
            np.log1p(np.clip(gw_per_ctn, 0, 500)),
        ])
        pred_tare_per_ctn = np.clip(self.models["tare_per_ctn_model"].predict(X_tare_pred), 0.3, 10.0)
        for idx in range(len(raw_items)):
            if nw_arr[idx] <= 0:
                nw_arr[idx] = round(max(0.1, gw_arr[idx] - float(pred_tare_per_ctn[idx] * ctn_arr[idx])), 2)

        # 3. Predict Duty Rates & Compliance Probabilities
        rate_df = pd.DataFrame({
            "item_name": names,
            "hsn_ch2": [h[:2] for h in resolved_hsns],
            "hsn_ch4": [h[:4] for h in resolved_hsns],
            "uqc": resolved_uqcs,
        })
        pred_bcd_str = self.models["bcd_rate_model"].predict(rate_df)
        pred_sws_active = self.models["sws_active_model"].predict(rate_df[["item_name", "hsn_ch2", "hsn_ch4"]])
        pred_igst_str = self.models["igst_rate_model"].predict(rate_df)
        pred_bis_prob = self.models["bis_required_model"].predict_proba(rate_df[["item_name", "hsn_ch2", "hsn_ch4"]])[:, 1]
        pred_tr_prob = self.models["test_report_model"].predict_proba(rate_df[["item_name", "hsn_ch2"]])[:, 1]

        # Resolve unit prices (USD) & amounts
        unit_prices = []
        amounts_usd = []
        price_imputed = []
        for idx, it in enumerate(raw_items):
            up = parse_num(it.get("clearance_rate") or it.get("unit_price_usd") or it.get("rate"), 0.0)
            amt = parse_num(it.get("amount_usd"), 0.0)
            b_qty = parse_num(it.get("billing_qty"), 0.0) or (nw_arr[idx] if resolved_uqcs[idx] == "KGS" else qty_arr[idx])
            if up <= 0 and amt > 0 and b_qty > 0:
                up = amt / b_qty
            if up <= 0:
                b_hits = neighbors[idx]["boe_matches"]
                if b_hits and b_hits[0].get("unit_price_usd", 0) > 0:
                    up = float(b_hits[0]["unit_price_usd"])
                else:
                    up = 1.0
                price_imputed.append(True)
            else:
                price_imputed.append(False)
            if amt <= 0:
                amt = up * b_qty
            unit_prices.append(round(up, 4))
            amounts_usd.append(round(amt, 2))

        has_bis_tags = [1 if (pred_bis_prob[i] >= 0.55 or bool(re.search(r"R[- ]?\d{8}", names[i].upper()))) else 0 for i in range(len(names))]
        X_up_pred = np.column_stack([
            item_vecs,
            np.log1p(np.clip(unit_prices, 0, 5000)),
            np.log1p(np.clip(nw_arr, 0, 50000)),
            np.array([1.0 if u == "PCS" else 0.0 for u in resolved_uqcs]),
            np.array([1.0 if u == "DOZ" else 0.0 for u in resolved_uqcs]),
            np.array(has_bis_tags, dtype=float),
        ])
        pred_uplifts = np.clip(self.models["valuation_uplift_model"].predict(X_up_pred), 1.00, 1.40)

        # 4. Build per-item Packing, Invoice, Risk, and Duty breakdown
        hsn_stats_map = self.models.get("hsn_stats_map", {})
        item_outputs: List[Dict[str, Any]] = []
        tot_declared_inr = 0.0
        tot_assess_val = 0.0
        tot_bcd = 0.0
        tot_sws = 0.0
        tot_caidc = 0.0
        tot_igst = 0.0
        tot_duty = 0.0
        bis_alerts = []
        tr_alerts = []
        val_alerts = []

        for i in range(len(raw_items)):
            hsn = resolved_hsns[i]
            bcd_r = float(pred_bcd_str[i])
            sws_r = 10.0 if int(pred_sws_active[i]) == 1 else 0.0
            caidc_r = 5.0 if sws_r == 0.0 and hsn.startswith("94") else 0.0
            igst_r = float(pred_igst_str[i])

            declared_inr = amounts_usd[i] * exchange_rate
            uplift = float(pred_uplifts[i])
            assess_val = declared_inr * uplift
            bcd_amt = assess_val * (bcd_r / 100.0)
            sws_amt = bcd_amt * (sws_r / 100.0)
            caidc_amt = assess_val * (caidc_r / 100.0)
            igst_base = assess_val + bcd_amt + sws_amt + caidc_amt
            igst_amt = igst_base * (igst_r / 100.0)
            item_duty = bcd_amt + sws_amt + caidc_amt + igst_amt

            tot_declared_inr += declared_inr
            tot_assess_val += assess_val
            tot_bcd += bcd_amt
            tot_sws += sws_amt
            tot_caidc += caidc_amt
            tot_igst += igst_amt
            tot_duty += item_duty

            # Compliance checks
            bis_p = float(pred_bis_prob[i])
            tr_p = float(pred_tr_prob[i])
            r_in_name = re.findall(r"R[- ]?(\d{8})", names[i].upper())
            suggested_r = f"R-{r_in_name[0]}" if r_in_name else (
                neighbors[i]["boe_matches"][0].get("bis_r_number", "") if neighbors[i]["boe_matches"] else ""
            )
            bis_missing = False
            if bis_p >= 0.50:
                if not avail_r or (suggested_r and suggested_r not in avail_r):
                    bis_missing = True
                    bis_alerts.append({
                        "item": names[i],
                        "hsn": hsn,
                        "bis_prob": round(bis_p, 3),
                        "suggested_r_number": suggested_r or "Check CRS Registration",
                    })
            tr_missing = False
            if tr_p >= 0.50 and not has_test_reports:
                tr_missing = True
                tr_alerts.append({"item": names[i], "hsn": hsn, "test_report_prob": round(tr_p, 3)})

            # Undervaluation anomaly check vs HSN P25
            hstat = hsn_stats_map.get(hsn)
            underval_flag = False
            if hstat and unit_prices[i] < hstat.get("p25_unit_usd", 0) * 0.75:
                underval_flag = True
                val_alerts.append({
                    "item": names[i],
                    "declared_usd": unit_prices[i],
                    "hsn_p25_usd": round(hstat["p25_unit_usd"], 3),
                    "hsn_median_usd": round(hstat["median_unit_usd"], 3),
                })

            pack_grp = infer_packing_group(names[i], hsn)
            raw_dens = (gw_arr[i] / cbm_arr[i]) if cbm_arr[i] > 0.05 else 245.0
            density = max(80.0, min(650.0, raw_dens))
            layer = "BOTTOM-HEAVY" if (density >= 360 or pack_grp in ("FURNITURE_PARTS", "HARDWARE_GENERAL", "AUTO_PARTS")) else (
                "TOP-FRAGILE" if pack_grp in ("LIGHTING_LED", "LIGHTING_POWER_BIS", "ELECTRONICS_BIS", "APPAREL_TEXTILE") else "MID"
            )

            # Historical cost/kg & cost/CBM touch metrics (outlier-filtered) + Exact Calculation Base & >20k/CBM Explanation
            hist_vals = list(self.hsn_costs_kg.get(hsn, []))
            hist_cbm_vals = list(self.hsn_costs_cbm.get(hsn, []))
            today_per_kg = round(item_duty / max(gw_arr[i], 1.0), 2)
            today_per_cbm = round(item_duty / max(cbm_arr[i], 0.01), 2)
            touch_stats = _compute_touch_stats(hist_vals or [today_per_kg], filter_outliers=True)
            touch_cbm_stats = _compute_touch_stats(hist_cbm_vals or [today_per_cbm], filter_outliers=True)
            past_avg = touch_stats["avg"] if touch_stats["avg"] > 0 else today_per_kg
            past_avg_cbm = touch_cbm_stats["avg"] if touch_cbm_stats["avg"] > 0 else today_per_cbm
            today_ratio = round(today_per_kg / past_avg, 2) if past_avg > 0 else 1.0
            today_ratio_cbm = round(today_per_cbm / past_avg_cbm, 2) if past_avg_cbm > 0 else 1.0
            delta_pct = round((today_ratio - 1.0) * 100.0, 1)
            eff_tax_pct = ((1 + bcd_r / 100.0 * (1 + sws_r / 100.0) + caidc_r / 100.0) * (1 + igst_r / 100.0) - 1.0) * 100.0
            why_reasons = [
                f"Calc Base: Assessable ₹{assess_val:,.0f} (Uplift {uplift:.2f}x @ ₹{exchange_rate:g}/$) × Eff Duty {eff_tax_pct:.1f}% (BCD {bcd_r:g}%+SWS {sws_r:g}%{'+CAIDC 5%' if caidc_r > 0 else ''}+IGST {igst_r:g}%) = ₹{item_duty:,.0f} / {gw_arr[i]:g} kg = ₹{today_per_kg}/kg",
                f"CBM Formula: ₹{item_duty:,.0f} / {cbm_arr[i]:g} m³ (Density {density:.0f} kg/m³) = ₹{today_per_cbm:,.0f}/CBM",
            ]
            if today_per_cbm > 20000.0:
                drivers = []
                if density > 300:
                    drivers.append(f"Heavy Cargo Density ({density:.0f} kg/m³ vs std 245)")
                if eff_tax_pct >= 34.0:
                    drivers.append(f"High Tax Slab ({eff_tax_pct:.1f}%)")
                if uplift >= 1.10:
                    drivers.append(f"Valuation Uplift (+{(uplift-1)*100:.0f}%)")
                if not drivers:
                    drivers.append(f"Higher Declared Value (${unit_prices[i]}/{resolved_uqcs[i]})")
                why_reasons.append(f"Above Normal ₹15k-20k/CBM Alert: {'; '.join(drivers)}")
            if uplift > 1.02:
                why_reasons.append(f"Customs Valuation Uplift +{(uplift - 1.0) * 100:.1f}%")
            if bis_missing:
                why_reasons.append(f"BIS Missing ({suggested_r or 'CRS Req'})")
            if tr_missing:
                why_reasons.append("Lab Test Report Req")
            if underval_flag:
                why_reasons.append("Below HSN P25 Valuation Alert")
            if abs(delta_pct) >= 5.0:
                why_reasons.append(f"Today Est {'+' if delta_pct > 0 else ''}{delta_pct:.1f}% vs {touch_stats['avgSampleCount']}x Past AVG")
            remarks_tag = (
                f"[ESTIMATED_ML] ₹{today_per_kg}/kg · ₹{today_per_cbm}/CBM | "
                f"BCD {bcd_r:g}%{'+CAIDC5%' if caidc_r > 0 else ''} IGST {igst_r:g}% | "
                f"KG AVG ₹{past_avg} ({touch_stats['avgSampleCount']}x) MIN ₹{touch_stats['min']} ({touch_stats['minTouchCount']}x) MAX ₹{touch_stats['max']} ({touch_stats['maxTouchCount']}x) | "
                f"CBM AVG ₹{past_avg_cbm} | Today {today_ratio}x | Why: {'; '.join(why_reasons[:3])}"
            )

            # Learn / suggest Customs Packing List declared name & possible split parts while preserving original name
            rename_map = self.models.get("item_rename_map", {})
            rm_hit = rename_map.get(names[i].upper())
            best_boe_name = (
                neighbors[i]["boe_matches"][0].get("item_name", "")
                if neighbors[i]["boe_matches"] and neighbors[i]["boe_matches"][0].get("similarity", 0) >= 0.45
                else ""
            )
            suggested_customs_name = (rm_hit.get("suggestedCustomsName") if rm_hit else "") or best_boe_name or names[i]
            suggested_split_parts = (rm_hit.get("splitParts") if rm_hit else []) or []

            item_outputs.append({
                "sno": i + 1,
                "warehouse": raw_items[i].get("warehouse", ""),
                "mark": raw_items[i].get("mark", ""),
                "original_item_name": raw_items[i].get("original_item_name") or names[i],
                "item_name": names[i],
                "suggested_customs_name": suggested_customs_name,
                "suggested_split_parts": suggested_split_parts,
                "packing_group": pack_grp,
                "predicted_hsn": hsn,
                "hsn_source": hsn_sources[i],
                "uqc": resolved_uqcs[i],
                "ctn": round(float(ctn_arr[i]), 2),
                "qty": round(float(qty_arr[i]), 2),
                "cbm": round(float(cbm_arr[i]), 3),
                "cbm_imputed": cbm_imputed_flags[i],
                "gross_wt_kg": round(float(gw_arr[i]), 2),
                "net_wt_kg": round(float(nw_arr[i]), 2),
                "tare_wt_kg": round(float(gw_arr[i] - nw_arr[i]), 2),
                "density_kg_per_cbm": round(float(density), 1),
                "recommended_layer": layer,
                "unit_price_usd": unit_prices[i],
                "price_imputed": price_imputed[i],
                "amount_usd": amounts_usd[i],
                "declared_inr": round(declared_inr, 2),
                "predicted_uplift": round(uplift, 4),
                "estimated_assessable_val_inr": round(assess_val, 2),
                "rates": {"bcd": bcd_r, "sws": sws_r, "caidc": caidc_r, "igst": igst_r},
                "duties_inr": {
                    "bcd": round(bcd_amt, 2),
                    "sws": round(sws_amt, 2),
                    "caidc": round(caidc_amt, 2),
                    "igst": round(igst_amt, 2),
                    "total_duty": round(item_duty, 2),
                },
                "landed_cost_inr": round(declared_inr + item_duty, 2),
                "landed_per_unit_inr": round((declared_inr + item_duty) / max(qty_arr[i], 1.0), 2),
                "compliance": {
                    "bis_prob": round(bis_p, 3),
                    "bis_missing_alert": bis_missing,
                    "suggested_r_number": suggested_r,
                    "test_report_prob": round(tr_p, 3),
                    "test_report_missing_alert": tr_missing,
                    "undervaluation_alert": underval_flag,
                },
                "cost_tag": {
                    "mode": "ESTIMATED_ML",
                    "todayEstimatedPerKg": today_per_kg,
                    "displayCostPerCbm": today_per_cbm,
                    "todayEstimatedPerCbm": today_per_cbm,
                    "pastAvgPerKg": past_avg,
                    "avgSampleCount": touch_stats["avgSampleCount"],
                    "pastMinPerKg": touch_stats["min"],
                    "minTouchCount": touch_stats["minTouchCount"],
                    "pastMaxPerKg": touch_stats["max"],
                    "maxTouchCount": touch_stats["maxTouchCount"],
                    "pastAvgPerCbm": past_avg_cbm,
                    "avgCbmSampleCount": touch_cbm_stats["avgSampleCount"],
                    "pastMinPerCbm": touch_cbm_stats["min"],
                    "minCbmTouchCount": touch_cbm_stats["minTouchCount"],
                    "pastMaxPerCbm": touch_cbm_stats["max"],
                    "maxCbmTouchCount": touch_cbm_stats["maxTouchCount"],
                    "todayVsAvgRatio": today_ratio,
                    "todayVsAvgCbmRatio": today_ratio_cbm,
                    "deltaVsAvgPct": delta_pct,
                    "whyChangedReasons": why_reasons,
                    "remarksTag": remarks_tag,
                },
                "vector_neighbors": neighbors[i]["boe_matches"][:2],
            })

        # 5. Loading Plan & 3D Bay Allocation
        tot_cbm = float(np.sum(cbm_arr))
        tot_gw = float(np.sum(gw_arr))
        tot_nw = float(np.sum(nw_arr))
        tot_ctn = float(np.sum(ctn_arr))
        tot_usd = float(sum(amounts_usd))

        if container_preference in CONTAINER_SPECS:
            rec_container = container_preference
        elif tot_cbm <= 31.5 and tot_gw <= 26000:
            rec_container = "20GP"
        elif tot_cbm <= 56.0 and tot_gw <= 26500:
            rec_container = "40GP"
        else:
            rec_container = "40HC"

        spec = CONTAINER_SPECS[rec_container]
        containers_needed = max(1, math.ceil(max(tot_cbm / spec["cbm"], tot_gw / spec["max_payload_kg"])))

        # Assign items to containers & 4 bays (Front=1 .. Rear=4) balancing weight & heavy-bottom / fragile-top
        sorted_for_load = sorted(
            item_outputs,
            key=lambda x: (0 if x["recommended_layer"] == "BOTTOM-HEAVY" else (1 if x["recommended_layer"] == "MID" else 2), -x["gross_wt_kg"]),
        )
        bay_weights = [0.0, 0.0, 0.0, 0.0]
        bay_cbms = [0.0, 0.0, 0.0, 0.0]
        for it in sorted_for_load:
            # Pick lightest bay to balance axle load
            b_idx = int(np.argmin(bay_weights))
            it["loading_bay"] = f"Bay {b_idx + 1} ({['Front', 'Front-Mid', 'Rear-Mid', 'Rear'][b_idx]})"
            bay_weights[b_idx] += it["gross_wt_kg"]
            bay_cbms[b_idx] += it["cbm"]

        max_bay_dev = (max(bay_weights) - min(bay_weights)) / max(sum(bay_weights), 1.0)
        axle_balance_score = round(max(0.0, 100.0 * (1.0 - max_bay_dev * 2.0)), 1)

        # 6. Shipment-level Fine Risk & Vector Shipment Match
        mean_emb = item_vecs.mean(axis=0)
        avg_uplift = (tot_assess_val / tot_declared_inr) if tot_declared_inr > 0 else 1.08
        s_num_for_fine = np.array([
            tot_cbm / 68.0,
            tot_gw / 28750.0,
            tot_ctn / 1000.0,
            tot_usd / 10000.0,
            avg_uplift,
            len(avail_r),
            1.0 if has_test_reports else 0.0,
            len(raw_items),
            len(set(resolved_hsns)),
            sum(has_bis_tags),
            (tot_usd / tot_gw) if tot_gw > 0 else 0.0,
        ])
        X_fine_in = np.concatenate([mean_emb, s_num_for_fine]).reshape(1, -1)
        fine_prob = float(self.models["fine_risk_clf"].predict_proba(X_fine_in)[0, 1])
        expected_fine_inr = max(0.0, float(self.models["fine_amount_reg"].predict(X_fine_in)[0]))
        # Boost fine risk if compliance docs missing or undervaluation flags present
        risk_boost = min(0.30, 0.06 * len(bis_alerts) + 0.05 * len(tr_alerts) + 0.05 * len(val_alerts))
        adj_fine_prob = min(0.98, fine_prob + risk_boost)
        risk_band = "HIGH" if adj_fine_prob >= 0.55 else ("MEDIUM" if adj_fine_prob >= 0.30 else "LOW")

        sim_shipments = self._similar_shipments(
            mean_emb,
            np.array([tot_cbm / 68.0, tot_gw / 28750.0, tot_ctn / 1000.0, tot_usd / 20000.0, avg_uplift, len(avail_r) / 10.0, (1.0 if has_test_reports else 0.0) / 5.0, adj_fine_prob]),
            top_k=5,
        )

        # Actionable Risk Mitigation Recommendations
        recommendations = []
        if bis_alerts:
            recommendations.append(f"Attach valid BIS CRS certificates/CoCs for {len(bis_alerts)} item(s) before filing BOE to avoid Section 111 confiscation/fine.")
        if tr_alerts:
            recommendations.append(f"Attach Azo-free Lab Test Report(s) for {len(tr_alerts)} textile/garment item(s) (Ch. 61/62/63).")
        if val_alerts:
            recommendations.append(f"Review declared unit prices for {len(val_alerts)} item(s) below historical P25; Customs may enhance Assessable Value by ~{round((avg_uplift-1)*100,1)}%.")
        if tot_cbm > spec["cbm"] * containers_needed * 0.96:
            recommendations.append(f"Volume ({tot_cbm:.1f} CBM) is near container limit; verify carton LxWxH or split excess cartons.")
        if not recommendations:
            recommendations.append("All compliance, valuation, and container capacity checks look healthy.")

        return {
            "summary": {
                "item_count": len(item_outputs),
                "total_cartons": round(tot_ctn, 1),
                "total_cbm": round(tot_cbm, 3),
                "total_gross_wt_kg": round(tot_gw, 2),
                "total_net_wt_kg": round(tot_nw, 2),
                "total_tare_kg": round(tot_gw - tot_nw, 2),
                "total_invoice_usd": round(tot_usd, 2),
                "exchange_rate": exchange_rate,
                "total_declared_inr": round(tot_declared_inr, 2),
                "predicted_avg_uplift_pct": round((avg_uplift - 1.0) * 100.0, 2),
                "estimated_assessable_val_inr": round(tot_assess_val, 2),
                "estimated_duties_inr": {
                    "bcd": round(tot_bcd, 2),
                    "sws": round(tot_sws, 2),
                    "caidc": round(tot_caidc, 2),
                    "igst": round(tot_igst, 2),
                    "total_duty": round(tot_duty, 2),
                },
                "effective_duty_pct_of_assessable": round((tot_duty / tot_assess_val * 100.0) if tot_assess_val > 0 else 0.0, 2),
                "expected_fine_buffer_inr": round(expected_fine_inr * adj_fine_prob, 2),
                "estimated_total_landed_cost_inr": round(tot_declared_inr + tot_duty + expected_fine_inr * adj_fine_prob, 2),
            },
            "loading_plan": {
                "recommended_container": rec_container,
                "containers_needed": containers_needed,
                "cbm_capacity": spec["cbm"] * containers_needed,
                "cbm_utilization_pct": round(tot_cbm / (spec["cbm"] * containers_needed) * 100.0, 1),
                "payload_capacity_kg": spec["max_payload_kg"] * containers_needed,
                "weight_utilization_pct": round(tot_gw / (spec["max_payload_kg"] * containers_needed) * 100.0, 1),
                "axle_balance_score": axle_balance_score,
                "bay_distribution": [
                    {
                        "bay": f"Bay {b+1} ({['Front', 'Front-Mid', 'Rear-Mid', 'Rear'][b]})",
                        "weight_kg": round(bay_weights[b], 2),
                        "cbm": round(bay_cbms[b], 3),
                    }
                    for b in range(4)
                ],
            },
            "risk_management": {
                "risk_level": risk_band,
                "fine_risk_probability": round(adj_fine_prob, 4),
                "predicted_fine_if_flagged_inr": round(expected_fine_inr, 2),
                "bis_alerts": bis_alerts,
                "test_report_alerts": tr_alerts,
                "undervaluation_alerts": val_alerts,
                "recommendations": recommendations,
            },
            "items": item_outputs,
            "similar_historical_shipments": sim_shipments,
        }
