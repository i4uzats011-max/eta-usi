"""Verification tests for the 68 CBM / 28,000 kg Loading Optimizer & Risk-Distribution Engine."""
from __future__ import annotations

from loading_optimizer import (
    CBM_TOLERANCE,
    MAX_WEIGHT_KG,
    TARGET_CBM,
    WarehouseReceiptItem,
    learn_historical_risk_ratio,
    optimize_loading_plan,
)


def run_tests() -> None:
    # 1. Historical risk ratio learning
    past = [
        {"total_cbm": 68.0, "risky_cbm": 15.0},
        {"total_cbm": 67.8, "risky_cbm": 18.0},
        {"total_cbm": 68.1, "risky_cbm": 16.5},
    ]
    hist = learn_historical_risk_ratio(past)
    assert 12.0 <= hist["learned_risky_cbm_pct"] <= 38.0
    assert hist["containers_analyzed"] == 3
    print(f"[PASS] Historical risk learner: {hist}")

    # 2. Build 2-container mixed inventory (~140 CBM total: heavy safe, light safe, moderate, high-risk)
    inventory = [
        WarehouseReceiptItem("id1", "REC-SAFE-01", "RS-21", "Plastic Kitchenware", 100, 18.0, 4200.0, risk_score=0.10),
        WarehouseReceiptItem("id2", "REC-SAFE-02", "RS-21", "Steel Hardware Bolts", 80, 14.0, 9800.0, risk_score=0.12),
        WarehouseReceiptItem("id3", "REC-SAFE-03", "RS-21", "Storage Baskets", 120, 22.0, 3600.0, risk_score=0.14),
        WarehouseReceiptItem("id4", "REC-SAFE-04", "AS-14", "Cotton Towels", 90, 16.0, 4100.0, risk_score=0.18),
        WarehouseReceiptItem("id5", "REC-SAFE-05", "AS-14", "Furniture Parts", 110, 20.0, 7400.0, risk_score=0.20),
        WarehouseReceiptItem("id6", "REC-MOD-01", "YW-55", "Glass Vases", 60, 12.0, 4800.0, risk_score=0.45),
        WarehouseReceiptItem("id7", "REC-MOD-02", "YW-55", "Cosmetic Brushes", 50, 10.0, 2200.0, risk_score=0.48),
        WarehouseReceiptItem("id8", "REC-RISK-01", "RS-21", "LED Work Lights BIS", 50, 10.0, 3200.0, risk_score=0.78, bis_required=True),
        WarehouseReceiptItem("id9", "REC-RISK-02", "AS-14", "Lithium Power Bank", 40, 8.0, 3100.0, risk_score=0.86, bis_required=True),
        WarehouseReceiptItem("id10", "REC-RISK-03", "YW-55", "Branded Wireless Earbuds", 45, 9.0, 2400.0, risk_score=0.92, bis_required=True),
        WarehouseReceiptItem("id11", "REC-EXCL-99", "RS-21", "Hold Goods Sample", 30, 8.0, 1800.0, risk_score=0.15),
        WarehouseReceiptItem("id12", "REC-MAND-77", "RS-21", "Urgent Client Car Parts", 40, 7.0, 2100.0, risk_score=0.35),
    ]

    # 2A. Verify DEFAULT mode (mix_warehouses=False) NEVER mixes different warehouses into one container!
    wh_isolated = optimize_loading_plan(
        inventory=inventory,
        include_receipts=["REC-MAND-77"],
        exclude_receipts=["REC-EXCL-99"],
        mix_warehouses=False,
        target_cbm=TARGET_CBM,
        max_weight_kg=MAX_WEIGHT_KG,
        learned_risk_cap_cbm=hist["risk_cap_per_container_cbm"],
    )
    for c in wh_isolated["containers"]:
        whs = {r["warehouse"] for r in c["loading_sequence"]}
        assert len(whs) == 1, f"Default warehouse-wise mode mixed warehouses {whs} in {c['container_no']}!"
    print(f"[PASS] Default warehouse-wise mode: {len(wh_isolated['containers'])} containers strictly isolated by warehouse ({[c['container_no'] for c in wh_isolated['containers']]})")

    # 2B. Verify explicit mix_warehouses=True combines warehouses when requested by user
    result = optimize_loading_plan(
        inventory=inventory,
        include_receipts=["REC-MAND-77"],
        exclude_receipts=["REC-EXCL-99"],
        mix_warehouses=True,
        target_cbm=TARGET_CBM,
        max_weight_kg=MAX_WEIGHT_KG,
        learned_risk_cap_cbm=hist["risk_cap_per_container_cbm"],
    )

    containers = result["containers"]
    unassigned = result["unassigned_warehouse_goods"]
    assert len(containers) >= 2, f"Expected >=2 containers, got {len(containers)}"

    # Verify excluded receipt is NEVER in any container and IS in unassigned_warehouse_goods
    all_loaded_receipts = {row["receipt"] for c in containers for row in c["loading_sequence"]}
    assert "REC-EXCL-99" not in all_loaded_receipts, "Excluded receipt leaked into container!"
    assert any(u["receipt"] == "REC-EXCL-99" and u["excluded_by_user"] for u in unassigned), "Excluded receipt missing from unassigned!"
    print("[PASS] Hard exclude_receipts enforced cleanly")

    # Verify mandatory include_receipts is in Container 1
    c1_receipts = {row["receipt"] for row in containers[0]["loading_sequence"]}
    assert "REC-MAND-77" in c1_receipts, f"Mandatory receipt missing from Container 1: {c1_receipts}"
    print("[PASS] Hard include_receipts locked into Container 1")

    # Verify 68 CBM symmetry & <= 28,000 kg weight cap & strict Safe -> Risky loading sequence
    zone_rank = {"FRONT_SAFE": 0, "MID_MODERATE": 1, "DOOR_RISKY": 2}
    for c in containers:
        assert c["total_cbm"] <= TARGET_CBM + CBM_TOLERANCE + 1e-6, f"Container exceeded 68.5 CBM: {c['total_cbm']}"
        assert c["total_weight_kg"] <= MAX_WEIGHT_KG + 1e-6, f"Container exceeded 28,000 kg: {c['total_weight_kg']}"
        seq = c["loading_sequence"]
        ranks = [zone_rank[row["zone"]] for row in seq]
        assert ranks == sorted(ranks), f"Loading sequence NOT Safe->Risky in {c['container_no']}: {[r['zone'] for r in seq]}"
        scores = [row["risk_score"] for row in seq]
        # Within each zone, risk scores must be non-decreasing
        for i in range(1, len(seq)):
            if seq[i]["zone"] == seq[i - 1]["zone"]:
                assert scores[i] >= scores[i - 1], f"Risk scores not ascending within zone in {c['container_no']}"

    # Primary containers hit mandatory 68.0 CBM symmetry AND systematic weight balance
    assert abs(containers[0]["total_cbm"] - TARGET_CBM) <= CBM_TOLERANCE, f"C1 CBM {containers[0]['total_cbm']} not ~68.0"
    assert abs(containers[1]["total_cbm"] - TARGET_CBM) <= CBM_TOLERANCE, f"C2 CBM {containers[1]['total_cbm']} not ~68.0"
    wt_spread = abs(containers[0]["total_weight_kg"] - containers[1]["total_weight_kg"])
    assert wt_spread <= 3500.0, f"Containers not systematically weight-balanced: spread={wt_spread} kg"
    print(f"[PASS] Mandatory 68 CBM & systematic weight balance (spread {wt_spread:.0f} kg): C1={containers[0]['total_cbm']} CBM/{containers[0]['total_weight_kg']} kg, C2={containers[1]['total_cbm']} CBM/{containers[1]['total_weight_kg']} kg")

    # Verify systematic risk distribution (high-risk not all dumped into Container 1)
    assert containers[0]["risk_ratio_pct"] < 40.0 and containers[1]["risk_ratio_pct"] < 40.0, (
        f"Risk not distributed evenly: C1={containers[0]['risk_ratio_pct']}%, C2={containers[1]['risk_ratio_pct']}%"
    )
    print(f"[PASS] Systematic risk distribution: C1={containers[0]['risk_ratio_pct']}% risky, C2={containers[1]['risk_ratio_pct']}% risky")
    print("[PASS] Physical loading order verified strictly FRONT_SAFE -> MID_MODERATE -> DOOR_RISKY")
    print("\nALL LOADING OPTIMIZER TESTS PASSED!")


if __name__ == "__main__":
    run_tests()
