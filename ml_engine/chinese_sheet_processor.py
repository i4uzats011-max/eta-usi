import os
import io
import re
import glob
import json
import argparse
import openpyxl
from openpyxl.styles import Font, PatternFill, Alignment
from openpyxl.drawing.image import Image as XLImage
from PIL import Image as PILImage

from .config import EXTRACTED_IMAGES_DIR, STANDARDIZED_OUTPUT_DIR, RAMA_ROOT
from .pl_ci_engine import PackingInvoiceModel, PL_CI_MODEL_PATH
from .pl_ci_generator import GENERATED_PL_CI_DIR, build_pack_inv_document, export_pl_ci_workbooks
from .excel_image_extractor import extract_workbook_images
from .sheet_ai_analyzer import analyze_chinese_workbook
from .vector_store import VectorKnowledgeStore


HEADER_FILL_DARK = PatternFill("solid", fgColor="1E3A8A")
HEADER_FILL_TEAL = PatternFill("solid", fgColor="0F766E")
HEADER_FILL_SLATE = PatternFill("solid", fgColor="334155")
HEADER_FONT = Font(bold=True, color="FFFFFF", size=10)
TITLE_FONT = Font(bold=True, color="0F172A", size=13)

FILL_OK = PatternFill("solid", fgColor="DCFCE7")
FILL_WARN = PatternFill("solid", fgColor="FEF3C7")
FILL_ERR = PatternFill("solid", fgColor="FEE2E2")


def _style_header_row(ws, row_idx: int, fill):
    for cell in ws[row_idx]:
        cell.font = HEADER_FONT
        cell.fill = fill
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    ws.row_dimensions[row_idx].height = 26


def _make_xl_thumbnail(image_path: str, max_px: int = 68) -> XLImage | None:
    if not image_path or not os.path.exists(image_path):
        return None
    try:
        with PILImage.open(image_path) as im:
            rgb = im.convert("RGBA") if im.mode in ("P", "LA", "RGBA") else im.convert("RGB")
            rgb.thumbnail((max_px, max_px))
            buf = io.BytesIO()
            rgb.save(buf, format="PNG")
            buf.seek(0)
            xl_img = XLImage(buf)
            xl_img.width, xl_img.height = rgb.size
            return xl_img
    except Exception:
        return None


