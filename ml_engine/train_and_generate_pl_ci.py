from __future__ import annotations

import argparse
import glob
import json
import os

from .chinese_sheet_processor import process_chinese_workbook
from .config import ARTIFACTS_DIR, RAMA_ROOT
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


def generate_for_directory(
    input_dir: str = RAMA_ROOT,
    out_dir: str = GENERATED_PL_CI_DIR,
    save_to_vector: bool = True,
) -> list[dict]:
    """Process every multi-sheet Chinese workbook in `input_dir` and generate PL + CI workbooks."""
    pl_ci = PackingInvoiceModel.load() if os.path.exists(PL_CI_MODEL_PATH) else PackingInvoiceModel()
    vs = VectorKnowledgeStore() if save_to_vector else None
    results = []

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

        lp_ctn = analysis["totals"]["lp_total_ctn"]
        lp_cbm = analysis["totals"]["lp_total_cbm"]
        lp_wt = analysis["totals"]["lp_total_wt"]
        results.append({
            "plan_id": doc.plan_id,
            "source_file": os.path.basename(fp),
            "sheets_reconciled": len(doc.sheet_reconciliations),
            "lp_ctn": lp_ctn,
            "pl_ctn": doc.total_ctn,
            "lp_cbm": lp_cbm,
            "pl_cbm": doc.total_cbm,
            "lp_wt": lp_wt,
            "pl_gross_wt": doc.total_gross_wt_kg,
            "pl_net_wt": doc.total_net_wt_kg,
            "pl_items": len(doc.packing_list_items),
            "ci_items": len(doc.invoice_items),
            "total_invoice_usd": doc.total_invoice_usd,
            "normal_xlsx": exported["normal"],
            "with_image_xlsx": exported["with_image"],
        })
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
