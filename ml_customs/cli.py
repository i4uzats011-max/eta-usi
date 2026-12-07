"""
Command-Line Interface for Customs, Loading, Packing, Risk & Duty ML System.
Usage:
  python -m ml_customs.cli status
  python -m ml_customs.cli sync-and-train [--force]
  python -m ml_customs.cli ingest-zip <path.zip> [--prefix USI-NEW]
  python -m ml_customs.cli predict-excel <path.xlsx> [--exrate 95.9] [--bis R-41243272,R-41256226]
  python -m ml_customs.cli query-vector "<item description>"
"""
from __future__ import annotations

import argparse
import json
import os
import sys

sys.stdout.reconfigure(encoding="utf-8")

from .database import DB_PATH, VECTOR_META_PATH, get_conn, query_similar_items
from .predict_engine import CustomsDecisionEngine
from .train_models import SUMMARY_PATH
from .zip_updater import ingest_zip_and_retrain, scan_folder_and_retrain

DEFAULT_DATA_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data for lerning")


def cmd_status(_args: argparse.Namespace) -> None:
    conn = get_conn(DB_PATH)
    counts = {
        "shipments": conn.execute("SELECT COUNT(*) FROM shipments").fetchone()[0],
        "loading_items": conn.execute("SELECT COUNT(*) FROM loading_items").fetchone()[0],
        "boe_items": conn.execute("SELECT COUNT(*) FROM boe_items").fetchone()[0],
        "compliance_docs": conn.execute("SELECT COUNT(*) FROM compliance_docs").fetchone()[0],
        "stock_catalog": conn.execute("SELECT COUNT(*) FROM stock_catalog").fetchone()[0],
    }
    runs = [dict(r) for r in conn.execute("SELECT id, run_at, shipments_count, loading_items_count, boe_items_count, vector_dim, trigger_source FROM training_runs ORDER BY id DESC LIMIT 5")]
    conn.close()
    summary = {}
    if os.path.exists(SUMMARY_PATH):
        with open(SUMMARY_PATH, "r", encoding="utf-8") as fp:
            summary = json.load(fp)
    vmeta_info = {}
    if os.path.exists(VECTOR_META_PATH):
        with open(VECTOR_META_PATH, "r", encoding="utf-8") as fp:
            vm = json.load(fp)
            vmeta_info = {
                "built_at": vm.get("built_at"),
                "vector_dim": vm.get("vector_dim"),
                "boe_vectors": len(vm.get("boe_items", [])),
                "loading_vectors": len(vm.get("loading_items", [])),
                "shipment_vectors": len(vm.get("shipments", [])),
            }
    print(json.dumps({"db_counts": counts, "vector_index": vmeta_info, "latest_model_summary": summary, "recent_runs": runs}, indent=2))


def cmd_sync_train(args: argparse.Namespace) -> None:
    res = scan_folder_and_retrain(args.data_dir, force=args.force, sync_mongo=not args.no_mongo)
    print(json.dumps(res, indent=2))


def cmd_ingest_zip(args: argparse.Namespace) -> None:
    res = ingest_zip_and_retrain(args.zip_path, shipment_id_prefix=args.prefix, sync_mongo=not args.no_mongo)
    print(json.dumps(res, indent=2))


def cmd_predict_excel(args: argparse.Namespace) -> None:
    engine = CustomsDecisionEngine()
    bis_list = [x.strip() for x in args.bis.split(",") if x.strip()] if args.bis else []
    res = engine.predict_from_excel(
        args.excel_path,
        exchange_rate=args.exrate,
        available_bis_r_numbers=bis_list,
        has_test_reports=args.test_report,
        container_preference=args.container,
    )
    print(json.dumps(res, indent=2))


def cmd_predict_json(args: argparse.Namespace) -> None:
    with open(args.json_path, "r", encoding="utf-8") as fp:
        payload = json.load(fp)
    items = payload.get("items", payload) if isinstance(payload, dict) else payload
    engine = CustomsDecisionEngine()
    res = engine.predict_items(
        items,
        exchange_rate=float(payload.get("exchange_rate", args.exrate)) if isinstance(payload, dict) else args.exrate,
        available_bis_r_numbers=payload.get("available_bis_r_numbers", []) if isinstance(payload, dict) else [],
        has_test_reports=bool(payload.get("has_test_reports", args.test_report)) if isinstance(payload, dict) else args.test_report,
        container_preference=str(payload.get("container_preference", args.container)) if isinstance(payload, dict) else args.container,
    )
    print(json.dumps(res, indent=2))


def cmd_query_vector(args: argparse.Namespace) -> None:
    res = query_similar_items(args.text, top_k=args.top_k)
    print(json.dumps(res, indent=2))


def main() -> None:
    p = argparse.ArgumentParser(description="Customs, Loading, Packing, Risk & Duty ML CLI")
    sub = p.add_subparsers(dest="cmd", required=True)

    p_st = sub.add_parser("status")
    p_st.set_defaults(func=cmd_status)

    p_sync = sub.add_parser("sync-and-train")
    p_sync.add_argument("--data-dir", default=DEFAULT_DATA_DIR)
    p_sync.add_argument("--force", action="store_true")
    p_sync.add_argument("--no-mongo", action="store_true")
    p_sync.set_defaults(func=cmd_sync_train)

    p_zip = sub.add_parser("ingest-zip")
    p_zip.add_argument("zip_path")
    p_zip.add_argument("--prefix", default="")
    p_zip.add_argument("--no-mongo", action="store_true")
    p_zip.set_defaults(func=cmd_ingest_zip)

    p_px = sub.add_parser("predict-excel")
    p_px.add_argument("excel_path")
    p_px.add_argument("--exrate", type=float, default=95.9)
    p_px.add_argument("--bis", default="")
    p_px.add_argument("--test-report", action="store_true")
    p_px.add_argument("--container", default="AUTO")
    p_px.set_defaults(func=cmd_predict_excel)

    p_pj = sub.add_parser("predict-json")
    p_pj.add_argument("json_path")
    p_pj.add_argument("--exrate", type=float, default=95.9)
    p_pj.add_argument("--test-report", action="store_true")
    p_pj.add_argument("--container", default="AUTO")
    p_pj.set_defaults(func=cmd_predict_json)

    p_qv = sub.add_parser("query-vector")
    p_qv.add_argument("text")
    p_qv.add_argument("--top-k", type=int, default=5)
    p_qv.set_defaults(func=cmd_query_vector)

    args = p.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
