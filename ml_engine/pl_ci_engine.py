import os
import re
import json
from collections import Counter, defaultdict
from statistics import median

from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity

from .config import (
    ARTIFACTS_DIR,
    AUTO_APPLY_MIN_CONFIDENCE,
    AUTO_APPLY_MAX_ERROR,
    MIN_SAMPLES_FOR_AUTO_DONE,
)
from .parsers import (
    norm_text,
    norm_cn,
    parse_eway_bills,
    parse_boe_items,
    parse_stof_containers,
    parse_chinese_loading_plans,
    parse_warehouse_stock,
)

PL_CI_MODEL_PATH = os.path.join(ARTIFACTS_DIR, "pl_ci_model.json")


class PackingInvoiceModel:
    """
    Self-learning Packing List + Commercial Invoice + BOE perfection model.
    - Learns Raw/Chinese -> Customs Invoice Name, HSN, UQC, Rate, and Net/Gross ratio.
    - Enforces Confidence >= 95% AND Error <= 4% before auto-applying changes and marking 'Done'.
    - Generates structured Change Remarks ('why actual data changed') and Suggestions.
    """

    def __init__(self):
        self.cn_to_en = {}             # cn_name -> {target, conf, err, samples}
        self.raw_to_customs = {}       # raw_en -> {target, conf, err, samples, reason}
        self.mark_raw_to_customs = {}  # (mark, raw_en) -> {target, conf, err, samples}
        self.customs_specs = {}        # customs_name -> {hsn, hsn_conf, hsn_err, uqc, uqc_conf, rate_median, rate_err, net_ratio_median, net_ratio_err, samples}
        self.feedback_history = []
        self.stats = {}
        self._vectorizer = None
        self._corpus_keys = []
        self._corpus_matrix = None

    def _build_similarity_index(self):
        keys = sorted(set(self.raw_to_customs.keys()) | set(self.customs_specs.keys()))
        self._corpus_keys = keys
        if keys:
            self._vectorizer = TfidfVectorizer(analyzer="char_wb", ngram_range=(2, 4))
            self._corpus_matrix = self._vectorizer.fit_transform(keys)

    @staticmethod
    def _calc_categorical_metrics(counter: Counter):
        total = sum(counter.values())
        if total == 0:
            return "", 0.0, 1.0, 0
        top_val, top_cnt = counter.most_common(1)[0]
        # Empirical agreement + Laplace guard so tiny samples (<3) cannot exceed 95%
        raw_conf = top_cnt / total
        # Conservative lower confidence bound for small sample sizes
        effective_conf = raw_conf * (total / (total + 0.15)) if total >= MIN_SAMPLES_FOR_AUTO_DONE else raw_conf * (total / (total + 1.0))
        err_rate = 1.0 - raw_conf
        return top_val, round(effective_conf, 4), round(err_rate, 4), total

    @staticmethod
    def _calc_numeric_metrics(values):
        clean = [float(v) for v in values if v is not None and float(v) > 0]
        if not clean:
            return None, 0.0, 1.0, 0
        med = median(clean)
        if med <= 0:
            return None, 0.0, 1.0, len(clean)
        rel_errors = [abs(v - med) / med for v in clean]
        mean_rel_err = sum(rel_errors) / len(rel_errors)
        within_tol = sum(1 for e in rel_errors if e <= 0.10) / len(rel_errors)
        n = len(clean)
        conf = within_tol * (n / (n + 0.15)) if n >= MIN_SAMPLES_FOR_AUTO_DONE else within_tol * (n / (n + 1.0))
        return round(med, 4), round(conf, 4), round(mean_rel_err, 4), n

    def train_from_datasets(self):
        stof = parse_stof_containers()
        eway = parse_eway_bills()
        boe = parse_boe_items()
        cn_rows, _ = parse_chinese_loading_plans()
        stock_rows = parse_warehouse_stock()

        # 1. Chinese -> English mapping from Rama + Stock
        cn_en_counts = defaultdict(Counter)
        for r in cn_rows:
            if r["cn_name"] and r["en_name"]:
                cn_en_counts[r["cn_name"]][norm_text(r["en_name"])] += 1
        for r in stock_rows:
            if r["cn_name"] and r["en_name"]:
                cn_en_counts[r["cn_name"]][norm_text(r["en_name"])] += 1

        self.cn_to_en = {}
        for cn, cnt in cn_en_counts.items():
            target, conf, err, tot = self._calc_categorical_metrics(cnt)
            self.cn_to_en[cn] = {"target": target, "conf": conf, "err": err, "samples": tot}

        # 2. Match Raw XLSX -> PL -> IN inside each STOF container
        pl_by_folder = defaultdict(list)
        for p in stof["pl_records"]:
            pl_by_folder[p["folder"]].append(p)

        in_by_folder = defaultdict(list)
        for ir in stof["in_records"]:
            in_by_folder[ir["folder"]].append(ir)

        raw_to_in = defaultdict(Counter)
        mark_raw_to_in = defaultdict(Counter)
        spec_hsn = defaultdict(Counter)
        spec_uqc = defaultdict(Counter)
        spec_rates = defaultdict(list)
        spec_net_ratios = defaultdict(list)

        # Seed HSN & UQC from EWAY_BILL.json and BOE PDFs
        for ew in eway:
            p = ew["product"]
            if ew["hsn"]:
                spec_hsn[p][ew["hsn"]] += 1
            if ew["uqc"]:
                spec_uqc[p][ew["uqc"]] += 1
        for b in boe:
            p = b["product"]
            if b["hsn"]:
                spec_hsn[p][b["hsn"]] += 1
            if b["uqc"]:
                spec_uqc[p][b["uqc"]] += 1

        # Seed Invoice rates & UQC from IN-*.pdf
        for ir in stof["in_records"]:
            p = ir["product"]
            if ir["unit"]:
                spec_uqc[p][ir["unit"]] += 1
            if ir["rate"] and ir["rate"] > 0:
                spec_rates[p].append(ir["rate"])

        matched_pairs = 0
        for rr in stof["raw_records"]:
            f = rr["folder"]
            raw_item = rr["raw_item"]
            mark = rr["mark"]

            ratio = (rr["net"] / rr["gross"]) if (rr["gross"] > 0 and rr["net"] > 0 and 0.3 <= rr["net"] / rr["gross"] <= 1.0) else None
            if ratio:
                spec_net_ratios[raw_item].append(ratio)
            if rr["rate"] and rr["rate"] > 0:
                spec_rates[raw_item].append(rr["rate"])
            if rr["uqc"]:
                spec_uqc[raw_item][rr["uqc"]] += 1

            # Match to PL by CTN & Net Weight
            matched_pl = None
            for p in pl_by_folder.get(f, []):
                if rr["ctn"] and abs(p["ctn"] - rr["ctn"]) < 0.01 and rr["net"] and abs(p["net_wt"] - rr["net"]) < 0.5:
                    matched_pl = p
                    break

            if matched_pl:
                desc = matched_pl["mark_desc"]
                if mark and desc.startswith(mark + " "):
                    desc = desc[len(mark) + 1:].strip()

                matched_in = None
                for ir in in_by_folder.get(f, []):
                    if ir["product"] in desc or desc in ir["product"]:
                        matched_in = ir
                        break

                final_name = matched_in["product"] if matched_in else desc
                if final_name:
                    matched_pairs += 1
                    raw_to_in[raw_item][final_name] += 1
                    if mark:
                        mark_raw_to_in[f"{mark}|||{raw_item}"][final_name] += 1
                    if ratio:
                        spec_net_ratios[final_name].append(ratio)
                    if matched_in and matched_in["rate"] > 0:
                        spec_rates[final_name].append(matched_in["rate"])
                    if rr["uqc"]:
                        spec_uqc[final_name][rr["uqc"]] += 1

        # Build learned Raw -> Customs tables
        self.raw_to_customs = {}
        for raw_item, cnt in raw_to_in.items():
            target, conf, err, tot = self._calc_categorical_metrics(cnt)
            reason = self._classify_name_change_reason(raw_item, target)
            self.raw_to_customs[raw_item] = {
                "target": target,
                "conf": conf,
                "err": err,
                "samples": tot,
                "reason": reason,
            }

        self.mark_raw_to_customs = {}
        for mk, cnt in mark_raw_to_in.items():
            target, conf, err, tot = self._calc_categorical_metrics(cnt)
            self.mark_raw_to_customs[mk] = {
                "target": target,
                "conf": conf,
                "err": err,
                "samples": tot,
            }

        # Build Customs Specs table (HSN, UQC, Rate, Net/Gross ratio)
        all_products = set(spec_hsn.keys()) | set(spec_uqc.keys()) | set(spec_rates.keys()) | set(spec_net_ratios.keys())
        self.customs_specs = {}
        for prod in all_products:
            hsn, hsn_conf, hsn_err, hsn_n = self._calc_categorical_metrics(spec_hsn.get(prod, Counter()))
            uqc, uqc_conf, uqc_err, uqc_n = self._calc_categorical_metrics(spec_uqc.get(prod, Counter()))
            rate_med, rate_conf, rate_err, rate_n = self._calc_numeric_metrics(spec_rates.get(prod, []))
            ratio_med, ratio_conf, ratio_err, ratio_n = self._calc_numeric_metrics(spec_net_ratios.get(prod, []))
            self.customs_specs[prod] = {
                "hsn": hsn,
                "hsn_conf": hsn_conf,
                "hsn_err": hsn_err,
                "hsn_samples": hsn_n,
                "uqc": uqc,
                "uqc_conf": uqc_conf,
                "uqc_err": uqc_err,
                "rate_median": rate_med,
                "rate_conf": rate_conf,
                "rate_err": rate_err,
                "net_ratio_median": ratio_med,
                "net_ratio_conf": ratio_conf,
                "net_ratio_err": ratio_err,
            }

        self._build_similarity_index()

        auto_done_names = sum(
            1 for v in self.raw_to_customs.values()
            if v["conf"] >= AUTO_APPLY_MIN_CONFIDENCE and v["err"] <= AUTO_APPLY_MAX_ERROR
        )
        auto_done_hsn = sum(
            1 for v in self.customs_specs.values()
            if v["hsn"] and v["hsn_conf"] >= AUTO_APPLY_MIN_CONFIDENCE and v["hsn_err"] <= AUTO_APPLY_MAX_ERROR
        )

        self.stats = {
            "stof_raw_rows": len(stof["raw_records"]),
            "stof_pl_rows": len(stof["pl_records"]),
            "stof_in_rows": len(stof["in_records"]),
            "eway_items": len(eway),
            "boe_items": len(boe),
            "matched_raw_to_in_pairs": matched_pairs,
            "unique_cn_to_en": len(self.cn_to_en),
            "unique_raw_to_customs": len(self.raw_to_customs),
            "unique_customs_specs": len(self.customs_specs),
            "auto_done_name_rules": auto_done_names,
            "auto_done_hsn_rules": auto_done_hsn,
        }
        return self.stats

    @staticmethod
    def _classify_name_change_reason(raw_item, final_item):
        if raw_item == final_item:
            return "EXACT_MATCH: Raw description already matches verified Customs/Invoice description."
        if re.search(r"R-\d{6,}", final_item) and not re.search(r"R-\d{6,}", raw_item):
            bis = re.search(r"(R-\d{6,})", final_item).group(1)
            return f"BIS_COMPLIANCE: Appended mandatory BIS Registration {bis} from Invoice/BOE ground truth."
        if "GUARD" in final_item and "GLASS" in raw_item:
            return "CUSTOMS_GROUPING: Standardized tempered/UV glass wording to Customs tariff description 'PLASTIC SCREEN GUARD'."
        if "SHOWPIECE" in final_item or "SHOW PIECE" in final_item:
            return "CUSTOMS_DESCRIPTION_RULE: Normalized item to Customs clearance category 'DECORATION SHOWPIECE'."
        return f"INVOICE_STANDARDIZATION: Aligned raw warehouse name '{raw_item}' to verified Commercial Invoice term '{final_item}'."

    def _fuzzy_lookup_spec_key(self, text_key):
        if not text_key or self._vectorizer is None or self._corpus_matrix is None:
            return None, 0.0
        vec = self._vectorizer.transform([text_key])
        sims = cosine_similarity(vec, self._corpus_matrix).flatten()
        if sims.size == 0:
            return None, 0.0
        best_idx = int(sims.argmax())
        return self._corpus_keys[best_idx], float(sims[best_idx])

    def predict_item(self, raw_en="", cn_name="", marka="", gross_wt=0.0, ctn=1.0, existing_hsn="", existing_rate=None):
        """
        Predict perfected Packing List & Invoice fields for a single item.
        Strictly applies changes + marks 'Done' ONLY when Confidence >= 95% AND Error <= 4%.
        Otherwise leaves original data intact and returns a Suggestion + 'Needs Review'.
        """
        raw_en_n = norm_text(raw_en)
        cn_n = norm_cn(cn_name)
        marka_n = norm_text(marka)

        remarks = []
        suggestions = []

        # Step 1: Resolve Chinese -> English if English is missing or generic
        working_en = raw_en_n
        if cn_n and cn_n in self.cn_to_en:
            cn_rule = self.cn_to_en[cn_n]
            if not working_en or working_en == "GENERAL MERCHANDISE":
                if cn_rule["conf"] >= AUTO_APPLY_MIN_CONFIDENCE and cn_rule["err"] <= AUTO_APPLY_MAX_ERROR:
                    working_en = cn_rule["target"]
                    remarks.append(
                        f"CN_TO_EN_AUTO (Conf {cn_rule['conf']*100:.1f}%, Err {cn_rule['err']*100:.1f}%): "
                        f"Translated '{cn_n}' -> '{working_en}'."
                    )
                else:
                    suggestions.append({
                        "field": "english_name",
                        "current": working_en or cn_n,
                        "suggested": cn_rule["target"],
                        "confidence": cn_rule["conf"],
                        "error_rate": cn_rule["err"],
                        "reason": f"Historical CN->EN mapping ({cn_rule['samples']} samples) below 95%/4% auto gate.",
                    })

        # Step 2: Resolve Raw EN -> Customs Invoice Name
        mk_key = f"{marka_n}|||{working_en}" if marka_n and working_en else ""
        rule = None
        if mk_key and mk_key in self.mark_raw_to_customs and self.mark_raw_to_customs[mk_key]["samples"] >= MIN_SAMPLES_FOR_AUTO_DONE:
            rule = self.mark_raw_to_customs[mk_key]
            rule_reason = self._classify_name_change_reason(working_en, rule["target"])
        elif working_en in self.raw_to_customs:
            rule = self.raw_to_customs[working_en]
            rule_reason = rule["reason"]
        else:
            rule_reason = ""

        final_name = working_en or cn_n
        name_done = False
        name_conf = 0.0
        name_err = 1.0

        if rule:
            name_conf = rule["conf"]
            name_err = rule["err"]
            if name_conf >= AUTO_APPLY_MIN_CONFIDENCE and name_err <= AUTO_APPLY_MAX_ERROR:
                if rule["target"] != working_en:
                    remarks.append(
                        f"NAME_AUTO_PERFECTED (Conf {name_conf*100:.1f}%, Err {name_err*100:.1f}%): {rule_reason}"
                    )
                final_name = rule["target"]
                name_done = True
            else:
                if rule["target"] != working_en:
                    suggestions.append({
                        "field": "customs_name",
                        "current": working_en,
                        "suggested": rule["target"],
                        "confidence": name_conf,
                        "error_rate": name_err,
                        "reason": rule_reason,
                    })
        else:
            fuzzy_key, sim = self._fuzzy_lookup_spec_key(working_en)
            if fuzzy_key and sim >= 0.55:
                sug_name = self.raw_to_customs.get(fuzzy_key, {}).get("target", fuzzy_key)
                suggestions.append({
                    "field": "customs_name",
                    "current": working_en,
                    "suggested": sug_name,
                    "confidence": round(sim * 0.90, 4),  # Fuzzy match capped < 95%
                    "error_rate": round(1.0 - sim * 0.90, 4),
                    "reason": f"Fuzzy similarity ({sim*100:.1f}%) to verified item '{fuzzy_key}' — requires human review.",
                })

        # Step 3: Resolve HSN, UQC, Clearance Rate, Net Weight from Customs Specs
        spec = self.customs_specs.get(final_name) or self.customs_specs.get(working_en)
        suggested_target_name = rule["target"] if (rule and rule["target"] != final_name) else (
            next((s["suggested"] for s in suggestions if s["field"] == "customs_name"), None)
        )
        sug_spec = self.customs_specs.get(suggested_target_name) if suggested_target_name else None
        if not spec and sug_spec:
            spec = sug_spec
        elif spec and not spec.get("hsn") and sug_spec and sug_spec.get("hsn"):
            # Carry HSN suggestion from canonical Customs target without auto-applying
            spec = dict(spec)
            spec["hsn"] = sug_spec["hsn"]
            spec["hsn_conf"] = min(sug_spec["hsn_conf"], 0.90)  # Cap < 95% because name itself was not auto-Done
            spec["hsn_err"] = sug_spec["hsn_err"]
            spec["hsn_samples"] = sug_spec["hsn_samples"]
        final_hsn = existing_hsn
        final_uqc = ""
        final_rate = existing_rate
        final_net_wt = round(gross_wt * 0.90, 2) if gross_wt else 0.0
        hsn_done = False

        if spec:
            # HSN Gate
            if spec["hsn"]:
                if spec["hsn_conf"] >= AUTO_APPLY_MIN_CONFIDENCE and spec["hsn_err"] <= AUTO_APPLY_MAX_ERROR:
                    if existing_hsn and existing_hsn != spec["hsn"]:
                        remarks.append(
                            f"HSN_AUTO_CORRECTED (Conf {spec['hsn_conf']*100:.1f}%, Err {spec['hsn_err']*100:.1f}%): "
                            f"Updated HSN {existing_hsn} -> {spec['hsn']}."
                        )
                    final_hsn = spec["hsn"]
                    hsn_done = True
                else:
                    suggestions.append({
                        "field": "hsn_code",
                        "current": existing_hsn or "-",
                        "suggested": spec["hsn"],
                        "confidence": spec["hsn_conf"],
                        "error_rate": spec["hsn_err"],
                        "reason": f"HSN {spec['hsn']} observed in {spec['hsn_samples']} EWAY/BOE records (below 95%/4% auto gate).",
                    })

            # UQC Gate
            if spec["uqc"]:
                if spec["uqc_conf"] >= AUTO_APPLY_MIN_CONFIDENCE and spec["uqc_err"] <= AUTO_APPLY_MAX_ERROR:
                    final_uqc = spec["uqc"]
                else:
                    suggestions.append({
                        "field": "uqc",
                        "current": "-",
                        "suggested": spec["uqc"],
                        "confidence": spec["uqc_conf"],
                        "error_rate": spec["uqc_err"],
                        "reason": "Predicted unit of quantity from historical invoices.",
                    })

            # Rate Gate
            if spec["rate_median"] is not None:
                if spec["rate_conf"] >= AUTO_APPLY_MIN_CONFIDENCE and spec["rate_err"] <= AUTO_APPLY_MAX_ERROR:
                    if existing_rate and abs(existing_rate - spec["rate_median"]) / max(spec["rate_median"], 1e-6) > 0.01:
                        remarks.append(
                            f"RATE_AUTO_CALIBRATED (Conf {spec['rate_conf']*100:.1f}%, Err {spec['rate_err']*100:.1f}%): "
                            f"Adjusted unit rate ${existing_rate} -> ${spec['rate_median']}."
                        )
                    final_rate = spec["rate_median"]
                else:
                    suggestions.append({
                        "field": "unit_rate_usd",
                        "current": existing_rate,
                        "suggested": spec["rate_median"],
                        "confidence": spec["rate_conf"],
                        "error_rate": spec["rate_err"],
                        "reason": "Historical invoice clearance rate estimate (below 95%/4% auto gate).",
                    })

            # Net/Gross Weight Ratio Gate
            if gross_wt and spec["net_ratio_median"] is not None:
                if spec["net_ratio_conf"] >= AUTO_APPLY_MIN_CONFIDENCE and spec["net_ratio_err"] <= AUTO_APPLY_MAX_ERROR:
                    final_net_wt = round(gross_wt * spec["net_ratio_median"], 2)

        overall_status = "Done" if (name_done and hsn_done) else "Needs Review"
        return {
            "raw_en": raw_en_n,
            "cn_name": cn_n,
            "marka": marka_n,
            "final_customs_name": final_name,
            "final_hsn": final_hsn,
            "final_uqc": final_uqc or "KGS",
            "final_rate_usd": final_rate,
            "final_net_wt": final_net_wt,
            "status": overall_status,
            "name_confidence": name_conf,
            "name_error_rate": name_err,
            "hsn_confidence": spec["hsn_conf"] if spec else 0.0,
            "hsn_error_rate": spec["hsn_err"] if spec else 1.0,
            "remarks": remarks,
            "suggestions": suggestions,
        }

    def learn_from_actual(self, raw_en, actual_customs_name, actual_hsn, actual_uqc="KGS", actual_rate=None, cn_name="", marka=""):
        """
        Online update when user submits/verifies an actual Packing List / Commercial Invoice / BOE.
        Generates diff remarks explaining why actual changed vs prediction and updates learned rules.
        """
        pred = self.predict_item(raw_en=raw_en, cn_name=cn_name, marka=marka)
        actual_name_n = norm_text(actual_customs_name)
        raw_n = norm_text(raw_en)
        diffs = []

        if pred["final_customs_name"] != actual_name_n:
            diffs.append(f"Name changed '{pred['final_customs_name']}' -> '{actual_name_n}'")
        if pred["final_hsn"] and actual_hsn and pred["final_hsn"] != actual_hsn:
            diffs.append(f"HSN changed '{pred['final_hsn']}' -> '{actual_hsn}'")
        if pred["final_rate_usd"] and actual_rate and abs(pred["final_rate_usd"] - actual_rate) > 0.01:
            diffs.append(f"Rate changed {pred['final_rate_usd']} -> {actual_rate}")

        # Update raw_to_customs incrementally
        if raw_n and actual_name_n:
            prev = self.raw_to_customs.get(raw_n)
            if prev and prev["target"] == actual_name_n:
                n = prev["samples"] + 1
                raw_acc = (1.0 - prev["err"]) * prev["samples"] + 1.0
                acc = raw_acc / n
                self.raw_to_customs[raw_n] = {
                    "target": actual_name_n,
                    "conf": round(acc * (n / (n + 0.15)) if n >= MIN_SAMPLES_FOR_AUTO_DONE else acc * (n / (n + 1.0)), 4),
                    "err": round(1.0 - acc, 4),
                    "samples": n,
                    "reason": self._classify_name_change_reason(raw_n, actual_name_n),
                }
            else:
                self.raw_to_customs[raw_n] = {
                    "target": actual_name_n,
                    "conf": 0.5,
                    "err": 0.0,
                    "samples": 1,
                    "reason": self._classify_name_change_reason(raw_n, actual_name_n),
                }

        # Update HSN spec
        if actual_name_n and actual_hsn:
            sp = self.customs_specs.setdefault(actual_name_n, {
                "hsn": actual_hsn, "hsn_conf": 0.5, "hsn_err": 0.0, "hsn_samples": 0,
                "uqc": actual_uqc, "uqc_conf": 0.5, "uqc_err": 0.0,
                "rate_median": actual_rate, "rate_conf": 0.5, "rate_err": 0.0,
                "net_ratio_median": 0.90, "net_ratio_conf": 0.5, "net_ratio_err": 0.05,
            })
            if sp["hsn"] == actual_hsn:
                n = sp.get("hsn_samples", 0) + 1
                acc = ((1.0 - sp["hsn_err"]) * max(n - 1, 0) + 1.0) / n
                sp["hsn_samples"] = n
                sp["hsn_err"] = round(1.0 - acc, 4)
                sp["hsn_conf"] = round(acc * (n / (n + 0.15)) if n >= MIN_SAMPLES_FOR_AUTO_DONE else acc * (n / (n + 1.0)), 4)

        self.feedback_history.append({
            "raw_en": raw_n,
            "actual_customs_name": actual_name_n,
            "actual_hsn": actual_hsn,
            "diffs": diffs,
        })
        self._build_similarity_index()
        return diffs

    @staticmethod
    def club_packing_list(rows):
        """
        Consolidates repeating Packing List lines that share the same
        (MARK / PARTY, PRODUCT NAME (CUSTOMS), HSN CODE, UNIT).
        Summing TOTAL CTN, TOTAL PCS, BILLING QTY, NET WT, GROSS WT, and CBM,
        while preserving source receipt numbers for traceability.
        """
        grouped = {}
        order = []
        for idx, r in enumerate(rows):
            marka = norm_text(r.get("marka") or r.get("mark"))
            prod = norm_text(r.get("final_customs_name") or r.get("product_name") or r.get("en_name"))
            hsn = str(r.get("final_hsn") or r.get("hsn") or "").strip()
            unit = norm_text(r.get("final_uqc") or r.get("unit") or r.get("uqc") or "PCS")
            cn_name = norm_cn(r.get("cn_name") or r.get("orig_cn") or "")
            key = (marka, prod, hsn, unit)

            ctn = float(r.get("ctn") or r.get("total_ctn") or 0.0)
            pcs = float(r.get("pcs") or r.get("total_pcs") or 0.0)
            bill_qty = float(r.get("billing_qty") if r.get("billing_qty") is not None else pcs)
            net_wt = float(r.get("final_net_wt") if r.get("final_net_wt") is not None else (r.get("net_wt") or 0.0))
            gross_wt = float(r.get("gross_wt") or 0.0)
            cbm = float(r.get("cbm") or 0.0)
            receipt = str(r.get("receipt") or "").strip()

            if key not in grouped:
                grouped[key] = {
                    "marka": marka,
                    "cn_name": cn_name,
                    "product_name": prod,
                    "hsn": hsn,
                    "unit": unit,
                    "total_ctn": ctn,
                    "total_pcs": pcs,
                    "billing_qty": bill_qty,
                    "net_wt": net_wt,
                    "gross_wt": gross_wt,
                    "cbm": cbm,
                    "rate_usd": r.get("final_rate_usd") or r.get("rate_usd"),
                    "merged_rows": 1,
                    "receipts": [receipt] if receipt else [],
                    "remarks": list(r.get("remarks") or []),
                }
                order.append(key)
            else:
                g = grouped[key]
                g["total_ctn"] += ctn
                g["total_pcs"] += pcs
                g["billing_qty"] += bill_qty
                g["net_wt"] += net_wt
                g["gross_wt"] += gross_wt
                g["cbm"] += cbm
                g["merged_rows"] += 1
                if receipt and receipt not in g["receipts"]:
                    g["receipts"].append(receipt)

        clubbed = []
        for k in order:
            g = grouped[k]
            g["total_ctn"] = int(round(g["total_ctn"])) if float(g["total_ctn"]).is_integer() else round(g["total_ctn"], 2)
            g["total_pcs"] = int(round(g["total_pcs"])) if float(g["total_pcs"]).is_integer() else round(g["total_pcs"], 2)
            g["billing_qty"] = int(round(g["billing_qty"])) if float(g["billing_qty"]).is_integer() else round(g["billing_qty"], 2)
            g["net_wt"] = round(g["net_wt"], 2)
            g["gross_wt"] = round(g["gross_wt"], 2)
            g["cbm"] = round(g["cbm"], 3)
            if g["merged_rows"] > 1:
                g["remarks"].append(
                    f"CLUBBED_PL_LINES: Merged {g['merged_rows']} repeating rows "
                    f"({g['marka']} | {g['product_name']} | {g['hsn']}) -> {g['total_ctn']} CTN, {g['total_pcs']} {g['unit']}."
                )
            clubbed.append(g)
        return clubbed

    @staticmethod
    def adjust_to_target_usd(rows, target_total_usd):
        """
        Scales per-unit clearance USD rates across Packing List / Invoice lines so that
        the total shipment invoice value matches target_total_usd, logging adjustment remarks.
        """
        if not rows or not target_total_usd or float(target_total_usd) <= 0:
            return rows
        target = float(target_total_usd)

        def _bill_qty(r):
            unit = norm_text(r.get("unit") or r.get("final_uqc") or r.get("uqc") or "PCS")
            if unit == "KGS":
                return max(0.01, float(r.get("net_wt") or r.get("final_net_wt") or 0.0))
            if unit == "DOZ":
                return max(0.01, float(r.get("billing_qty") or r.get("total_pcs") or r.get("qty") or 1.0) / 12.0)
            return max(1.0, float(r.get("billing_qty") or r.get("total_pcs") or r.get("qty") or r.get("ctn") or 1.0))

        bqs = [_bill_qty(r) for r in rows]
        cur_tot = sum(bqs[i] * max(0.01, float(rows[i].get("rate_usd") or rows[i].get("final_rate_usd") or 1.0)) for i in range(len(rows)))
        if cur_tot <= 0:
            return rows

        scale = target / cur_tot
        adjusted = []
        for i, r in enumerate(rows):
            old_rate = float(r.get("rate_usd") or r.get("final_rate_usd") or 1.0)
            new_rate = max(0.01, round(old_rate * scale, 3))
            item = dict(r)
            item["rate_usd"] = new_rate
            item["amount_usd"] = round(bqs[i] * new_rate, 2)
            item_remarks = list(item.get("remarks") or [])
            item_remarks.append(
                f"TARGET_USD_ADJUST: Rate ${old_rate:.3f} -> ${new_rate:.3f} (Shipment Target ${target:.2f})"
            )
            item["remarks"] = item_remarks
            adjusted.append(item)

        # Balance residual cents on largest billing-qty item
        max_idx = max(range(len(bqs)), key=lambda i: bqs[i])
        running = sum(bqs[i] * adjusted[i]["rate_usd"] for i in range(len(adjusted)))
        residual = target - running
        if bqs[max_idx] > 0 and abs(residual) >= 0.01:
            bal_rate = max(0.01, round(adjusted[max_idx]["rate_usd"] + residual / bqs[max_idx], 4))
            adjusted[max_idx]["rate_usd"] = bal_rate
            adjusted[max_idx]["amount_usd"] = round(bqs[max_idx] * bal_rate, 2)

        return adjusted

    @staticmethod
    def club_commercial_invoice(pl_rows):
        """
        Consolidates Packing List lines into Commercial Invoice lines by
        (PRODUCT NAME (CUSTOMS), HSN CODE, UNIT, RATE), matching real STOF IN-*.pdf format.
        """
        grouped = {}
        order = []
        for r in pl_rows:
            prod = norm_text(r.get("product_name") or r.get("final_customs_name"))
            hsn = str(r.get("hsn") or r.get("final_hsn") or "").strip()
            unit = norm_text(r.get("unit") or r.get("final_uqc") or "PCS")
            rate = r.get("rate_usd") if r.get("rate_usd") is not None else r.get("final_rate_usd")
            rate_key = round(float(rate), 4) if rate is not None else None
            key = (prod, hsn, unit, rate_key)

            net_wt = float(r.get("net_wt") or 0.0)
            qty = float(r.get("billing_qty") if r.get("billing_qty") is not None else (r.get("total_pcs") or 0.0))
            ctn = float(r.get("total_ctn") or 0.0)

            if key not in grouped:
                grouped[key] = {
                    "product_name": prod,
                    "hsn": hsn,
                    "unit": unit,
                    "net_wt": net_wt,
                    "quantity": qty,
                    "total_ctn": ctn,
                    "rate_usd": rate_key,
                    "amount_usd": round(qty * rate_key, 2) if rate_key is not None else None,
                    "merged_pl_lines": 1,
                }
                order.append(key)
            else:
                g = grouped[key]
                g["net_wt"] += net_wt
                g["quantity"] += qty
                g["total_ctn"] += ctn
                g["merged_pl_lines"] += 1
                if rate_key is not None:
                    g["amount_usd"] = round(g["quantity"] * rate_key, 2)

        invoice_lines = []
        for k in order:
            g = grouped[k]
            g["net_wt"] = round(g["net_wt"], 2)
            g["quantity"] = int(round(g["quantity"])) if float(g["quantity"]).is_integer() else round(g["quantity"], 2)
            g["total_ctn"] = int(round(g["total_ctn"])) if float(g["total_ctn"]).is_integer() else round(g["total_ctn"], 2)
            invoice_lines.append(g)
        return invoice_lines

    def save(self, path=PL_CI_MODEL_PATH):
        payload = {
            "cn_to_en": self.cn_to_en,
            "raw_to_customs": self.raw_to_customs,
            "mark_raw_to_customs": self.mark_raw_to_customs,
            "customs_specs": self.customs_specs,
            "stats": self.stats,
            "feedback_history": self.feedback_history[-200:],
        }
        with open(path, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False, indent=2)

    @classmethod
    def load(cls, path=PL_CI_MODEL_PATH):
        model = cls()
        with open(path, "r", encoding="utf-8") as f:
            payload = json.load(f)
        model.cn_to_en = payload.get("cn_to_en", {})
        model.raw_to_customs = payload.get("raw_to_customs", {})
        model.mark_raw_to_customs = payload.get("mark_raw_to_customs", {})
        model.customs_specs = payload.get("customs_specs", {})
        model.stats = payload.get("stats", {})
        model.feedback_history = payload.get("feedback_history", [])
        model._build_similarity_index()
        return model