def export_standardized_workbook(analysis: dict, out_xlsx_path: str) -> str:
    """Export standardized summary, unified packing list with images, clubbed summary, and vector audit."""
    os.makedirs(os.path.dirname(out_xlsx_path), exist_ok=True)
    wb = openpyxl.Workbook()

    # 1. Summary & Loading Plan Reconciliation Sheet
    ws1 = wb.active
    ws1.title = "Summary_Loading_Match"
    totals = analysis["totals"]
    ws1.append([f"STANDARDIZED PACKING LIST & LOADING MATCH REPORT - {analysis['plan_id']}"])
    ws1["A1"].font = TITLE_FONT
    ws1.append([f"Source File: {analysis['source_file']}"])
    ws1.append([
        "Loading Plan Totals:",
        f"Lots={totals['lp_lots']}",
        f"CTN={totals['lp_total_ctn']}",
        f"CBM={totals['lp_total_cbm']}",
        f"GrossWt(KG)={totals['lp_total_wt']}",
        "Matched/Allocated Totals:",
        f"Items={totals['pl_total_items']}",
        f"CTN={totals['pl_matched_ctn']}",
        f"CBM={totals['pl_matched_cbm']}",
        f"GrossWt(KG)={totals['pl_matched_wt']}",
        f"SavedImages={totals['images_saved']}",
        f"ItemsWithImage={totals['items_with_images']}",
        f"NoiseFiltered={totals['noise_filtered']}",
    ])
    ws1.append([])

    hdr1 = [
        "SHEET NAME", "MARKA", "RECEIPT NO", "MATCH STATUS", "ITEM ROWS", "IMAGES LINKED",
        "LP CTN", "LP CBM", "LP GROSS WT (KG)",
        "PARTY PL CTN", "PARTY PL CBM", "PARTY PL GROSS WT (KG)",
        "LOADED ALLOC CTN", "LOADED ALLOC CBM", "LOADED ALLOC WT (KG)",
        "CBM DELTA", "CTN DELTA",
    ]
    ws1.append(hdr1)
    _style_header_row(ws1, ws1.max_row, HEADER_FILL_DARK)

    for sr in analysis["sheet_reconciliation"]:
        ws1.append([
            sr["sheet_name"], sr["marka"], sr["receipt_no"], sr["match_status"],
            sr["item_rows"], sr["images_linked"],
            sr["lp_ctn"], sr["lp_cbm"], sr["lp_wt"],
            sr["pl_ctn"], sr["pl_cbm"], sr["pl_wt"],
            sr["allocated_ctn"], sr["allocated_cbm"], sr["allocated_wt"],
            sr["cbm_delta"], sr["ctn_delta"],
        ])
        r_num = ws1.max_row
        st = sr["match_status"]
        fill = FILL_OK if st in ("EXACT_MATCH", "ALLOCATED_ROWS_MATCH", "PALLET_BOX_MATCH") else (
            FILL_WARN if st in ("PARTIAL_LOAD", "CBM_DIFF_CHECK") else FILL_ERR
        )
        ws1.cell(r_num, 4).fill = fill

    # 2. Standardized Packing List (Unified Format + Embedded Saved Images)
    ws2 = wb.create_sheet("Standardized_Packing_List")
    hdr2 = [
        "SR.NO", "SHEET", "MARKA", "RECEIPT NO", "PRODUCT IMAGE", "SAVED IMAGE PATH",
        "RAW DESCRIPTION", "CHINESE NAME", "AI ITEM NAME (CUSTOMS)", "HSN CODE", "UQC",
        "MODEL NO", "MATERIAL", "USE FOR",
        "L (CM)", "B (CM)", "H (CM)", "CALC CBM/CTN",
        "PARTY PL CTN", "QTY/CTN", "TOTAL QTY", "NET WT (KG)", "GROSS WT (KG)", "PARTY PL CBM",
        "CBM SOURCE", "LOAD MATCH STATUS", "LOADED ALLOC CTN", "LOADED ALLOC CBM", "LOADED ALLOC WT",
        "AI CONF %", "VECTOR UID", "REMARKS",
    ]
    ws2.append(hdr2)
    _style_header_row(ws2, 1, HEADER_FILL_TEAL)
    ws2.column_dimensions["E"].width = 13
    ws2.column_dimensions["F"].width = 34
    ws2.column_dimensions["G"].width = 26
    ws2.column_dimensions["I"].width = 28

    for idx, it in enumerate(analysis["items"], 1):
        ws2.append([
            idx,
            it["sheet_name"],
            it["marka"],
            it["receipt_no"],
            "",
            it["saved_image_path"],
            it["description"] or it["raw_name"],
            it["cn_name"],
            it["ai_customs_name"],
            it["hsn_code"],
            it["uqc"],
            it["model_no"],
            it["material"],
            it["use_for"],
            it["l_cm"],
            it["b_cm"],
            it["h_cm"],
            it["calc_unit_cbm"],
            it["ctn"],
            it["pcs_per_ctn"],
            it["total_pcs"],
            it["net_wt_kg"],
            it["gross_wt_kg"],
            it["total_cbm"],
            it["cbm_source"],
            it["load_match_status"],
            it["loaded_ctn_alloc"],
            it["loaded_cbm_alloc"],
            it["loaded_wt_alloc"],
            round(it["ai_confidence"] * 100, 1),
            it.get("uid", ""),
            " | ".join(it.get("remarks", [])),
        ])
        r_num = ws2.max_row
        thumb = _make_xl_thumbnail(it.get("image_embed_path") or it.get("saved_image_path"))
        if thumb is not None:
            ws2.row_dimensions[r_num].height = 56
            ws2.add_image(thumb, f"E{r_num}")
        else:
            ws2.row_dimensions[r_num].height = 20

    # 3. Marka Clubbed Summary
    ws3 = wb.create_sheet("Marka_Clubbed_Summary")
    hdr3 = [
        "MARKA", "AI ITEM NAME (CUSTOMS)", "HSN CODE", "UQC",
        "MERGED LINES", "IMAGES COUNT", "PARTY PL CTN",
        "LOADED ALLOC CTN", "TOTAL QTY", "NET WT (KG)", "LOADED ALLOC WT (KG)", "LOADED ALLOC CBM",
    ]
    ws3.append(hdr3)
    _style_header_row(ws3, 1, HEADER_FILL_DARK)

    grouped = {}
    order = []
    for it in analysis["items"]:
        k = (it["marka"], it["ai_customs_name"], it["hsn_code"], it["uqc"])
        if k not in grouped:
            grouped[k] = {
                "lines": 0, "imgs": 0, "pl_ctn": 0.0,
                "alloc_ctn": 0.0, "qty": 0.0, "net": 0.0, "alloc_wt": 0.0, "alloc_cbm": 0.0,
            }
            order.append(k)
        g = grouped[k]
        g["lines"] += 1
        if it.get("saved_image_path"):
            g["imgs"] += 1
        g["pl_ctn"] += it["ctn"]
        g["alloc_ctn"] += it["loaded_ctn_alloc"]
        g["qty"] += it["total_pcs"]
        g["net"] += it["net_wt_kg"]
        g["alloc_wt"] += it["loaded_wt_alloc"]
        g["alloc_cbm"] += it["loaded_cbm_alloc"]

    for k in order:
        g = grouped[k]
        ws3.append([
            k[0], k[1], k[2], k[3],
            g["lines"], g["imgs"], round(g["pl_ctn"], 2),
            round(g["alloc_ctn"], 2), round(g["qty"], 2),
            round(g["net"], 2), round(g["alloc_wt"], 2), round(g["alloc_cbm"], 4),
        ])

    # 4. Vector Records Preview
    ws4 = wb.create_sheet("Vector_Records")
    ws4.append(["VECTOR UID", "SHEET", "MARKA", "AI ITEM NAME", "HSN", "TEXT VEC DIM", "NUMERIC VEC (8D)", "IMAGE VEC DIM", "SEMANTIC TEXT", "SAVED IMAGE PATH"])
    _style_header_row(ws4, 1, HEADER_FILL_SLATE)
    for it in analysis["items"]:
        ws4.append([
            it.get("uid", ""),
            it["sheet_name"],
            it["marka"],
            it["ai_customs_name"],
            it["hsn_code"],
            len(it.get("text_vector") or []),
            json.dumps(it.get("numeric_vector") or []),
            len(it.get("image_vector") or []),
            it.get("semantic_text", ""),
            it.get("saved_image_path", ""),
        ])

    # 5. Filtered Noise Audit
    ws5 = wb.create_sheet("Filtered_Noise_Audit")
    ws5.append(["SHEET NAME", "ROW INDEX", "FILTER REASON", "RAW TEXT"])
    _style_header_row(ws5, 1, HEADER_FILL_SLATE)
    for nr in analysis.get("noise_rows", []):
        ws5.append([nr["sheet_name"], nr["row_idx"], nr["reason"], nr["text"]])

    wb.save(out_xlsx_path)
    return out_xlsx_path


