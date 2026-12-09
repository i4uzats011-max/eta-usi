import os
import json
import pickle
from datetime import datetime
from collections import Counter, defaultdict

import numpy as np
import pandas as pd
from lightgbm import LGBMClassifier

from .config import (
    ARTIFACTS_DIR,
    CONTAINER_40FT,
    RISKY_CARGO_TYPES,
    AUTO_APPLY_MIN_CONFIDENCE,
    AUTO_APPLY_MAX_ERROR,
    MIN_SAMPLES_FOR_AUTO_DONE,
)
from .parsers import (
    norm_text,
    norm_cn,
    get_warehouse_group,
    parse_chinese_loading_plans,
    parse_warehouse_stock,
    parse_trained_weights_summary,
)

LOADING_MODEL_PATH = os.path.join(ARTIFACTS_DIR, "loading_model.pkl")
LOADING_FEEDBACK_LOG = os.path.join(ARTIFACTS_DIR, "loading_feedback_log.jsonl")
PREDICTION_SNAPSHOTS_PATH = os.path.join(ARTIFACTS_DIR, "prediction_snapshots.json")


class LoadingListModel:
    """
    Self-learning 40ft Container Loading List Predictor & Trainer.
    Supports both:
      - Method A: Predict -> User Reviews -> Final Upload -> Diff & Retrain
      - Method B: Direct User Upload -> Shadow Predict -> Diff & Retrain
    """

    def __init__(self):
        self.clf = None
        self.marka_stats = {}          # marka -> {loads, total_seen, avg_split_frac, load_rate}
        self.item_stats = {}           # cn_or_en -> {loads, avg_split_frac, cargo_type}
        self.type_priors = {}          # cargo_type -> {load_rate, split_rate, avg_split_fraction}
        self.co_load_pairs = Counter() # (marka_a, marka_b) -> co-load count
        self.container_history = []
        self.rolling_errors = []       # recent plan-level error rates
        self.training_stats = {}

    @staticmethod
    def _days_old(date_str, ref_date="2026-12-01"):
        if not date_str:
            return 30
        try:
            d1 = datetime.strptime(str(date_str)[:10], "%Y-%m-%d")
            d2 = datetime.strptime(ref_date[:10], "%Y-%m-%d")
            return max(0, (d2 - d1).days)
        except Exception:
            return 30

    def _featurize_row(self, row, ref_date="2026-12-01"):
        age_days = self._days_old(row.get("receipt_date"), ref_date)
        ctn = float(row.get("available_ctn") or row.get("ctn") or 0.0)
        wt = float(row.get("available_weight_kg") or row.get("weight") or 0.0)
        cbm = float(row.get("available_cbm") or row.get("cbm") or 0.0)
        density = (wt / cbm) if cbm > 0.01 else 300.0
        cargo_type = str(row.get("cargo_type") or "normal").lower()
        is_risky = 1.0 if cargo_type in RISKY_CARGO_TYPES else 0.0
        is_partial = 1.0 if float(row.get("loaded_ctn") or 0.0) > 0 else 0.0
        is_yiwu = 1.0 if row.get("warehouse_group") == "YIWU_GROUP" else 0.0

        marka = norm_text(row.get("marka"))
        m_stat = self.marka_stats.get(marka, {})
        marka_rate = float(m_stat.get("load_rate", 0.5))
        marka_samples = float(m_stat.get("total_seen", 0))

        item_key = norm_cn(row.get("cn_name")) or norm_text(row.get("en_name"))
        i_stat = self.item_stats.get(item_key, {})
        item_rate = float(i_stat.get("load_rate", self.type_priors.get(cargo_type, {}).get("load_rate", 0.5)))

        return [
            age_days,
            ctn,
            wt,
            cbm,
            min(density, 5000.0),
            is_risky,
            is_partial,
            is_yiwu,
            marka_rate,
            marka_samples,
            item_rate,
        ]

    def train_from_datasets(self):
        loaded_rows, containers_meta = parse_chinese_loading_plans()
        stock_rows = parse_warehouse_stock()
        priors = parse_trained_weights_summary()

        self.container_history = containers_meta
        self.type_priors = priors.get("Cargo Type", {})

        # Compute marka & item statistics across loaded plans (positives) vs remaining stock (unloaded negatives)
        marka_loaded = Counter()
        marka_stock = Counter()
        item_loaded = Counter()
        item_stock = Counter()
        item_types = {}

        # Co-loading affinity within each container
        by_plan = defaultdict(set)
        for r in loaded_rows:
            mk = r["marka"]
            it = r["cn_name"] or r["en_name"]
            if mk:
                marka_loaded[mk] += 1
                by_plan[r["plan_id"]].add(mk)
            if it:
                item_loaded[it] += 1
                if r["cargo_type"] != "normal":
                    item_types[it] = r["cargo_type"]

        for _, mset in by_plan.items():
            mlist = sorted(mset)
            for i in range(len(mlist)):
                for j in range(i + 1, len(mlist)):
                    self.co_load_pairs[(mlist[i], mlist[j])] += 1

        for s in stock_rows:
            if s["marka"]:
                marka_stock[s["marka"]] += 1
            it = s["cn_name"] or s["en_name"]
            if it:
                item_stock[it] += 1

        all_markas = set(marka_loaded.keys()) | set(marka_stock.keys())
        self.marka_stats = {}
        for mk in all_markas:
            pos = marka_loaded[mk]
            neg = marka_stock[mk]
            tot = pos + neg
            # Smoothed load rate
            rate = (pos + 1.0) / (tot + 2.0)
            self.marka_stats[mk] = {
                "loads": pos,
                "unloaded": neg,
                "total_seen": tot,
                "load_rate": round(rate, 4),
                "avg_split_frac": 1.0,
            }

        all_items = set(item_loaded.keys()) | set(item_stock.keys())
        self.item_stats = {}
        for it in all_items:
            pos = item_loaded[it]
            neg = item_stock[it]
            tot = pos + neg
            ctype = item_types.get(it, "normal")
            split_frac = self.type_priors.get(ctype, {}).get("avg_split_fraction", 1.0)
            if ctype in RISKY_CARGO_TYPES and split_frac > 0.75:
                split_frac = 0.55  # enforce risky split policy
            self.item_stats[it] = {
                "loads": pos,
                "unloaded": neg,
                "total_seen": tot,
                "load_rate": round((pos + 1.0) / (tot + 2.0), 4),
                "cargo_type": ctype,
                "avg_split_frac": round(split_frac, 4),
            }

        # Build supervised training matrix X, y
        X_rows = []
        y_rows = []

        for r in loaded_rows:
            feat_in = {
                "receipt_date": r["receipt_date"],
                "available_ctn": r["ctn"],
                "available_weight_kg": r["weight"],
                "available_cbm": r["cbm"],
                "cargo_type": r["cargo_type"],
                "loaded_ctn": 0.0,
                "warehouse_group": r["warehouse_group"],
                "marka": r["marka"],
                "cn_name": r["cn_name"],
                "en_name": r["en_name"],
            }
            X_rows.append(self._featurize_row(feat_in, ref_date="2026-12-01"))
            y_rows.append(1)

        for s in stock_rows:
            it_key = s["cn_name"] or s["en_name"]
            ctype = self.item_stats.get(it_key, {}).get("cargo_type", "normal")
            feat_in = dict(s)
            feat_in["cargo_type"] = ctype
            X_rows.append(self._featurize_row(feat_in, ref_date="2026-12-01"))
            y_rows.append(0)

        # Include any accumulated feedback logs (Method A / Method B)
        if os.path.exists(LOADING_FEEDBACK_LOG):
            with open(LOADING_FEEDBACK_LOG, "r", encoding="utf-8") as f:
                for line in f:
                    try:
                        entry = json.loads(line)
                        for item in entry.get("training_samples", []):
                            X_rows.append(item["features"])
                            y_rows.append(int(item["label"]))
                    except Exception:
                        continue

        X = np.array(X_rows, dtype=float)
        y = np.array(y_rows, dtype=int)

        self.clf = LGBMClassifier(
            n_estimators=120,
            learning_rate=0.06,
            max_depth=5,
            num_leaves=15,
            min_child_samples=5,
            random_state=42,
            verbose=-1,
        )
        self.clf.fit(X, y)

        # Training metrics
        preds_prob = self.clf.predict_proba(X)[:, 1]
        preds_cls = (preds_prob >= 0.5).astype(int)
        acc = float((preds_cls == y).mean())

        self.training_stats = {
            "loaded_plan_files": len(containers_meta),
            "loaded_plan_rows": len(loaded_rows),
            "warehouse_stock_rows": len(stock_rows),
            "total_training_samples": len(y),
            "in_sample_accuracy": round(acc, 4),
            "unique_markas_learned": len(self.marka_stats),
            "unique_items_learned": len(self.item_stats),
        }
        return self.training_stats

    def predict_loading_list(
        self,
        candidates,
        warehouse_group="GUANGZHOU_GROUP",
        plan_alias="ML-PRED-01",
        ref_date="2026-12-09",
        save_snapshot=True,
    ):
        """
        Generate an optimal 40ft container loading plan for a specific warehouse group:
          - YIWU_GROUP allows AS-14 + YW-55 together
          - GUANGZHOU_GROUP isolates RS-21 / GZ
        Optimizes CBM (~67.7) and Payload (<=28,750 kg), prioritizes FIFO & carry-forward partial lots,
        splits risky items (battery/copy/glue), and gates 'Done' vs 'Needs Review' at Conf>=95%, Err<=4%.
        """
        pool = [c for c in candidates if get_warehouse_group(c.get("warehouse_entry") or c.get("warehouse") or "") == warehouse_group]
        if not pool:
            return {"plan_alias": plan_alias, "warehouse_group": warehouse_group, "selected_items": [], "totals": {}, "suggestions": []}

        feats = []
        enriched = []
        for c in pool:
            it_key = norm_cn(c.get("cn_name")) or norm_text(c.get("en_name"))
            ctype = str(c.get("cargo_type") or self.item_stats.get(it_key, {}).get("cargo_type") or "normal").lower()
            c_copy = dict(c)
            c_copy["cargo_type"] = ctype
            c_copy["warehouse_group"] = warehouse_group
            feats.append(self._featurize_row(c_copy, ref_date=ref_date))
            enriched.append(c_copy)

        X = np.array(feats, dtype=float)
        probs = self.clf.predict_proba(X)[:, 1] if self.clf is not None else np.full(len(pool), 0.5)

        # Combine ML probability with FIFO age bonus & carry-forward partial bonus
        scored = []
        for idx, c in enumerate(enriched):
            age_days = self._days_old(c.get("receipt_date"), ref_date)
            fifo_boost = min(age_days / 180.0, 0.25)
            partial_boost = 0.15 if float(c.get("loaded_ctn") or 0.0) > 0 else 0.0
            ml_prob = float(probs[idx])
            composite_score = round(0.70 * ml_prob + 0.20 * fifo_boost + 0.10 * partial_boost, 4)

            mk = norm_text(c.get("marka"))
            m_stat = self.marka_stats.get(mk, {})
            samples = int(m_stat.get("total_seen", 0))
            # Calibrated confidence & expected error
            conf = round(min(0.99, ml_prob * (samples / (samples + 0.15))) if samples >= MIN_SAMPLES_FOR_AUTO_DONE else ml_prob * 0.80, 4)
            err = round(max(0.0, 1.0 - conf), 4)

            scored.append({
                "item": c,
                "ml_prob": round(ml_prob, 4),
                "score": composite_score,
                "age_days": age_days,
                "confidence": conf,
                "error_rate": err,
                "features": feats[idx],
            })

        # Sort by composite score descending, then FIFO age descending
        scored.sort(key=lambda x: (-x["score"], -x["age_days"]))

        # Pack into 40ft container respecting CBM & Weight limits
        target_cbm = CONTAINER_40FT["target_cbm"]
        max_wt = CONTAINER_40FT["max_payload_kg"]

        selected = []
        suggestions = []
        cur_cbm = 0.0
        cur_wt = 0.0
        cur_ctn = 0.0

        for entry in scored:
            c = entry["item"]
            avail_ctn = float(c.get("available_ctn") or 0.0)
            avail_cbm = float(c.get("available_cbm") or 0.0)
            avail_wt = float(c.get("available_weight_kg") or 0.0)
            if avail_ctn <= 0 or avail_cbm <= 0:
                continue

            ctype = c["cargo_type"]
            is_risky = ctype in RISKY_CARGO_TYPES
            split_frac = 1.0
            reason_parts = [f"FIFO {entry['age_days']}d", f"ML score {entry['score']:.2f}"]

            if is_risky and avail_ctn >= 4:
                split_frac = self.item_stats.get(norm_cn(c.get("cn_name")) or norm_text(c.get("en_name")), {}).get("avg_split_frac", 0.5)
                reason_parts.append(f"Risky '{ctype}' partial split ({split_frac*100:.0f}%) to avoid customs hold")

            desired_ctn = max(1, int(round(avail_ctn * split_frac)))
            ratio = desired_ctn / avail_ctn
            desired_cbm = avail_cbm * ratio
            desired_wt = avail_wt * ratio

            # Check remaining container capacity
            rem_cbm = target_cbm - cur_cbm
            rem_wt = max_wt - cur_wt
            if rem_cbm <= 0.1 or rem_wt <= 50:
                break

            if desired_cbm > rem_cbm or desired_wt > rem_wt:
                # Try partial fit if >= 20% of lot fits
                fit_ratio = min(rem_cbm / max(desired_cbm, 1e-6), rem_wt / max(desired_wt, 1e-6))
                fit_ctn = int(desired_ctn * fit_ratio)
                if fit_ctn < 1 or (fit_ctn / avail_ctn) < 0.20:
                    continue
                desired_ctn = fit_ctn
                ratio = desired_ctn / avail_ctn
                desired_cbm = avail_cbm * ratio
                desired_wt = avail_wt * ratio
                reason_parts.append(f"Partial space-fit ({desired_ctn}/{int(avail_ctn)} CTN) to fill remaining container CBM")

            is_auto_done = entry["confidence"] >= AUTO_APPLY_MIN_CONFIDENCE and entry["error_rate"] <= AUTO_APPLY_MAX_ERROR
            status = "Done" if is_auto_done else "Needs Review"

            row_out = {
                "receipt": c["receipt"],
                "warehouse_entry": c.get("warehouse_entry") or c.get("warehouse"),
                "warehouse_group": warehouse_group,
                "receipt_date": c.get("receipt_date"),
                "fifo_age_days": entry["age_days"],
                "marka": c.get("marka"),
                "cn_name": c.get("cn_name"),
                "en_name": c.get("en_name"),
                "cargo_type": ctype,
                "available_ctn": int(avail_ctn),
                "planned_ctn": int(desired_ctn),
                "is_partial_split": desired_ctn < int(avail_ctn),
                "planned_cbm": round(desired_cbm, 3),
                "planned_weight_kg": round(desired_wt, 2),
                "confidence": entry["confidence"],
                "error_rate": entry["error_rate"],
                "status": status,
                "remark": " • ".join(reason_parts),
                "features": entry["features"],
            }
            selected.append(row_out)
            if not is_auto_done:
                suggestions.append({
                    "receipt": c["receipt"],
                    "marka": c.get("marka"),
                    "suggestion": f"Load {desired_ctn}/{int(avail_ctn)} CTN ({round(desired_cbm, 2)} CBM)",
                    "confidence": entry["confidence"],
                    "error_rate": entry["error_rate"],
                    "reason": " • ".join(reason_parts) + " (Below 95% conf / 4% err auto-Done gate)",
                })

            cur_cbm += desired_cbm
            cur_wt += desired_wt
            cur_ctn += desired_ctn

        result = {
            "plan_alias": plan_alias,
            "warehouse_group": warehouse_group,
            "generated_at": datetime.now().isoformat(timespec="seconds"),
            "selected_items": selected,
            "totals": {
                "items": len(selected),
                "total_ctn": int(cur_ctn),
                "total_cbm": round(cur_cbm, 3),
                "cbm_utilization_pct": round((cur_cbm / target_cbm) * 100, 1),
                "total_weight_kg": round(cur_wt, 2),
                "payload_utilization_pct": round((cur_wt / max_wt) * 100, 1),
                "auto_done_count": sum(1 for s in selected if s["status"] == "Done"),
                "needs_review_count": sum(1 for s in selected if s["status"] == "Needs Review"),
            },
            "suggestions": suggestions,
        }

        if save_snapshot:
            self._save_snapshot(plan_alias, result)

        return result

    @staticmethod
    def _save_snapshot(plan_alias, plan_result):
        snaps = {}
        if os.path.exists(PREDICTION_SNAPSHOTS_PATH):
            try:
                with open(PREDICTION_SNAPSHOTS_PATH, "r", encoding="utf-8") as f:
                    snaps = json.load(f)
            except Exception:
                snaps = {}
        snaps[plan_alias] = plan_result
        with open(PREDICTION_SNAPSHOTS_PATH, "w", encoding="utf-8") as f:
            json.dump(snaps, f, ensure_ascii=False, indent=2)

    def learn_from_uploaded_plan(
        self,
        plan_alias,
        actual_loaded_items,
        pre_load_candidates,
        warehouse_group="GUANGZHOU_GROUP",
        mode="auto",  # 'method_a' (predicted before) or 'method_b' (direct upload shadow)
    ):
        """
        Unified Learning Loop for BOTH Method A and Method B:
          - Method A: Loads saved prediction snapshot for plan_alias and diffs vs actual_loaded_items.
          - Method B: Runs Shadow Prediction on pre_load_candidates and diffs vs actual_loaded_items.
        Generates Change Remarks explaining why actual data changed, updates weights, and retrains LightGBM.
        """
        predicted_plan = None
        if os.path.exists(PREDICTION_SNAPSHOTS_PATH):
            try:
                with open(PREDICTION_SNAPSHOTS_PATH, "r", encoding="utf-8") as f:
                    snaps = json.load(f)
                predicted_plan = snaps.get(plan_alias)
            except Exception:
                predicted_plan = None

        if predicted_plan is None:
            learning_method = "Method B (Direct Upload -> Shadow Prediction)"
            predicted_plan = self.predict_loading_list(
                pre_load_candidates,
                warehouse_group=warehouse_group,
                plan_alias=f"SHADOW_{plan_alias}",
                save_snapshot=False,
            )
        else:
            learning_method = "Method A (System Predicted -> User Reviewed -> Uploaded)"

        pred_map = {str(it["receipt"]): it for it in predicted_plan.get("selected_items", [])}
        actual_map = {str(it["receipt"]): it for it in actual_loaded_items}

        matched = []
        split_changed = []
        dropped = []
        added = []
        remarks = []
        training_samples = []

        # Diff Predicted vs Actual
        for r_no, p_it in pred_map.items():
            if r_no in actual_map:
                a_it = actual_map[r_no]
                p_ctn = int(p_it["planned_ctn"])
                a_ctn = int(float(a_it.get("ctn") or a_it.get("planned_ctn") or 0))
                if p_ctn == a_ctn:
                    matched.append(r_no)
                else:
                    split_changed.append((r_no, p_ctn, a_ctn))
                    remarks.append(
                        f"QTY_CHANGED [{r_no} | {p_it.get('marka')}]: Predicted {p_ctn} CTN -> Actual {a_ctn} CTN "
                        f"({'held balance in WH' if a_ctn < p_ctn else 'loaded extra cartons'})."
                    )
                training_samples.append({"features": p_it["features"], "label": 1})
            else:
                dropped.append(r_no)
                remarks.append(
                    f"DROPPED_BY_USER [{r_no} | {p_it.get('marka')}]: System predicted {p_it['planned_ctn']} CTN, "
                    f"user excluded it (party hold / risk / space override)."
                )
                training_samples.append({"features": p_it["features"], "label": 0})

        cand_map = {str(c["receipt"]): c for c in pre_load_candidates}
        for r_no, a_it in actual_map.items():
            if r_no not in pred_map:
                added.append(r_no)
                c_src = cand_map.get(r_no, a_it)
                c_src_copy = dict(c_src)
                c_src_copy["warehouse_group"] = warehouse_group
                feat = self._featurize_row(c_src_copy)
                training_samples.append({"features": feat, "label": 1})
                remarks.append(
                    f"ADDED_BY_USER [{r_no} | {a_it.get('marka')}]: User added {a_it.get('ctn') or a_it.get('planned_ctn')} CTN "
                    f"not in top prediction (priority Marka / filler / urgent dispatch)."
                )

            # Update Marka & Item priors online
            mk = norm_text(a_it.get("marka"))
            if mk:
                ms = self.marka_stats.setdefault(mk, {"loads": 0, "unloaded": 0, "total_seen": 0, "load_rate": 0.5, "avg_split_frac": 1.0})
                ms["loads"] += 1
                ms["total_seen"] += 1
                ms["load_rate"] = round((ms["loads"] + 1.0) / (ms["total_seen"] + 2.0), 4)

        total_union = max(len(set(pred_map.keys()) | set(actual_map.keys())), 1)
        exact_match_rate = len(matched) / total_union
        error_rate = round(1.0 - (len(matched) + 0.5 * len(split_changed)) / total_union, 4)
        self.rolling_errors.append(error_rate)

        feedback_entry = {
            "timestamp": datetime.now().isoformat(timespec="seconds"),
            "plan_alias": plan_alias,
            "learning_method": learning_method,
            "warehouse_group": warehouse_group,
            "matched_count": len(matched),
            "split_changed_count": len(split_changed),
            "dropped_count": len(dropped),
            "added_count": len(added),
            "exact_match_rate": round(exact_match_rate, 4),
            "error_rate": error_rate,
            "remarks": remarks,
            "training_samples": training_samples,
        }

        with open(LOADING_FEEDBACK_LOG, "a", encoding="utf-8") as f:
            f.write(json.dumps(feedback_entry, ensure_ascii=False) + "\n")

        # Retrain LightGBM with newly logged samples so next prediction improves immediately
        self.train_from_datasets()

        return feedback_entry

    def save(self, path=LOADING_MODEL_PATH):
        with open(path, "wb") as f:
            pickle.dump(self, f)

    @classmethod
    def load(cls, path=LOADING_MODEL_PATH):
        with open(path, "rb") as f:
            return pickle.load(f)
