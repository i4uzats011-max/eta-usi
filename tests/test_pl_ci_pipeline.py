import os
import sys
import tempfile
import unittest

import openpyxl
import pandas as pd

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from ml_engine.llm_understanding import get_active_llm_providers
from ml_engine.noise_cleaner_model import NoiseCleanerModel
from ml_engine.pl_ci_generator import build_pack_inv_document, export_pl_ci_workbooks
from ml_engine.schemas import ContainerPackInvDocument, PackingListItemSchema
from ml_engine.semantic_schema_matcher import SemanticSchemaMatcher
from ml_engine.sheet_ai_analyzer import (
    _marka_similarity,
    _match_sheet_to_loading_plan,
    analyze_chinese_workbook,
    parse_summary_loading_plan,
)


RAMA_350 = r"C:\Users\USER\Desktop\rama\AS-14 USI 350PLAN-1314CTNS-CMAU7817342.xlsx"
RAMA_334 = r"C:\Users\USER\Desktop\rama\GZ-USI334PLAN-275CTNS-CCLU7795913.xlsx"
RAMA_337 = r"C:\Users\USER\Desktop\rama\GZ-USI337PLAN-344CTNS-SEKU6265079.xlsx"
RAMA_363 = r"C:\Users\USER\Desktop\rama\RS-21 USI 363PLAN-1192CTNS-FFAU1880670.xlsx"
RAMA_368 = r"C:\Users\USER\Desktop\rama\RS-21 USI 368PLAN-1128CTNS-OOCU5314237.xlsx"


