from __future__ import annotations

import argparse
import glob
import json
import os
import re
import shutil

from .chinese_sheet_processor import process_chinese_workbook
from .config import ARTIFACTS_DIR, BASE_DIR, RAMA_ROOT
from .llm_understanding import get_active_llm_providers
from .noise_cleaner_model import NoiseCleanerModel
from .pl_ci_engine import PL_CI_MODEL_PATH, PackingInvoiceModel
from .pl_ci_generator import GENERATED_PL_CI_DIR, build_pack_inv_document, export_pl_ci_workbooks
from .semantic_schema_matcher import SCHEMA_MODEL_PATH, SemanticSchemaMatcher
from .vector_store import VectorKnowledgeStore


def train_models(input_dir: str = RAMA_ROOT, retrain_pl_ci: bool = False) -> dict:
    """
    Train:
      1. `SemanticSchemaMatcher` (sentence-transformers + pandas) across all multi-sheet formats in `input_dir`.
      2. `NoiseCleanerModel` (scikit-learn TF-IDF + LogisticRegression) for noise reduction & text transformation.
      3. `PackingInvoiceModel` (STOF + Rama + BOE/EWAY ground truth).
    """
    matcher = SemanticSchemaMatcher(enable_sbert=True)
    schema_stats = matcher.train_from_workbooks(input_dir=input_dir)

    cleaner = NoiseCleanerModel()
    noise_stats = cleaner.train_from_workbooks(input_dir=input_dir)

    if retrain_pl_ci or not os.path.exists(PL_CI_MODEL_PATH):
        pl_ci = PackingInvoiceModel()
        pl_ci_stats = pl_ci.train_from_datasets()
        pl_ci.save()
    else:
        pl_ci = PackingInvoiceModel.load()
        pl_ci_stats = pl_ci.stats

    return {
        "schema_matcher_stats": schema_stats,
        "noise_cleaner_stats": noise_stats,
        "pl_ci_model_stats": pl_ci_stats,
        "active_llm_providers": get_active_llm_providers(),
    }


