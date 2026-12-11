"""
MongoDB Atlas Synchronization for Customs ML Vectors, Shipments, and Model States.
Reads MONGO_URI and MONGO_DB from .env / .env.local or environment variables.
"""
from __future__ import annotations

import os
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from pymongo import MongoClient, UpdateOne

from ml_customs.crypto_utils import encrypt_doc_fields, encrypt_json, encrypt_string


def _load_env_vars() -> Dict[str, str]:
    env_vars: Dict[str, str] = {}
    root_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    for fn in (".env", ".env.local"):
        fp = os.path.join(root_dir, fn)
        if os.path.exists(fp):
            with open(fp, "r", encoding="utf-8", errors="ignore") as f:
                for ln in f:
                    ln = ln.strip()
                    if ln and not ln.startswith("#") and "=" in ln:
                        k, v = ln.split("=", 1)
                        env_vars[k.strip()] = v.strip().strip('"').strip("'")
    for k in ("MONGO_URI", "MONGO_DB"):
        if os.environ.get(k):
            env_vars[k] = os.environ[k]
    return env_vars


def get_mongo_db(timeout_ms: int = 6000):
    env_vars = _load_env_vars()
    uri = env_vars.get("MONGO_URI")
    if not uri:
        return None, None
    db_name = env_vars.get("MONGO_DB") or "cargo_tracker_v2"
    client = MongoClient(uri, serverSelectionTimeoutMS=timeout_ms)
    return client, client[db_name]


