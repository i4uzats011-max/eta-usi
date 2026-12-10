"""Automated 40ft Container Loading Plan & Risk-Distribution Engine (Python service mirror).

Implements:
- 68.0 CBM target symmetry (+/- 0.5 CBM tolerance) & 28,000 kg max payload constraint
- Multi-Dimensional Knapsack / density-balanced packing (CBM first -> Weight balance second)
- Historical safe-to-risk ratio learning & proportional risk distribution across containers
- Strict internal loading sequence: Zone 1 (FRONT_SAFE) -> Zone 2 (MID_MODERATE) -> Zone 3 (DOOR_RISKY)
- Hard `include_receipts` and `exclude_receipts` overrides
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Sequence

TARGET_CBM = 68.0
CBM_TOLERANCE = 0.5
MAX_WEIGHT_KG = 28000.0
IDEAL_DENSITY = MAX_WEIGHT_KG / TARGET_CBM


@dataclass
class WarehouseReceiptItem:
    receipt_id: str
    receipt: str
    warehouse: str
    commodity: str
    cartons: int
    cbm: float
    weight_kg: float
    risk_score: float = 0.15  # 0.0 .. 1.0
    party: str = ""
    main_marka: str = ""
    date: str = ""
    bis_required: bool = False
    mandatory: bool = False

    @property
    def risk_tier(self) -> str:
        if self.risk_score >= 0.62:
            return "HIGH_RISK"
        if self.risk_score >= 0.30:
            return "MODERATE"
        return "SAFE"


def zone_for_tier(tier: str) -> str:
    if tier == "SAFE":
        return "FRONT_SAFE"
    if tier == "MODERATE":
        return "MID_MODERATE"
    return "DOOR_RISKY"


def learn_historical_risk_ratio(past_containers: Sequence[Dict[str, Any]], target_cbm: float = TARGET_CBM) -> Dict[str, float]:
    """Learn safe-to-risk co-loading ratio from finalized historical containers."""
    ratios: List[float] = []
    for c in past_containers:
        total = float(c.get("total_cbm") or 0.0)
        risky = float(c.get("risky_cbm") or 0.0)
        if total >= 15.0:
            ratios.append((risky / total) * 100.0)
    if ratios:
        ratios.sort()
        learned_risky_pct = max(12.0, min(38.0, round(ratios[min(len(ratios) - 1, int(len(ratios) * 0.65))], 2)))
    else:
        learned_risky_pct = 24.0
    learned_safe_pct = round(100.0 - learned_risky_pct, 2)
    return {
        "containers_analyzed": len(ratios),
        "learned_safe_cbm_pct": learned_safe_pct,
        "learned_risky_cbm_pct": learned_risky_pct,
        "risk_cap_per_container_cbm": round(target_cbm * learned_risky_pct / 100.0, 2),
    }


def optimize_loading_plan(
    inventory: Sequence[WarehouseReceiptItem],
    include_receipts: Optional[Sequence[str]] = None,
    exclude_receipts: Optional[Sequence[str]] = None,
    warehouse_filter: Optional[Sequence[str]] = None,
    mix_warehouses: bool = False,
    container_prefix: Optional[str] = None,
    target_cbm: float = TARGET_CBM,
    max_weight_kg: float = MAX_WEIGHT_KG,
    learned_risk_cap_cbm: Optional[float] = None,
) -> Dict[str, Any]:
    """Solve 68 CBM / 28T multi-container loading plan.

    Default (`mix_warehouses=False`): strictly builds warehouse-wise containers so distant
    warehouses are NEVER combined unless the user explicitly enables mixing.
    """
    if not mix_warehouses:
        wh_filter_set = {str(x).strip().upper() for x in (warehouse_filter or []) if str(x).strip()}
        grouped: Dict[str, List[WarehouseReceiptItem]] = {}
        for item in inventory:
            wh_key = item.warehouse.strip().upper() or "CHINA"
            if wh_filter_set and wh_key not in wh_filter_set:
                continue
            grouped.setdefault(wh_key, []).append(item)
        if len(grouped) > 1:
            all_containers: List[Dict[str, Any]] = []
            all_unassigned: List[Dict[str, Any]] = []
            for wh_key in sorted(grouped):
                sub = optimize_loading_plan(
                    inventory=grouped[wh_key],
                    include_receipts=include_receipts,
                    exclude_receipts=exclude_receipts,
                    mix_warehouses=True,
                    container_prefix=wh_key,
                    target_cbm=target_cbm,
                    max_weight_kg=max_weight_kg,
                    learned_risk_cap_cbm=learned_risk_cap_cbm,
                )
                for c in sub["containers"]:
                    c["container_index"] = len(all_containers) + 1
                    c["warehouse"] = wh_key
                    c["is_mixed_warehouse"] = False
                    all_containers.append(c)
                all_unassigned.extend(sub["unassigned_warehouse_goods"])
            return {"containers": all_containers, "unassigned_warehouse_goods": all_unassigned}

    inc_set = {str(x).strip().upper() for x in (include_receipts or []) if str(x).strip()}
    exc_set = {str(x).strip().upper() for x in (exclude_receipts or []) if str(x).strip()}
    wh_set = {str(x).strip().upper() for x in (warehouse_filter or []) if str(x).strip()}
    inc_set -= exc_set

    unassigned: List[Dict[str, Any]] = []
    pool: List[Dict[str, Any]] = []

    for it in inventory:
        rkey = it.receipt.strip().upper()
        if wh_set and it.warehouse.strip().upper() not in wh_set:
            continue
        if rkey in exc_set:
            unassigned.append({
                "receipt": it.receipt,
                "warehouse": it.warehouse,
                "commodity": it.commodity,
                "remaining_cartons": it.cartons,
                "remaining_cbm": round(it.cbm, 3),
                "remaining_weight_kg": round(it.weight_kg, 2),
                "risk_score": round(it.risk_score, 3),
                "risk_tier": it.risk_tier,
                "excluded_by_user": True,
                "reason": "Excluded by user override (exclude_receipts)",
            })
            continue
        if it.cbm <= 0 and it.weight_kg <= 0:
            continue
        pool.append({
            "item": it,
            "mandatory": (rkey in inc_set) or it.mandatory,
            "cartons": max(1, int(it.cartons)),
            "cbm": float(it.cbm),
            "weight_kg": float(it.weight_kg),
        })

    if not pool:
        return {"containers": [], "unassigned_warehouse_goods": unassigned}

    total_cbm = sum(e["cbm"] for e in pool)
    total_wt = sum(e["weight_kg"] for e in pool)
    total_risky_cbm = sum(e["cbm"] for e in pool if e["item"].risk_tier == "HIGH_RISK")
    est_containers = max(1, math.ceil(total_cbm / target_cbm))
    pool_avg_density = total_wt / max(0.01, total_cbm)
    target_wt_per_container = min(max_weight_kg * 0.96, round(pool_avg_density * target_cbm, 2))
    base_cap = learned_risk_cap_cbm if learned_risk_cap_cbm is not None else round(target_cbm * 0.25, 2)
    prop_risk = total_risky_cbm / est_containers
    risk_cap = max(prop_risk * 1.15, min(base_cap, prop_risk + 2.5)) if est_containers > 1 else max(base_cap, target_cbm * 0.45)

    bins: List[Dict[str, Any]] = []

    def new_bin() -> Dict[str, Any]:
        b = {"index": len(bins) + 1, "items": [], "cbm": 0.0, "weight_kg": 0.0, "risky_cbm": 0.0}
        bins.append(b)
        return b

    rem: Dict[str, Dict[str, Any]] = {e["item"].receipt_id: e for e in pool}

    def put(b: Dict[str, Any], e: Dict[str, Any], ctn: int, cbm: float, wt: float, split: bool) -> None:
        cbm = round(min(cbm, e["cbm"]), 3)
        wt = round(min(wt, e["weight_kg"]), 2)
        ctn = max(1, min(e["cartons"], int(ctn)))
        b["items"].append({
            "item": e["item"],
            "loaded_cartons": ctn,
            "loaded_cbm": cbm,
            "loaded_weight_kg": wt,
            "is_partial_split": split,
            "mandatory_included": e["mandatory"],
        })
        b["cbm"] = round(b["cbm"] + cbm, 3)
        b["weight_kg"] = round(b["weight_kg"] + wt, 2)
        if e["item"].risk_tier == "HIGH_RISK":
            b["risky_cbm"] = round(b["risky_cbm"] + cbm, 3)
        e["cartons"] = max(0, e["cartons"] - ctn)
        e["cbm"] = round(max(0.0, e["cbm"] - cbm), 3)
        e["weight_kg"] = round(max(0.0, e["weight_kg"] - wt), 2)
        if e["cbm"] <= 0.01 or e["cartons"] <= 0:
            rem.pop(e["item"].receipt_id, None)

    # Lock mandatory receipts first
    mandatories = sorted([e for e in rem.values() if e["mandatory"]], key=lambda x: (x["item"].risk_score, -x["cbm"]))
    if mandatories:
        new_bin()
        for e in mandatories:
            while e["item"].receipt_id in rem:
                placed = False
                for b in bins:
                    if e["cbm"] <= target_cbm + CBM_TOLERANCE - b["cbm"] and e["weight_kg"] <= max_weight_kg - b["weight_kg"]:
                        put(b, e, e["cartons"], e["cbm"], e["weight_kg"], False)
                        placed = True
                        break
                if not placed:
                    nb = new_bin()
                    if e["cbm"] > target_cbm + CBM_TOLERANCE or e["weight_kg"] > max_weight_kg:
                        cbm_per = e["cbm"] / e["cartons"]
                        wt_per = e["weight_kg"] / e["cartons"]
                        fit = min(e["cartons"], int(target_cbm / cbm_per), int(max_weight_kg / wt_per) if wt_per > 0 else e["cartons"])
                        fit = max(1, fit)
                        put(nb, e, fit, fit * cbm_per, fit * wt_per, fit < e["cartons"])

    def fill_bin(b: Dict[str, Any], enforce_cap: bool) -> None:
        for _ in range(400):
            if not rem or b["cbm"] >= target_cbm - 0.15:
                break
            cbm_left = target_cbm - b["cbm"]
            cbm_cap = target_cbm + CBM_TOLERANCE - b["cbm"]
            wt_left = max_weight_kg - b["weight_kg"]
            if cbm_left <= 0.15 or wt_left <= 20:
                break
            desired_density = max(50.0, min(wt_left / max(0.1, cbm_left), max(100.0, (target_wt_per_container - b["weight_kg"]) / max(0.1, cbm_left))))

            best_whole = None
            for e in rem.values():
                if e["cbm"] > cbm_cap or e["weight_kg"] > wt_left:
                    continue
                is_hr = e["item"].risk_tier == "HIGH_RISK"
                if enforce_cap and is_hr and b["risky_cbm"] + e["cbm"] > risk_cap + 0.25:
                    continue
                density = e["weight_kg"] / max(0.01, e["cbm"])
                gain = e["cbm"] / max(1.0, cbm_left)
                gap_bonus = 2.2 if abs(cbm_left - e["cbm"]) <= CBM_TOLERANCE else 0.0
                proj_cbm = b["cbm"] + e["cbm"]
                proj_wt = b["weight_kg"] + e["weight_kg"]
                proj_density = proj_wt / max(0.01, proj_cbm)
                wt_balance = max(0.0, 1.0 - abs(proj_density - pool_avg_density) / 350.0) * 2.2 + max(0.0, 1.0 - abs(density - desired_density) / 450.0) * 1.2
                rem_wt_after = max_weight_kg - proj_wt
                rem_cbm_after = max(0.0, target_cbm - proj_cbm)
                headroom_pen = -3.0 if (rem_cbm_after > 1.0 and (rem_wt_after / rem_cbm_after) < 180.0) else 0.0
                target_risk_for_bin = min(risk_cap, max(0.0, prop_risk))
                if is_hr:
                    risk_bonus = 2.2 if b["risky_cbm"] < target_risk_for_bin * 0.9 else (0.4 if b["risky_cbm"] < risk_cap * 0.9 else -1.5)
                else:
                    risk_bonus = 0.35 if e["item"].risk_tier == "SAFE" else 0.25
                score = gain * 3.2 + gap_bonus + wt_balance + headroom_pen + risk_bonus
                if best_whole is None or score > best_whole[0]:
                    best_whole = (score, e)

            if best_whole is not None:
                e = best_whole[1]
                put(b, e, e["cartons"], e["cbm"], e["weight_kg"], False)
                continue

            best_split = None
            for e in rem.values():
                if e["cartons"] <= 1 or e["cbm"] <= 0:
                    continue
                cbm_per = e["cbm"] / e["cartons"]
                wt_per = e["weight_kg"] / e["cartons"]
                is_hr = e["item"].risk_tier == "HIGH_RISK"
                max_cbm = cbm_left
                if enforce_cap and is_hr:
                    room = risk_cap - b["risky_cbm"]
                    if room < cbm_per:
                        continue
                    max_cbm = min(max_cbm, room)
                fit = min(e["cartons"] - 1, int((max_cbm + 0.05) / cbm_per), int(wt_left / wt_per) if wt_per > 0 else e["cartons"])
                if fit < 1:
                    continue
                fit_cbm, fit_wt = round(fit * cbm_per, 3), round(fit * wt_per, 2)
                if b["cbm"] + fit_cbm > target_cbm + CBM_TOLERANCE or b["weight_kg"] + fit_wt > max_weight_kg:
                    continue
                residual = abs(target_cbm - (b["cbm"] + fit_cbm))
                proj_dens = (b["weight_kg"] + fit_wt) / max(0.01, b["cbm"] + fit_cbm)
                dens_bonus = max(0.0, 1.0 - abs(proj_dens - pool_avg_density) / 350.0) * 2.5
                score = (10.0 - residual) * 2.5 + dens_bonus + (-0.3 if is_hr else 0.3)
                if best_split is None or score > best_split[0]:
                    best_split = (score, e, fit, fit_cbm, fit_wt)

            if best_split is not None:
                _, e, fit, fit_cbm, fit_wt = best_split
                put(b, e, fit, fit_cbm, fit_wt, True)
                continue
            break

    if not bins:
        new_bin()

    for _ in range(40):
        if not rem:
            break
        progressed = False
        for b in bins:
            if b["cbm"] < target_cbm - 0.5:
                before = b["cbm"]
                fill_bin(b, True)
                if b["cbm"] > before + 0.001:
                    progressed = True
        if not rem:
            break
        if not progressed and not any(e["item"].risk_tier != "HIGH_RISK" for e in rem.values()):
            for b in bins:
                if b["cbm"] < target_cbm - 0.5:
                    before = b["cbm"]
                    fill_bin(b, False)
                    if b["cbm"] > before + 0.001:
                        progressed = True
        if not rem:
            break
        rem_cbm = sum(e["cbm"] for e in rem.values())
        if rem_cbm >= 25.0 or not progressed:
            nb = new_bin()
            fill_bin(nb, True)
            if not nb["items"]:
                fill_bin(nb, False)
            if not nb["items"]:
                bins.pop()
                break
        else:
            break

    for e in rem.values():
        unassigned.append({
            "receipt": e["item"].receipt,
            "warehouse": e["item"].warehouse,
            "commodity": e["item"].commodity,
            "remaining_cartons": e["cartons"],
            "remaining_cbm": round(e["cbm"], 3),
            "remaining_weight_kg": round(e["weight_kg"], 2),
            "risk_score": round(e["item"].risk_score, 3),
            "risk_tier": e["item"].risk_tier,
            "excluded_by_user": False,
            "reason": "Remaining warehouse stock queued for next 40ft container",
        })

    # Systematic cross-container weight equalization pass (preserves mandatory 68 CBM & <=28T & locks)
    if len(bins) >= 2:
        for _ in range(16):
            improved = False
            for i in range(len(bins)):
                for j in range(i + 1, len(bins)):
                    heavy, light = (bins[i], bins[j]) if bins[i]["weight_kg"] >= bins[j]["weight_kg"] else (bins[j], bins[i])
                    cur_diff = heavy["weight_kg"] - light["weight_kg"]
                    if cur_diff < 800.0:
                        continue
                    best_swap = None
                    for hi, a in enumerate(heavy["items"]):
                        if a["mandatory_included"]:
                            continue
                        for li, b_item in enumerate(light["items"]):
                            if b_item["mandatory_included"] or a["item"].risk_tier != b_item["item"].risk_tier:
                                continue
                            if a["loaded_weight_kg"] <= b_item["loaded_weight_kg"] + 100.0:
                                continue
                            nh_cbm = heavy["cbm"] - a["loaded_cbm"] + b_item["loaded_cbm"]
                            nl_cbm = light["cbm"] - b_item["loaded_cbm"] + a["loaded_cbm"]
                            nh_wt = heavy["weight_kg"] - a["loaded_weight_kg"] + b_item["loaded_weight_kg"]
                            nl_wt = light["weight_kg"] - b_item["loaded_weight_kg"] + a["loaded_weight_kg"]
                            if (
                                abs(nh_cbm - target_cbm) > CBM_TOLERANCE
                                or abs(nl_cbm - target_cbm) > CBM_TOLERANCE
                                or nh_wt > max_weight_kg
                                or nl_wt > max_weight_kg
                            ):
                                continue
                            new_diff = abs(nh_wt - nl_wt)
                            if new_diff < cur_diff - 100.0 and (best_swap is None or new_diff < best_swap[0]):
                                best_swap = (new_diff, hi, li)
                    if best_swap is not None:
                        _, hi, li = best_swap
                        a, b_item = heavy["items"][hi], light["items"][li]
                        heavy["items"][hi], light["items"][li] = b_item, a
                        heavy["cbm"] = round(heavy["cbm"] - a["loaded_cbm"] + b_item["loaded_cbm"], 3)
                        light["cbm"] = round(light["cbm"] - b_item["loaded_cbm"] + a["loaded_cbm"], 3)
                        heavy["weight_kg"] = round(heavy["weight_kg"] - a["loaded_weight_kg"] + b_item["loaded_weight_kg"], 2)
                        light["weight_kg"] = round(light["weight_kg"] - b_item["loaded_weight_kg"] + a["loaded_weight_kg"], 2)
                        improved = True
            if not improved:
                break

    tier_order = {"SAFE": 0, "MODERATE": 1, "HIGH_RISK": 2}
    containers: List[Dict[str, Any]] = []
    for idx, b in enumerate(bins, start=1):
        ordered = sorted(b["items"], key=lambda x: (tier_order[x["item"].risk_tier], x["item"].risk_score, -x["loaded_weight_kg"]))
        seq = []
        for s_idx, rec in enumerate(ordered, start=1):
            it: WarehouseReceiptItem = rec["item"]
            seq.append({
                "sequence_no": s_idx,
                "zone": zone_for_tier(it.risk_tier),
                "receipt": it.receipt,
                "warehouse": it.warehouse,
                "commodity": it.commodity,
                "risk_score": round(it.risk_score, 3),
                "risk_tier": it.risk_tier,
                "loaded_cartons": rec["loaded_cartons"],
                "loaded_cbm": rec["loaded_cbm"],
                "loaded_weight_kg": rec["loaded_weight_kg"],
                "is_partial_split": rec["is_partial_split"],
                "mandatory_included": rec["mandatory_included"],
            })
        tot_cbm = round(sum(x["loaded_cbm"] for x in seq), 3)
        tot_wt = round(sum(x["loaded_weight_kg"] for x in seq), 2)
        hr_cbm = round(sum(x["loaded_cbm"] for x in seq if x["risk_tier"] == "HIGH_RISK"), 3)
        whs_in_container = sorted({x["warehouse"] for x in seq if x["warehouse"]})
        prefix = container_prefix or (whs_in_container[0] if len(whs_in_container) == 1 else "MIXED")
        containers.append({
            "container_index": idx,
            "container_no": f"{prefix}-40FT-C{idx}",
            "warehouse": prefix,
            "warehouses_included": whs_in_container,
            "is_mixed_warehouse": len(whs_in_container) > 1,
            "total_cbm": tot_cbm,
            "total_weight_kg": tot_wt,
            "risk_ratio_pct": round((hr_cbm / max(0.001, tot_cbm)) * 100.0, 2),
            "loading_sequence": seq,
        })

    return {"containers": containers, "unassigned_warehouse_goods": unassigned}