def _build_web_ui_container_payload(doc) -> dict:
    """
    Build the exact Next.js `/clearance` trained-container JSON payload entry for `ml_customs/data/temp_plans_doc_payloads.json`,
    preserving receipt-to-marka bunching (`plGroupKey`), Warehouse Receipt vs Party PL stock-audit diffs, L×W×H CBM calculation
    formulas, units (`PCS`/`SET`/`PAIR`/`DOZ`/`KGS`), and item-wise extracted JPEG thumbnails (`imagePath`/`imagePaths`).
    """
    stem = re.sub(r"[^\w\-]+", "_", os.path.splitext(os.path.basename(doc.source_file))[0]).strip("_")
    recon_by_sheet = {sr.sheet_name: sr for sr in doc.sheet_reconciliations}
    rate_by_key = {
        (ci.product_name, ci.hsn_code, ci.uqc): ci.unit_rate_usd
        for ci in doc.invoice_items
    }

    web_items = []
    for idx, it in enumerate(doc.packing_list_items, start=1):
        sr = recon_by_sheet.get(it.sheet_name)
        rate = rate_by_key.get((it.customs_name, it.hsn_code, it.uqc), 1.35)
        pl_group_key = f"{it.receipt_no or '-'}::{it.marka or '-'}::{it.sheet_name or '-'}"

        lp_ctn = sr.lp_ctn if sr and sr.lp_ctn > 0 else it.loaded_ctn_alloc
        lp_cbm = sr.lp_cbm if sr and sr.lp_cbm > 0 else it.loaded_cbm_alloc
        lp_wt = sr.lp_wt if sr and sr.lp_wt > 0 else it.loaded_gross_wt_alloc

        p_ctn = sr.pl_ctn if sr and sr.pl_ctn > 0 else it.party_ctn
        p_cbm = sr.pl_cbm if sr and sr.pl_cbm > 0 else it.total_cbm
        p_wt = sr.pl_wt if sr and sr.pl_wt > 0 else it.gross_wt_kg

        ctn_diff = round(p_ctn - lp_ctn, 2) if (sr and sr.match_status != "PALLET_BOX_MATCH") else 0.0
        cbm_diff = round(p_cbm - lp_cbm, 4) if (sr and p_cbm > 0 and lp_cbm > 0) else 0.0
        wt_diff = round(p_wt - lp_wt, 2) if (sr and p_wt > 0 and lp_wt > 0) else 0.0
        has_mismatch = bool(
            abs(ctn_diff) > 0.5
            or (lp_cbm > 0 and abs(cbm_diff) > max(0.25, lp_cbm * 0.15))
            or (lp_wt > 0 and abs(wt_diff) > max(15.0, lp_wt * 0.15))
        )

        img_paths = list(it.all_image_paths or [])
        if it.web_image_path and it.web_image_path not in img_paths:
            img_paths.insert(0, it.web_image_path)

        web_items.append({
            "sno": idx,
            "receipt": it.receipt_no,
            "mark": it.marka,
            "sourceSheetName": it.sheet_name,
            "plGroupKey": pl_group_key,
            "warehouseEntryCommodity": it.wh_cn_name or it.cn_name,
            "originalDescription": it.raw_name or it.customs_name,
            "description": it.customs_name,
            "chineseName": it.cn_name,
            "material": it.material,
            "modelNo": it.model_no,
            "useFor": it.use_for or "General Trade Use",
            "magnetic": "NO",
            "bluetooth": "NO",
            "battery": "NO",
            "logo": "NO BRAND",
            "cargoType": "normal",
            "hsnCode": it.hsn_code,
            "uqc": it.uqc,
            "packageType": "PLT" if it.is_pallet else "CTN",
            "sharedPackageGroup": it.shared_package_group,
            "ctn": it.loaded_ctn_alloc,
            "qtyPerCtn": round(it.total_pcs / it.loaded_ctn_alloc, 2) if it.loaded_ctn_alloc > 0 else it.pcs_per_ctn,
            "qty": it.total_pcs,
            "netWtKg": it.loaded_net_wt_alloc,
            "grossWtKg": it.loaded_gross_wt_alloc,
            "cbm": it.loaded_cbm_alloc,
            "lCm": it.l_cm,
            "wCm": it.b_cm,
            "hCm": it.h_cm,
            "unitCbm": it.calc_unit_cbm,
            "cbmCalcFormula": it.cbm_calc_formula,
            "unitPriceUsd": rate,
            "bisRNumber": "",
            "imagePath": img_paths[0] if img_paths else "",
            "imagePaths": img_paths,
            "loadingListCtn": lp_ctn,
            "loadingListCbm": lp_cbm,
            "loadingListWtKg": lp_wt,
            "partyPlCtn": p_ctn,
            "partyPlCbm": p_cbm,
            "partyPlWtKg": p_wt,
            "plVsLoadingCtnDiff": ctn_diff,
            "plVsLoadingCbmDiff": cbm_diff,
            "plVsLoadingWtDiff": wt_diff,
            "hasPlVsLoadingMismatch": has_mismatch,
        })

    return {
        "stem": stem,
        "shipperText": doc.party_details.exporter_address,
        "consigneeText": doc.party_details.consignee_address,
        "containerNo": doc.party_details.container_no,
        "items": web_items,
    }