def process_chinese_workbook(
    xlsx_path: str,
    out_xlsx_path: str | None = None,
    images_root: str = EXTRACTED_IMAGES_DIR,
    pl_ci_model: PackingInvoiceModel | None = None,
    vector_store: VectorKnowledgeStore | None = None,
    save_to_vector: bool = True,
    generate_pl_ci: bool = False,
    pl_ci_out_dir: str = GENERATED_PL_CI_DIR,
) -> dict:
    """
    End-to-end processor for a Chinese multi-sheet Excel packing list & loading plan:
      1. Extract & save all images (DISPIMG + floating anchors)
      2. Understand sheets with AI (headers, item names, L*B*H CBM, merged cells, partial loads)
      3. Save understood records + visual/semantic/numeric vectors to VectorKnowledgeStore
      4. Export standardized Excel report (and optionally PL + Commercial Invoice workbooks)
    """
    if pl_ci_model is None:
        pl_ci_model = PackingInvoiceModel.load() if os.path.exists(PL_CI_MODEL_PATH) else PackingInvoiceModel()

    image_index = extract_workbook_images(xlsx_path, output_dir=images_root)
    analysis = analyze_chinese_workbook(xlsx_path, image_index=image_index, pl_ci_model=pl_ci_model)

    if save_to_vector:
        vs = vector_store or VectorKnowledgeStore()
        vs.upsert_understood_items(analysis["items"], images=image_index["images"], plan_id=analysis["plan_id"])
        vs.upsert_workbook_summary({
            "plan_id": analysis["plan_id"],
            "source_file": xlsx_path,
            **analysis["totals"],
            "sheet_reconciliation": analysis["sheet_reconciliation"],
        })

    if out_xlsx_path is None:
        base = re.sub(r"[^\w\-]+", "_", os.path.splitext(os.path.basename(xlsx_path))[0]).strip("_")
        out_xlsx_path = os.path.join(STANDARDIZED_OUTPUT_DIR, f"{base}_STANDARDIZED.xlsx")

    export_standardized_workbook(analysis, out_xlsx_path)
    analysis["output_excel"] = out_xlsx_path
    if generate_pl_ci:
        doc = build_pack_inv_document(analysis, pl_ci_model=pl_ci_model)
        analysis["pl_ci_outputs"] = export_pl_ci_workbooks(doc, out_dir=pl_ci_out_dir)
    return analysis


