"""
Continuous Learning & Document Updater:
  1. Accepts an uploaded .zip archive (containing 1 or many shipment folders, or loose Excel/PDF/JSON docs)
  2. OR scans `data for lerning` for any newly added/updated folders
  3. Parses all documents -> updates SQLite + Vector Index + MongoDB Atlas -> retrains all ML models
"""
from __future__ import annotations

import os
import shutil
import zipfile
from datetime import datetime, timezone
from typing import Any, Dict, List

from .database import (
    DATA_STORE_DIR,
    DB_PATH,
    build_vector_index,
    folder_signature,
    sync_data_directory,
    upsert_parsed_shipment,
)
from .parsers import parse_shipment_folder
from .party_profiler import compute_and_sync_party_profiles
from .tag_shipments_db import compute_and_sync_cost_tags
from .train_models import train_all_models

UPLOADS_DIR = os.path.join(DATA_STORE_DIR, "zip_uploads")


def _find_shipment_dirs(root_dir: str) -> List[str]:
    """Find leaf or shipment directories that contain shipment files (.xlsx/.pdf/.json)."""
    shipment_dirs: List[str] = []
    for cur, dirs, files in os.walk(root_dir):
        if any(f.lower().endswith((".xlsx", ".xlsm", ".pdf", ".json")) for f in files):
            shipment_dirs.append(cur)
            dirs[:] = []  # don't recurse deeper once files are at this level
    return shipment_dirs


def ingest_zip_and_retrain(
    zip_path: str,
    shipment_id_prefix: str = "",
    sync_mongo: bool = True,
    db_path: str = DB_PATH,
) -> Dict[str, Any]:
    """Extract uploaded .zip, ingest all shipments inside, rebuild vectors, and retrain ML models."""
    os.makedirs(UPLOADS_DIR, exist_ok=True)
    ts = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
    base_nm = os.path.splitext(os.path.basename(zip_path))[0]
    extract_dir = os.path.join(UPLOADS_DIR, f"{ts}_{base_nm}")
    os.makedirs(extract_dir, exist_ok=True)

    with zipfile.ZipFile(zip_path, "r") as zf:
        zf.extractall(extract_dir)

    found_dirs = _find_shipment_dirs(extract_dir)
    ingested_ids: List[str] = []
    errors: List[Dict[str, str]] = []

    for sdir in found_dirs:
        folder_nm = os.path.basename(os.path.abspath(sdir))
        if sdir == extract_dir:
            folder_nm = shipment_id_prefix or base_nm
        elif shipment_id_prefix:
            folder_nm = f"{shipment_id_prefix}_{folder_nm}"
        try:
            sig = folder_signature(sdir)
            parsed = parse_shipment_folder(sdir, shipment_id=folder_nm, read_stock=True)
            upsert_parsed_shipment(
                parsed,
                folder_sig=sig,
                source_type="zip_upload",
                source_ref=os.path.basename(zip_path),
                db_path=db_path,
            )
            ingested_ids.append(folder_nm)
        except Exception as e:
            errors.append({"dir": sdir, "error": str(e)})

    vec_res = build_vector_index(db_path=db_path, sync_mongo=sync_mongo)
    train_summary = train_all_models(
        db_path=db_path,
        trigger_source=f"zip_upload:{os.path.basename(zip_path)}",
        sync_mongo=sync_mongo,
    )
    cost_tags_res = compute_and_sync_cost_tags(sync_mongo=sync_mongo)
    party_prof_res = compute_and_sync_party_profiles(sync_mongo=sync_mongo)

    return {
        "status": "ok",
        "zip_file": os.path.basename(zip_path),
        "extracted_to": extract_dir,
        "shipments_ingested": ingested_ids,
        "errors": errors,
        "vector_index": vec_res,
        "training_summary": train_summary,
        "cost_tags": cost_tags_res,
        "party_profiles": party_prof_res,
    }


def scan_folder_and_retrain(
    data_dir: str,
    force: bool = False,
    sync_mongo: bool = True,
    db_path: str = DB_PATH,
) -> Dict[str, Any]:
    """Scan `data for lerning` for new/updated folders, update vectors & MongoDB, and retrain."""
    sync_res = sync_data_directory(data_dir, force=force, db_path=db_path)
    vec_res = build_vector_index(db_path=db_path, sync_mongo=sync_mongo)
    train_summary = train_all_models(
        db_path=db_path,
        trigger_source="folder_rescan",
        sync_mongo=sync_mongo,
    )
    cost_tags_res = compute_and_sync_cost_tags(sync_mongo=sync_mongo)
    party_prof_res = compute_and_sync_party_profiles(sync_mongo=sync_mongo)
    return {
        "status": "ok",
        "sync": sync_res,
        "vector_index": vec_res,
        "training_summary": train_summary,
        "cost_tags": cost_tags_res,
        "party_profiles": party_prof_res,
    }