def generate_for_directory(
    input_dir: str = RAMA_ROOT,
    out_dir: str = GENERATED_PL_CI_DIR,
    save_to_vector: bool = True,
    sync_web_payloads: bool = True,
) -> list[dict]:
    """Process every multi-sheet Chinese workbook in `input_dir`, generate PL + CI workbooks, and sync Web UI payloads."""
    pl_ci = PackingInvoiceModel.load() if os.path.exists(PL_CI_MODEL_PATH) else PackingInvoiceModel()
    vs = VectorKnowledgeStore() if save_to_vector else None
    results = []
    web_payloads = []
    rama_out_dir = os.path.join(input_dir, "Generated_PL_CI_PYTHON") if os.path.isdir(input_dir) else ""
    if rama_out_dir:
        os.makedirs(rama_out_dir, exist_ok=True)

    files = sorted(glob.glob(os.path.join(input_dir, "*.xlsx")))
    for fp in files:
        if os.path.basename(fp).startswith("~$"):
            continue
        analysis = process_chinese_workbook(
            fp,
            pl_ci_model=pl_ci,
            vector_store=vs,
            save_to_vector=save_to_vector,
        )
        doc = build_pack_inv_document(analysis, pl_ci_model=pl_ci)
        exported = export_pl_ci_workbooks(doc, out_dir=out_dir)

        # Also sync verified outputs directly into <input_dir>/Generated_PL_CI_PYTHON (both *_PL_CI.xlsx and *_PL_CI_WITH_IMAGE.xlsx)
        if rama_out_dir and os.path.abspath(rama_out_dir) != os.path.abspath(out_dir):
            raw_stem = os.path.splitext(os.path.basename(fp))[0]
            shutil.copy2(exported["normal"], os.path.join(rama_out_dir, f"{raw_stem}_PL_CI.xlsx"))
            shutil.copy2(exported["with_image"], os.path.join(rama_out_dir, f"{raw_stem}_PL_CI_WITH_IMAGE.xlsx"))

        web_payloads.append(_build_web_ui_container_payload(doc))

        lp_ctn = analysis["totals"]["lp_total_ctn"]
        lp_cbm = analysis["totals"]["lp_total_cbm"]
        lp_wt = analysis["totals"]["lp_total_wt"]
        imgs_linked = sum(1 for p in doc.packing_list_items if (p.web_image_path or p.saved_image_path))
        mismatched_bunches = sum(1 for sr in doc.sheet_reconciliations if sr.has_mismatch)
        results.append({
            "plan_id": doc.plan_id,
            "source_file": os.path.basename(fp),
            "sheets_reconciled": len(doc.sheet_reconciliations),
            "mismatched_bunches": mismatched_bunches,
            "lp_ctn": lp_ctn,
            "pl_ctn": doc.total_ctn,
            "lp_cbm": lp_cbm,
            "pl_cbm": doc.total_cbm,
            "lp_wt": lp_wt,
            "pl_gross_wt": doc.total_gross_wt_kg,
            "pl_net_wt": doc.total_net_wt_kg,
            "pl_items": len(doc.packing_list_items),
            "pl_items_with_images": imgs_linked,
            "ci_items": len(doc.invoice_items),
            "total_invoice_usd": doc.total_invoice_usd,
            "normal_xlsx": exported["normal"],
            "with_image_xlsx": exported["with_image"],
        })

    if sync_web_payloads and web_payloads:
        payload_path = os.path.join(BASE_DIR, "ml_customs", "data", "temp_plans_doc_payloads.json")
        os.makedirs(os.path.dirname(payload_path), exist_ok=True)
        with open(payload_path, "w", encoding="utf-8") as pf:
            json.dump(web_payloads, pf, ensure_ascii=False, indent=2)

    return results


def main():
    parser = argparse.ArgumentParser(
        description="Train semantic schema & PL/CI models and generate Packing Lists + Commercial Invoices"
    )
    parser.add_argument("--dir", type=str, default=RAMA_ROOT, help="Input directory of Chinese workbooks")
    parser.add_argument("--file", type=str, help="Single workbook to process")
    parser.add_argument("--out-dir", type=str, default=GENERATED_PL_CI_DIR, help="Output directory for PL/CI workbooks")
    parser.add_argument("--retrain-pl-ci", action="store_true", help="Retrain STOF/Rama PL+CI model from scratch")
    parser.add_argument("--train-only", action="store_true", help="Only train models without generating workbooks")
    args = parser.parse_args()

    train_info = train_models(input_dir=args.dir, retrain_pl_ci=args.retrain_pl_ci)
    print("Training Summary:", json.dumps(train_info, ensure_ascii=False, indent=2))
    if args.train_only:
        return

    if args.file:
        pl_ci = PackingInvoiceModel.load() if os.path.exists(PL_CI_MODEL_PATH) else PackingInvoiceModel()
        analysis = process_chinese_workbook(args.file, pl_ci_model=pl_ci)
        doc = build_pack_inv_document(analysis, pl_ci_model=pl_ci)
        exported = export_pl_ci_workbooks(doc, out_dir=args.out_dir)
        print(json.dumps({
            "plan_id": doc.plan_id,
            "pl_items": len(doc.packing_list_items),
            "ci_items": len(doc.invoice_items),
            "total_ctn": doc.total_ctn,
            "total_cbm": doc.total_cbm,
            "total_gross_wt_kg": doc.total_gross_wt_kg,
            "total_invoice_usd": doc.total_invoice_usd,
            "outputs": exported,
        }, ensure_ascii=False, indent=2))
    else:
        rows = generate_for_directory(input_dir=args.dir, out_dir=args.out_dir)
        report_path = os.path.join(ARTIFACTS_DIR, "pl_ci_generation_report.json")
        with open(report_path, "w", encoding="utf-8") as f:
            json.dump({"training": train_info, "containers": rows}, f, ensure_ascii=False, indent=2)
        print(f"Generated PL & CI for {len(rows)} containers -> {args.out_dir}")
        print(f"Report saved -> {report_path}")


if __name__ == "__main__":
    main()