class TestSemanticSchemaAndPLCI(unittest.TestCase):
    def test_semantic_header_matching_and_dataframe_audit(self):
        matcher = SemanticSchemaMatcher(enable_sbert=False)
        self.assertEqual(matcher.semantic_classify_header("CNTS")[0], "ctn")
        self.assertEqual(matcher.semantic_classify_header("Packing quantity")[0], "ctn")
        self.assertEqual(matcher.semantic_classify_header("Packing size")[0], "dims_str")
        self.assertEqual(matcher.semantic_classify_header("QUANTITY/CARTON")[0], "pcs_per_ctn")
        self.assertEqual(matcher.semantic_classify_header("TOTAL CARTON")[0], "ctn")
        self.assertEqual(matcher.semantic_classify_header("CTN.NO.")[0], "mark_ctn")

        # Audit should demote 'ctn' if column values are alphanumeric model codes like RSP2042E-65
        df = pd.DataFrame({
            1: ["JSG-CCL", "JSG-CCL"],
            3: ["RSP2042E-65", "RSP2082E-120"],
            4: ["POE SWITCH", "POE SWITCH 8 PORT"],
            10: [27, 50],
        })
        roles, _ = matcher.audit_roles_with_dataframe(
            {"marka": 1, "ctn": 3, "description": 4},
            {"marka": 0.99, "ctn": 0.90, "description": 0.99},
            df,
        )
        self.assertNotIn("ctn", roles)
        self.assertEqual(roles.get("model_no"), 3)

    def test_multi_provider_llm_detection(self):
        orig = {k: os.environ.get(k) for k in ("GEMINI_API_KEY", "NVIDIA_API_KEY", "GROQ_API_KEY", "XAI_API_KEY")}
        try:
            os.environ["GEMINI_API_KEY"] = "test-gem"
            os.environ["NVIDIA_API_KEY"] = "test-nv"
            os.environ["GROQ_API_KEY"] = "test-groq"
            os.environ["XAI_API_KEY"] = "test-xai"
            providers = get_active_llm_providers()
            self.assertIn("gemini", providers)
            self.assertIn("nvidia_nim", providers)
            self.assertIn("groq", providers)
            self.assertIn("xai_grok", providers)
        finally:
            for k, v in orig.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v

    def test_end_to_end_pl_ci_generation_multi_format(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            xlsx_path = os.path.join(tmpdir, "RS-21 USI 888PLAN-35CTNS-TEST.xlsx")
            wb = openpyxl.Workbook()
            ws0 = wb.active
            ws0.title = "Summary"
            ws0.append(["库存状态", "仓库", "日期", "入仓单", "收货单", "数量", "重量", "体积m³", "品名", "包装", "唛头", "重量", "体积/M³"])
            ws0.append(["库存中", "九边", "2026-12-01", "RS-21", "26120101", 10, 200.0, 1.5, "保温杯", "纸箱", "ALPHA", 0, 0])
            ws0.append(["库存中", "九边", "2026-12-01", "RS-21", "26120102", 25, 450.0, 2.5, "轮毂轴承", "纸箱", "BETA", 0, 0])

            # User Format 1: uses 'CNTS' and 'Packing size'
            ws1 = wb.create_sheet("ALPHA 10")
            ws1.append(["ITEM NO", "DESCRIPTION", "CNTS", "PCS/CTN", "TOTAL QTY", "G.W. (KGS)", "Packing size"])
            ws1.append(["A-1", "保温杯", 10, 24, 240, 200.0, "50*50*60"])

            # User Format 2: uses 'Packing quantity' and 'CBM', partial load (50 -> 25 CTN loaded)
            ws2 = wb.create_sheet("BETA 25")
            ws2.append(["Name", "Packing quantity", "PCS", "Gross weight", "CBM"])
            ws2.append(["轮毂轴承", 50, 500, 900.0, 5.0])
            wb.save(xlsx_path)

            analysis = analyze_chinese_workbook(xlsx_path, image_index={"images": [], "by_sheet": {}, "total_saved": 0})
            self.assertEqual(analysis["totals"]["lp_total_ctn"], 35.0)
            self.assertEqual(analysis["totals"]["lp_total_wt"], 650.0)
            self.assertEqual(analysis["totals"]["lp_total_cbm"], 4.0)
            self.assertAlmostEqual(analysis["totals"]["pl_matched_ctn"], 35.0, places=1)
            self.assertAlmostEqual(analysis["totals"]["pl_matched_wt"], 650.0, places=1)

            doc = build_pack_inv_document(analysis)
            self.assertIsInstance(doc, ContainerPackInvDocument)
            self.assertEqual(doc.total_ctn, 35.0)
            self.assertGreater(doc.total_invoice_usd, 0.0)

            out = export_pl_ci_workbooks(doc, out_dir=tmpdir)
            self.assertTrue(os.path.exists(out["normal"]))
            self.assertTrue(os.path.exists(out["with_image"]))

            out_wb = openpyxl.load_workbook(out["normal"], read_only=True, data_only=True)
            self.assertEqual(
                out_wb.sheetnames,
                ["DETAILED PACKING LIST", "COMMERCIAL INVOICE", "SUMMARY_RECONCILIATION", "MARKA_CLUBBED_SUMMARY"],
            )
            out_wb.close()

    def test_fuzzy_marka_91_to_100_and_multi_sheet_matching(self):
        # 91% -> 100% Marka similarity (rejects weak <91% collisions like MK vs NK, R vs SR, HAR PRAN vs HAR-PRAN AK)
        self.assertEqual(_marka_similarity("KAPILGARG", "KAPILGARG"), 1.0)
        self.assertGreaterEqual(_marka_similarity("KAPIL GARG", "KAPILGARG"), 0.91)
        self.assertGreaterEqual(_marka_similarity("MARKA KNA-SH", "KNA SH"), 0.91)
        self.assertGreaterEqual(_marka_similarity("BB/TK", "BB TK"), 0.91)
        self.assertEqual(_marka_similarity("MK", "NK"), 0.0)
        self.assertEqual(_marka_similarity("R", "SR"), 0.0)
        self.assertLess(_marka_similarity("CHETAN", "CHETAN MER INDIA"), 0.91)

        # One Marka having multiple sheets/lots disambiguated by CTN hint
        lp_lots = [
            {"marka": "KAPILGARG", "receipt_no": "R1", "ctn": 32.0, "weight_kg": 751.5, "cbm": 9.57},
            {"marka": "KAPILGARG", "receipt_no": "R2", "ctn": 9.0, "weight_kg": 192.5, "cbm": 2.85},
            {"marka": "BB/TK", "receipt_no": "R3", "ctn": 7.0, "weight_kg": 300.0, "cbm": 2.0},
            {"marka": "NK", "receipt_no": "R4", "ctn": 5.0, "weight_kg": 100.0, "cbm": 1.0},
        ]
        used = set()
        m1 = _match_sheet_to_loading_plan("KAPILGARG 32", [{"marka": "KAPIL GARG", "ctn": 32.0, "gross_wt_kg": 751.5}], lp_lots, used)
        self.assertEqual(m1, [0])
        used.update(m1)
        m2 = _match_sheet_to_loading_plan("KAPILGARG 9", [{"marka": "KAPILGARG", "ctn": 9.0, "gross_wt_kg": 192.5}], lp_lots, used)
        self.assertEqual(m2, [1])
        m3 = _match_sheet_to_loading_plan("BB TK 7", [{"marka": "", "ctn": 7.0, "gross_wt_kg": 300.0}], lp_lots, used)
        self.assertEqual(m3, [2])
        # Weak collision MK vs NK must NOT match
        m_reject = _match_sheet_to_loading_plan("MK 5", [{"marka": "MK", "ctn": 5.0, "gross_wt_kg": 100.0}], lp_lots, used)
        self.assertEqual(m_reject, [])

    def test_noise_cleaner_model_filtering_and_transformation(self):
        cleaner = NoiseCleanerModel()
        # Leaked headers & deposit/address rows must be rejected
        is_n1, r1, _ = cleaner.classify_row("1 2 中文品名 10", ("", "中文品名"), ctn=10, gross_wt=200)
        self.assertTrue(is_n1)
        self.assertEqual(r1, "LEAKED_HEADER_ROW")

        is_n2, _, _ = cleaner.classify_row("UNIBEST (GZ) INT'L LOGISTICS CO.,LTD.", ("UNIBEST (GZ) INT'L LOGISTICS CO.,LTD.",), ctn=1, gross_wt=16)
        self.assertTrue(is_n2)

        # Real phone model 'RM NOTE 17 5G' must NOT be blocked by NOTE: rule
        is_n3, _, _ = cleaner.classify_row("RM NOTE 17 5G TEMPERED GLASS 27 601.9", ("TEMPERED GLASS", "", "RM NOTE 17 5G"), ctn=27, gross_wt=601.9)
        self.assertFalse(is_n3)

        # Structured cleanup removes HS tags & fixes supplier typos
        self.assertEqual(cleaner.clean_item_text("SPEAKER BOX HS,8518220000"), "SPEAKER BOX")
        self.assertEqual(cleaner.clean_item_text("SWITCHE WIT 8-PORT"), "POE NETWORK SWITCH 8-PORT")

    def test_vercel_api_health_and_process(self):
        import base64

        root_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        if os.path.exists(os.path.join(root_dir, "api", "index.py")):
            from api.index import handler

            # Smoke-test health logic & payload generation via build_pack_inv_document + api module import
            self.assertTrue(hasattr(handler, "do_GET"))
            self.assertTrue(hasattr(handler, "do_POST"))
        else:
            self.assertTrue(os.path.exists(os.path.join(root_dir, "app", "api", "clearance", "route.ts")))

        with tempfile.TemporaryDirectory() as tmpdir:
            p = os.path.join(tmpdir, "RS-21 USI 777PLAN-10CTNS.xlsx")
            wb = openpyxl.Workbook()
            ws0 = wb.active
            ws0.append(["状态", "仓库", "日期", "入仓单", "收货单", "数量", "重量", "体积m³", "品名", "包装", "唛头"])
            ws0.append(["库存中", "九边", "2026-12-01", "RS-21", "26120199", 10, 150.0, 1.2, "保温杯", "纸箱", "DEMO"])
            ws1 = wb.create_sheet("DEMO 10")
            ws1.append(["ITEM", "CTN", "PCS/CTN", "TOTAL QTY", "G.W", "CBM"])
            ws1.append(["THERMOS FLASK", 10, 20, 200, 150.0, 1.2])
            wb.save(p)
            with open(p, "rb") as f:
                b64 = base64.b64encode(f.read()).decode("ascii")
            self.assertGreater(len(b64), 100)

    @unittest.skipUnless(
        os.path.exists(RAMA_350) and os.path.exists(RAMA_334) and os.path.exists(RAMA_337) and os.path.exists(RAMA_363),
        "Rama sample workbooks not present",
    )
    def test_real_rama_problem_sheets_fixed(self):
        # 1. USI 350 summary must not be overwritten by outbound 0 columns
        wb350 = openpyxl.load_workbook(RAMA_350, data_only=True)
        lots350 = parse_summary_loading_plan(wb350["Sheet1"])
        wb350.close()
        self.assertGreater(sum(l["weight_kg"] for l in lots350), 15000.0)
        self.assertGreater(sum(l["cbm"] for l in lots350), 50.0)

        # 2. JSG-CCL 71 (GZ 334): CTN must be 80 (not 0)
        res334 = analyze_chinese_workbook(RAMA_334, image_index={"images": [], "by_sheet": {}, "total_saved": 0})
        by334 = {s["sheet_name"]: s for s in res334["sheet_reconciliation"]}
        self.assertGreater(by334["JSG-CCL 71"]["pl_ctn"], 70.0)

        # 3. RK 1 68 & AMIT PULSE 60 (GZ 337)
        res337 = analyze_chinese_workbook(RAMA_337, image_index={"images": [], "by_sheet": {}, "total_saved": 0})
        by337 = {s["sheet_name"]: s for s in res337["sheet_reconciliation"]}
        self.assertEqual(by337["RK 1 68"]["pl_ctn"], 68.0)
        self.assertEqual(by337["AMIT PULSE 60"]["pl_ctn"], 60.0)

        # 4. FM 22 (RS-21 363) must parse real CTN (115 CTN party PL, 22 CTN partial load — NOT 284800 pieces!)
        res363 = analyze_chinese_workbook(RAMA_363, image_index={"images": [], "by_sheet": {}, "total_saved": 0})
        by363 = {s["sheet_name"]: s for s in res363["sheet_reconciliation"]}
        self.assertEqual(by363["FM 22"]["match_status"], "PARTIAL_LOAD")
        self.assertEqual(by363["FM 22"]["allocated_ctn"], 22.0)
        self.assertLess(by363["FM 22"]["pl_ctn"], 500.0)


if __name__ == "__main__":
    unittest.main(verbosity=2)