def sync_vectors_to_mongodb(
    ship_rows: List[Dict[str, Any]],
    boe_rows: List[Dict[str, Any]],
    load_rows: List[Dict[str, Any]],
    boe_vecs: Any,
    load_vecs: Any,
    ship_vecs: Any,
    vector_dim: int,
    unstruct_rows: Optional[List[Dict[str, Any]]] = None,
    unstruct_vecs: Any = None,
) -> Dict[str, Any]:
    """Persist shipment records and dense vector embeddings into MongoDB Atlas."""
    client = None
    try:
        client, db = get_mongo_db()
        if db is None:
            return {"mongo_synced": False, "reason": "MONGO_URI not configured"}

        now = datetime.now(timezone.utc).isoformat()
        ship_col = db["customs_ml_shipments"]
        vec_col = db["customs_ml_vectors"]

        # 1. Upsert shipments (E2EE encrypted sensitive fields)
        if ship_rows:
            ops = []
            for idx, sr in enumerate(ship_rows):
                doc = encrypt_doc_fields(dict(sr))
                doc["vector"] = encrypt_json(ship_vecs[idx].tolist() if idx < len(ship_vecs) else [])
                doc["vectorDim"] = len(ship_vecs[idx]) if idx < len(ship_vecs) else 0
                doc["syncedAt"] = now
                ops.append(UpdateOne({"shipment_id": sr["shipment_id"]}, {"$set": doc}, upsert=True))
            if ops:
                ship_col.bulk_write(ops, ordered=False)

        # 2. Upsert item vectors (BOE + Loading) in batches (E2EE encrypted)
        vec_ops = []
        for idx, r in enumerate(boe_rows):
            key = f"boe:{r['shipment_id']}:{r['sno']}:{idx}"
            vec_ops.append(
                UpdateOne(
                    {"vectorKey": key},
                    {
                        "$set": {
                            "vectorKey": key,
                            "recordType": "boe_item",
                            "shipment_id": r["shipment_id"],
                            "item_name": encrypt_string(str(r["item_name"] or "")),
                            "hsn_code": encrypt_string(str(r["hsn_code"] or "")),
                            "uqc": r["uqc"],
                            "unit_price_usd": r["unit_price_usd"],
                            "bcd_rate": r["bcd_rate"],
                            "sws_rate": r["sws_rate"],
                            "igst_rate": r["igst_rate"],
                            "has_bis_tag": r["has_bis_tag"],
                            "bis_r_number": encrypt_string(str(r["bis_r_number"] or "")),
                            "uplift_factor": r["uplift_factor"],
                            "vector": encrypt_json(boe_vecs[idx].tolist() if idx < len(boe_vecs) else []),
                            "vectorDim": vector_dim,
                            "syncedAt": now,
                        }
                    },
                    upsert=True,
                )
            )
        for idx, r in enumerate(load_rows):
            key = f"load:{r['shipment_id']}:{idx}"
            vec_ops.append(
                UpdateOne(
                    {"vectorKey": key},
                    {
                        "$set": {
                            "vectorKey": key,
                            "recordType": "loading_item",
                            "shipment_id": r["shipment_id"],
                            "item_name": encrypt_string(str(r["item_name"] or "")),
                            "warehouse": r.get("warehouse", ""),
                            "ctn": r["ctn"],
                            "cbm": r["cbm"],
                            "gross_wt": r["gross_wt"],
                            "net_wt": r["net_wt"],
                            "uqc": r["uqc"],
                            "cbm_per_ctn": r["cbm_per_ctn"],
                            "gw_per_ctn": r["gw_per_ctn"],
                            "tare_per_ctn": r["tare_per_ctn"],
                            "clearance_rate": r["clearance_rate"],
                            "vector": encrypt_json(load_vecs[idx].tolist() if idx < len(load_vecs) else []),
                            "vectorDim": vector_dim,
                            "syncedAt": now,
                        }
                    },
                    upsert=True,
                )
            )

        # Ensure index on vectorKey & recordType
        vec_col.create_index("vectorKey", unique=True)
        vec_col.create_index("recordType")
        ship_col.create_index("shipment_id", unique=True)

        batch_size = 500
        for i in range(0, len(vec_ops), batch_size):
            vec_col.bulk_write(vec_ops[i : i + batch_size], ordered=False)

        unstruct_synced = 0
        if unstruct_rows:
            unstruct_col = db["customs_ml_unstructured_vectors"]
            u_ops = []
            for idx, ur in enumerate(unstruct_rows):
                ukey = f"unstruct:{ur.get('source_group','')}:{ur.get('file_name','')}:{ur.get('id', idx)}"
                u_ops.append(
                    UpdateOne(
                        {"vectorKey": ukey},
                        {
                            "$set": {
                                "vectorKey": ukey,
                                "source_group": ur.get("source_group", ""),
                                "file_name": encrypt_string(str(ur.get("file_name", "") or "")),
                                "container_hint": ur.get("container_hint", ""),
                                "summary_text": encrypt_string((ur.get("summary_text") or "")[:2000]),
                                "vector": encrypt_json(unstruct_vecs[idx].tolist() if unstruct_vecs is not None and idx < len(unstruct_vecs) else []),
                                "vectorDim": vector_dim,
                                "syncedAt": now,
                            }
                        },
                        upsert=True,
                    )
                )
            unstruct_col.create_index("vectorKey", unique=True)
            for i in range(0, len(u_ops), batch_size):
                unstruct_col.bulk_write(u_ops[i : i + batch_size], ordered=False)
            unstruct_synced = len(u_ops)

        return {
            "mongo_synced": True,
            "mongo_db": db.name,
            "shipments_upserted": len(ship_rows),
            "item_vectors_upserted": len(vec_ops),
            "unstructured_vectors_upserted": unstruct_synced,
        }
    except Exception as e:
        return {"mongo_synced": False, "error": str(e)}
    finally:
        if client is not None:
            try:
                client.close()
            except Exception:
                pass


def save_model_state_to_mongodb(summary: Dict[str, Any]) -> Dict[str, Any]:
    client = None
    try:
        client, db = get_mongo_db()
        if db is None:
            return {"mongo_saved": False}
        col = db["customs_ml_models"]
        col.update_one(
            {"modelKey": "customs_loading_packing_risk_duty_v1"},
            {"$set": {**encrypt_doc_fields(summary), "modelKey": "customs_loading_packing_risk_duty_v1", "updatedAt": datetime.now(timezone.utc).isoformat()}},
            upsert=True,
        )
        return {"mongo_saved": True}
    except Exception as e:
        return {"mongo_saved": False, "error": str(e)}
    finally:
        if client is not None:
            try:
                client.close()
            except Exception:
                pass