def process_directory(
    input_dir: str = RAMA_ROOT,
    output_dir: str = STANDARDIZED_OUTPUT_DIR,
    generate_pl_ci: bool = False,
) -> list[dict]:
    """Batch-process all Chinese packing list workbooks in a directory."""
    pl_ci_model = PackingInvoiceModel.load() if os.path.exists(PL_CI_MODEL_PATH) else PackingInvoiceModel()
    vs = VectorKnowledgeStore()
    results = []

    files = sorted(glob.glob(os.path.join(input_dir, "*.xlsx")))
    for fp in files:
        bn = os.path.basename(fp)
        if bn.startswith("~$"):
            continue
        base = re.sub(r"[^\w\-]+", "_", os.path.splitext(bn)[0]).strip("_")
        out_path = os.path.join(output_dir, f"{base}_STANDARDIZED.xlsx")
        res = process_chinese_workbook(
            fp,
            out_xlsx_path=out_path,
            pl_ci_model=pl_ci_model,
            vector_store=vs,
            save_to_vector=True,
            generate_pl_ci=generate_pl_ci,
        )
        results.append(res)
    return results


def main():
    parser = argparse.ArgumentParser(description="AI Chinese Packing List, Image Extractor, Loading Matcher & Vector Store")
    parser.add_argument("--file", type=str, help="Single .xlsx workbook to process")
    parser.add_argument("--dir", type=str, help="Directory of .xlsx workbooks to process")
    parser.add_argument("--search", type=str, help="Semantic query against the vector store")
    parser.add_argument("--top-k", type=int, default=5, help="Number of vector search matches")
    parser.add_argument("--generate-pl-ci", action="store_true", help="Also generate Packing List & Commercial Invoice Excel files")
    args = parser.parse_args()

    if args.file:
        res = process_chinese_workbook(args.file, generate_pl_ci=args.generate_pl_ci)
        print(json.dumps({"plan_id": res["plan_id"], "totals": res["totals"], "output_excel": res["output_excel"], "pl_ci_outputs": res.get("pl_ci_outputs")}, ensure_ascii=False, indent=2))
    elif args.dir:
        all_res = process_directory(args.dir, generate_pl_ci=args.generate_pl_ci)
        summary = [{"plan_id": r["plan_id"], **r["totals"], "output_excel": r["output_excel"], "pl_ci_outputs": r.get("pl_ci_outputs")} for r in all_res]
        print(json.dumps(summary, ensure_ascii=False, indent=2))
        print("Vector Store Stats:", json.dumps(VectorKnowledgeStore().stats(), indent=2))
    elif args.search:
        vs = VectorKnowledgeStore()
        hits = vs.search_text(args.search, top_k=args.top_k)
        print(json.dumps(hits, ensure_ascii=False, indent=2))
    else:
        all_res = process_directory(RAMA_ROOT)
        print(f"Processed {len(all_res)} workbooks. Vector Store Stats:", json.dumps(VectorKnowledgeStore().stats(), indent=2))


if __name__ == "__main__":
    main()
