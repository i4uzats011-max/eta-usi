import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import ml_engine.loading_engine as le
from ml_engine.pl_ci_engine import PackingInvoiceModel, PL_CI_MODEL_PATH
from ml_engine.parsers import parse_warehouse_stock


class TestCargoMLPipeline(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if os.path.exists(PL_CI_MODEL_PATH):
            cls.pl_ci = PackingInvoiceModel.load()
        else:
            cls.pl_ci = PackingInvoiceModel()
            cls.pl_ci.train_from_datasets()
            cls.pl_ci.save()
        if os.path.exists(le.LOADING_MODEL_PATH):
            cls.loader = le.LoadingListModel.load()
        else:
            cls.loader = le.LoadingListModel()
            cls.loader.train_from_datasets()
            cls.loader.save()
        cls.stock = parse_warehouse_stock()

    def test_gate_holds_low_confidence_and_auto_dones_high_confidence(self):
        # TYRE VALVE has >=95% confidence and <=4% error on both name and HSN
        res_done = self.pl_ci.predict_item(raw_en="TYRE VALVE", cn_name="气门嘴", gross_wt=3200.0, ctn=550)
        self.assertEqual(res_done["status"], "Done")
        self.assertEqual(res_done["final_hsn"], "84818090")
        self.assertGreaterEqual(res_done["name_confidence"], 0.95)
        self.assertLessEqual(res_done["name_error_rate"], 0.04)

        # Low-sample item stays Needs Review with Suggestion instead of auto-modifying
        res_rev = self.pl_ci.predict_item(raw_en="UV TEMPERED GLASS", gross_wt=1738.0, ctn=110)
        self.assertEqual(res_rev["status"], "Needs Review")
        self.assertEqual(res_rev["final_customs_name"], "UV TEMPERED GLASS")
        self.assertTrue(any(s["suggested"] == "PLASTIC SCREEN GUARD" for s in res_rev["suggestions"]))
        self.assertTrue(any(s["field"] == "hsn_code" and s["suggested"] == "39269099" for s in res_rev["suggestions"]))

    def test_online_learning_reaches_95_percent_and_marks_done(self):
        # Clone model in memory and reinforce UV TEMPERED GLASS -> PLASTIC SCREEN GUARD
        m = self.pl_ci
        m = PackingInvoiceModel.load() if os.path.exists(PL_CI_MODEL_PATH) else self.pl_ci
        for _ in range(3):
            m.learn_from_actual("UV TEMPERED GLASS", "PLASTIC SCREEN GUARD", "39269099", "KGS", 0.60)
        res = m.predict_item(raw_en="UV TEMPERED GLASS", gross_wt=1738.0, ctn=110)
        self.assertEqual(res["final_customs_name"], "PLASTIC SCREEN GUARD")
        self.assertEqual(res["final_hsn"], "39269099")
        self.assertEqual(res["status"], "Done")
        self.assertTrue(any("NAME_AUTO_PERFECTED" in r for r in res["remarks"]))

    def test_warehouse_group_isolation_and_40ft_limits(self):
        gz_plan = self.loader.predict_loading_list(self.stock, warehouse_group="GUANGZHOU_GROUP", plan_alias="TEST-GZ", save_snapshot=False)
        yw_plan = self.loader.predict_loading_list(self.stock, warehouse_group="YIWU_GROUP", plan_alias="TEST-YW", save_snapshot=False)

        self.assertGreater(gz_plan["totals"]["items"], 0)
        self.assertLessEqual(gz_plan["totals"]["total_cbm"], 67.7)
        self.assertLessEqual(gz_plan["totals"]["total_weight_kg"], 28750.0)
        self.assertTrue(all(it["warehouse_entry"] in ("RS-21", "GZ") for it in gz_plan["selected_items"]))

        self.assertGreater(yw_plan["totals"]["items"], 0)
        self.assertLessEqual(yw_plan["totals"]["total_cbm"], 67.7)
        self.assertTrue(all(it["warehouse_entry"] in ("AS-14", "YW-55", "YW") for it in yw_plan["selected_items"]))

    def test_method_a_and_method_b_feedback_isolated(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            orig_log = le.LOADING_FEEDBACK_LOG
            orig_snap = le.PREDICTION_SNAPSHOTS_PATH
            try:
                le.LOADING_FEEDBACK_LOG = os.path.join(tmpdir, "fb.jsonl")
                le.PREDICTION_SNAPSHOTS_PATH = os.path.join(tmpdir, "snaps.json")

                gz_cand = [s for s in self.stock if s["warehouse_group"] == "GUANGZHOU_GROUP"]
                plan = self.loader.predict_loading_list(gz_cand, warehouse_group="GUANGZHOU_GROUP", plan_alias="SIM-A", save_snapshot=True)
                actual = [dict(it, ctn=it["planned_ctn"]) for it in plan["selected_items"][1:]]

                fb_a = self.loader.learn_from_uploaded_plan("SIM-A", actual, gz_cand, warehouse_group="GUANGZHOU_GROUP")
                self.assertIn("Method A", fb_a["learning_method"])
                self.assertEqual(fb_a["dropped_count"], 1)

                fb_b = self.loader.learn_from_uploaded_plan("SIM-B-DIRECT", actual, gz_cand, warehouse_group="GUANGZHOU_GROUP")
                self.assertIn("Method B", fb_b["learning_method"])
                self.assertTrue(len(fb_b["remarks"]) >= 1)
            finally:
                le.LOADING_FEEDBACK_LOG = orig_log
                le.PREDICTION_SNAPSHOTS_PATH = orig_snap

    def test_club_packing_list_and_invoice_from_screenshot_pattern(self):
        # Exact repeating pattern shown by user:
        # 2x MK Wheel bearing, 11x ZEAL HOOKAH, 2x KAPILGARG Rear spoiler, 1x KAPILGARG front lip
        rows = [
            {"marka": "MK", "cn_name": "轮毂轴承", "product_name": "Wheel bearing", "hsn": "84821020", "unit": "PCS", "total_ctn": 150, "total_pcs": 3000, "billing_qty": 3000, "rate_usd": 1.2},
            {"marka": "MK", "cn_name": "轮毂轴承", "product_name": "Wheel bearing", "hsn": "84821020", "unit": "PCS", "total_ctn": 95, "total_pcs": 1995, "billing_qty": 1995, "rate_usd": 1.2},
        ] + [
            {"marka": "ZEAL", "cn_name": "水烟壶", "product_name": "HOOKAH", "hsn": "96140000", "unit": "PCS", "total_ctn": c, "total_pcs": p, "billing_qty": p, "rate_usd": 2.5}
            for c, p in [(5, 30), (5, 30), (5, 30), (8, 48), (5, 30), (5, 30), (5, 30), (10, 60), (5, 30), (10, 60), (4, 48)]
        ] + [
            {"marka": "KAPILGARG", "cn_name": "尾翼", "product_name": "Rear spoiler", "hsn": "87089900", "unit": "PCS", "total_ctn": 20, "total_pcs": 200, "billing_qty": 200, "rate_usd": 3.0},
            {"marka": "KAPILGARG", "cn_name": "尾翼", "product_name": "Rear spoiler", "hsn": "87089900", "unit": "PCS", "total_ctn": 20, "total_pcs": 200, "billing_qty": 200, "rate_usd": 3.0},
            {"marka": "KAPILGARG", "cn_name": "尾翼", "product_name": "front lip", "hsn": "87089900", "unit": "PCS", "total_ctn": 15, "total_pcs": 300, "billing_qty": 300, "rate_usd": 3.0},
        ]

        clubbed_pl = PackingInvoiceModel.club_packing_list(rows)
        self.assertEqual(len(clubbed_pl), 4)
        self.assertEqual(clubbed_pl[0]["total_ctn"], 245)
        self.assertEqual(clubbed_pl[0]["total_pcs"], 4995)
        self.assertEqual(clubbed_pl[1]["total_ctn"], 67)
        self.assertEqual(clubbed_pl[1]["total_pcs"], 426)
        self.assertEqual(clubbed_pl[1]["merged_rows"], 11)
        self.assertEqual(clubbed_pl[2]["total_ctn"], 40)
        self.assertEqual(clubbed_pl[2]["total_pcs"], 400)
        self.assertEqual(clubbed_pl[3]["total_ctn"], 15)
        self.assertEqual(clubbed_pl[3]["total_pcs"], 300)

        clubbed_ci = PackingInvoiceModel.club_commercial_invoice(clubbed_pl)
        self.assertEqual(len(clubbed_ci), 4)
        self.assertEqual(clubbed_ci[1]["quantity"], 426)
        self.assertEqual(clubbed_ci[1]["amount_usd"], 1065.0)

        # Target Shipment USD total amount adjustment
        adjusted = PackingInvoiceModel.adjust_to_target_usd(clubbed_pl, 15730.0)
        tot_usd = sum(r["amount_usd"] for r in adjusted)
        self.assertAlmostEqual(tot_usd, 15730.0, delta=1.5)
        self.assertTrue(any("TARGET_USD_ADJUST" in rm for rm in adjusted[0]["remarks"]))


if __name__ == "__main__":
    unittest.main(verbosity=2)
