import os
import sys
import tempfile
import unittest

import openpyxl

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from ml_engine.excel_image_extractor import extract_workbook_images, lookup_row_image
from ml_engine.sheet_ai_analyzer import (
    _parse_dims_and_cbm,
    _resolve_ai_item_understanding,
    analyze_chinese_workbook,
)
from ml_engine.vector_store import VectorKnowledgeStore
from ml_engine.chinese_sheet_processor import process_chinese_workbook


RAMA_365 = r"C:\Users\USER\Desktop\rama\AS-14  USI 365PLAN-474CTNS-HMMU6645326.xlsx"
RAMA_334 = r"C:\Users\USER\Desktop\rama\GZ-USI334PLAN-275CTNS-CCLU7795913.xlsx"
RAMA_350 = r"C:\Users\USER\Desktop\rama\AS-14 USI 350PLAN-1314CTNS-CMAU7817342.xlsx"
RAMA_358 = r"C:\Users\USER\Desktop\rama\RS-21 USI 358PLAN-589CTNS-GESU6221024 (1).xlsx"


class TestChineseSheetPipeline(unittest.TestCase):
    def test_cbm_calculation_from_lbh_cm_and_mm(self):
        # Standard cm dims: 51.8 * 45.5 * 22 cm * 10 ctn = 0.5185 m3
        res_cm = _parse_dims_and_cbm(None, None, None, "51.8*45.5*22", None, None, None, ctn=10)
        self.assertAlmostEqual(res_cm["calc_unit_cbm"], 0.05185, places=4)
        self.assertAlmostEqual(res_cm["total_cbm"], 0.5185, places=3)
        self.assertEqual(res_cm["cbm_source"], "CALCULATED_FROM_LBH")

        # Millimeter dims: 50*1250*2500mm with embedded 1.25CBM -> 1.25 * 2 = 2.5
        res_mm = _parse_dims_and_cbm(None, None, None, "50*1250*2500mm", None, None, None, ctn=2)
        self.assertAlmostEqual(res_mm["calc_unit_cbm"], 0.15625, places=4)

    def test_synthetic_partial_load_and_noise_filtering(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            xlsx_path = os.path.join(tmpdir, "USI-999-TEST.xlsx")
            wb = openpyxl.Workbook()
            ws1 = wb.active
            ws1.title = "Sheet1"
            ws1.append(["状态", "仓库", "日期", "入仓单", "收货单", "数量", "重量", "体积m³", "品名", "包装", "唛头", "材料", "电话", "送货"])
            ws1.append(["库存中", "总部", "2026-12-01", "AS-14", "261201001", 20, 400, 4.0, "保温杯", "纸箱", "MR", "不锈钢", "123", "normal"])

            ws2 = wb.create_sheet("MR 20")
            ws2.append(["ITEM NO", "图片", "ITEM NAME", "CARTON", "QTY/PKG", "T. QTY", "CBM", "T.CBM", "G.W", "T.W", "箱规"])
            ws2.append(["YH01", "", "2485", 40, 25, 1000, "", "", 15, 600, "50*40*50"])
            ws2.append(["YH02", "", "2164", 10, 20, 200, "", "", 20, 200, "50*40*50"])
            ws2.append(["", "", "DEPOSIT订金：￥", 50, "", "", "", 5.0, "", 800, ""])
            ws2.append(["", "", "Balance payment（尾款）：￥", 50, "", "", "", 5.0, "", 800, ""])
            wb.save(xlsx_path)

            out_xlsx = os.path.join(tmpdir, "out.xlsx")
            db_path = os.path.join(tmpdir, "v.db")
            idx_path = os.path.join(tmpdir, "v.pkl")
            vs = VectorKnowledgeStore(db_path=db_path, index_path=idx_path)

            res = process_chinese_workbook(
                xlsx_path,
                out_xlsx_path=out_xlsx,
                images_root=os.path.join(tmpdir, "imgs"),
                vector_store=vs,
                save_to_vector=True,
            )

            # Deposit & Balance rows must be filtered out
            self.assertEqual(len(res["items"]), 2)
            self.assertEqual(len(res["noise_rows"]), 2)

            # '2485' moved to model_no, item name enriched from Loading Plan '保温杯' -> THERMOS FLASKS
            self.assertIn("2485", res["items"][0]["model_no"])
            self.assertIn("THERMOS", res["items"][0]["ai_customs_name"])

            # L*B*H = 50*40*50 = 0.1 CBM/ctn -> 40*0.1 = 4.0, 10*0.1 = 1.0 -> Party PL 50 ctn / 5.0 cbm
            # Partial load matches Loading Plan 20 ctn / 4.0 cbm!
            self.assertEqual(res["sheet_reconciliation"][0]["match_status"], "PARTIAL_LOAD")
            self.assertAlmostEqual(res["totals"]["pl_matched_ctn"], 20.0, places=1)
            self.assertAlmostEqual(res["totals"]["pl_matched_cbm"], 4.0, places=2)

            # Vector store saved & searchable
            hits = vs.search_text("THERMOS 2485 保温杯", top_k=2)
            self.assertGreaterEqual(len(hits), 1)
            self.assertEqual(hits[0]["marka"], "MR")
            self.assertTrue(os.path.exists(out_xlsx))

    @unittest.skipUnless(os.path.exists(RAMA_365) and os.path.exists(RAMA_334), "Rama sample files not present")
    def test_real_rama_dispimg_and_drawing_images_and_reconciliation(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            imgs_334 = extract_workbook_images(RAMA_334, output_dir=tmpdir)
            self.assertGreater(imgs_334["total_saved"], 50)
            # JSG-CCL 71 uses DISPIMG
            jsg_imgs = imgs_334["by_sheet"].get("JSG-CCL 71", [])
            self.assertTrue(any(i["source_type"] == "dispimg" and os.path.exists(i["saved_path"]) for i in jsg_imgs))

            # ZEAL 67 has both logo (col 14) and product photo (col 2); lookup must prefer col 2!
            imgs_365 = extract_workbook_images(RAMA_365, output_dir=tmpdir)
            picked = lookup_row_image(imgs_365, "ZEAL\u300067", 11, preferred_col=2)
            self.assertIsNotNone(picked)
            self.assertEqual(picked["col"], 2)

            analysis = analyze_chinese_workbook(RAMA_365, imgs_365)
            # MR 30 and danish 49 should be EXACT_MATCH with no DEPOSIT fake items
            by_sheet = {s["sheet_name"]: s for s in analysis["sheet_reconciliation"]}
            self.assertEqual(by_sheet["MR\u300030"]["match_status"], "EXACT_MATCH")
            self.assertEqual(by_sheet["danish\u300049"]["match_status"], "EXACT_MATCH")
            self.assertEqual(by_sheet["ZEAL\u300067"]["match_status"], "EXACT_MATCH")
            self.assertEqual(by_sheet["KAPILGARG\u300020"]["match_status"], "PARTIAL_LOAD")

    @unittest.skipUnless(os.path.exists(RAMA_350) and os.path.exists(RAMA_358), "Rama 350/358 sample files not present")
    def test_nk17_side_photo_table_and_nkm37_nlp_translation(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            imgs_350 = extract_workbook_images(RAMA_350, output_dir=tmpdir)
            res_350 = analyze_chinese_workbook(RAMA_350, imgs_350)
            nk_items = [it for it in res_350["items"] if it["sheet_name"] == "NK 17"]
            carton_items = [it for it in nk_items if it["ctn"] > 0]
            photo_items = [it for it in nk_items if it["load_match_status"] == "COMPONENT_DETAIL_WITH_IMAGE"]
            self.assertEqual(len(carton_items), 17)
            self.assertEqual(len(photo_items), 20)
            self.assertTrue(all(it["ai_customs_name"] == "PROXIMITY SWITCH ACCESSORIES" for it in carton_items))
            self.assertTrue(all(it["saved_image_path"] for it in photo_items))
            # Never leak L(cm) or REMARKS into item names
            self.assertFalse(any("REMARK" in it["ai_customs_name"] or it["ai_customs_name"].isdigit() for it in nk_items))

            imgs_358 = extract_workbook_images(RAMA_358, output_dir=tmpdir)
            res_358 = analyze_chinese_workbook(RAMA_358, imgs_358)
            nkm_items = [it for it in res_358["items"] if it["sheet_name"] == "NKM 37"]
            self.assertEqual(len(nkm_items), 3)
            self.assertEqual(nkm_items[0]["ai_customs_name"], "JH70 ROCKER ARM ADJUSTING SCREW")
            self.assertEqual(nkm_items[1]["ai_customs_name"], "C100 GEAR SHIFT FORK")


if __name__ == "__main__":
    unittest.main(verbosity=2)
