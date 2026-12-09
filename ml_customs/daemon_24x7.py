"""
24/7 Continuous Autonomous ML Learning & Inter-Model Synchronization Daemon
---------------------------------------------------------------------------
Deploy this runner on any dedicated 24/7 machine (PC / Cloud VM / Docker).
Vercel serves live traffic via MongoDB Atlas, while this 24/7 worker watches:
  1. ML_OTHER_LEARNING_PATH       - Any unstructured clearance files, folders, PDFs, Excels, CSVs, TXT
  2. ML_INVOICE_RESOURCES_PATH  - Unprocessed images & invoice resource files (named by container no.)
  3. ML_TEMP_PLANS_DIR          - Live loading/packing plan workbooks (generates Dual PL/CI)
  4. Built-in DB & UNC archives - Shipments, BOE items, Loading Lists

Whenever ANY new/updated file or folder lands (or periodically every ML_TUNE_CYCLE_MINUTES),
it ingests incrementally, rebuilds TF-IDF vectors, trains all 11+ Python Customs ML models,
syncs MongoDB cost/party tags, records learning-curve progression, and triggers the central
TypeScript Meta-Orchestrator (`/api/cron/ml-retrain?force=1`) so ALL models learn & sync 24/7.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import sqlite3
import sys
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Tuple

from pypdf import PdfReader

from .database import BASE_DIR, DATA_STORE_DIR, DB_PATH, build_vector_index, folder_signature, get_conn, init_db, upsert_parsed_shipment
from .ingest_temp_plans import (
    DEFAULT_LEARN_DIR,
    DEFAULT_TEMP_DIR,
    IMAGES_DIR,
    _extract_dispimg_media,
    _extract_floating_drawing_images,
    _iter_shipment_dirs,
    ingest_temp_plans_and_generate,
    resolve_learning_paths_from_env,
)
from .parsers import parse_shipment_folder, parse_temp_plan_workbook_fast
from .party_profiler import compute_and_sync_party_profiles
from .tag_shipments_db import compute_and_sync_cost_tags
from .cost_sheet_trainer import run_actual_cost_sheet_training
from .train_models import train_all_models
from .mongo_sync import get_mongo_db

STATE_PATH = os.path.join(DATA_STORE_DIR, "daemon_file_state.json")
CURVE_PATH = os.path.join(DATA_STORE_DIR, "learning_curve_history.json")
LOG_PATH = os.path.join(DATA_STORE_DIR, "daemon_24x7.log")
SUPPORTED_EXTS = {".xlsx", ".xlsm", ".xls", ".csv", ".pdf", ".txt", ".json", ".png", ".jpg", ".jpeg", ".webp"}


def _load_dotenv_if_present() -> None:
    repo_root = os.path.dirname(BASE_DIR)
    for fn in (".env.local", ".env"):
        fp = os.path.join(repo_root, fn)
        if not os.path.isfile(fp):
            continue
        try:
            with open(fp, "r", encoding="utf-8", errors="ignore") as f:
                for line in f:
                    s = line.strip()
                    if not s or s.startswith("#") or "=" not in s:
                        continue
                    k, v = s.split("=", 1)
                    k = k.strip()
                    v = v.strip().strip('"').strip("'")
                    if k and k not in os.environ:
                        os.environ[k] = v
        except Exception:
            pass


def _log(msg: str) -> None:
    ts = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
    line = f"[{ts}] {msg}"
    print(line, flush=True)
    try:
        os.makedirs(DATA_STORE_DIR, exist_ok=True)
        with open(LOG_PATH, "a", encoding="utf-8") as fp:
            fp.write(line + "\n")
    except Exception:
        pass


def _ensure_unstructured_table(db_path: str = DB_PATH) -> None:
    init_db(db_path)
    conn = get_conn(db_path)
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS unstructured_learning_docs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            source_group TEXT NOT NULL,
            file_path TEXT UNIQUE NOT NULL,
            file_name TEXT NOT NULL,
            container_hint TEXT,
            ext TEXT,
            extracted_chars INTEGER DEFAULT 0,
            summary_text TEXT,
            ingested_at TEXT
        )
        """
    )
    conn.commit()
    conn.close()


def _extract_container_hint(path_str: str) -> str:
    m = re.search(r"(?:^|[^A-Za-z0-9])((?:USSI|USI|MM)[-_ ]?\d{1,4}|[A-Z]{4}\d{7})(?=$|[^A-Za-z0-9])", path_str, re.I)
    return m.group(1).upper().replace(" ", "-") if m else ""


def _ingest_loose_unstructured_file(fpath: str, source_group: str) -> Dict[str, Any]:
    """Ingest any loose Excel / PDF / Image / CSV / TXT file from ML_OTHER_LEARNING_PATH or ML_INVOICE_RESOURCES_PATH."""
    ext = os.path.splitext(fpath)[1].lower()
    fname = os.path.basename(fpath)
    cont_hint = _extract_container_hint(fpath)
    extracted_text = ""

    if ext in {".xlsx", ".xlsm", ".xls"}:
        try:
            parsed = parse_temp_plan_workbook_fast(fpath)
            ftag = re.sub(r"[^A-Za-z0-9]+", "", f"{source_group}_{cont_hint}_{os.path.splitext(fname)[0]}")[:22]
            _extract_dispimg_media(fpath, ftag)
            img_idx: Dict[str, str] = {}
            _extract_floating_drawing_images(fpath, ftag, img_idx, max_new_per_file=150)
            m_items = [str(it.get("item_name") or it.get("english") or "") for it in parsed.get("master_loading_items", [])[:25] if it.get("item_name") or it.get("english")]
            s_items = [str(it.get("item_name") or "") for it in parsed.get("supplier_packing_items", [])[:25] if it.get("item_name")]
            s_marks = sorted({str(it.get("marka") or "").strip() for it in parsed.get("supplier_packing_items", []) if it.get("marka")})[:12]
            sample_txt = " | ".join((m_items + s_items)[:30])
            extracted_text = (
                f"Excel master={len(parsed['master_loading_items'])}, supplier={len(parsed['supplier_packing_items'])}, images={len(img_idx)}"
                + (f" | marks={','.join(s_marks)}" if s_marks else "")
                + (f" | items={sample_txt}" if sample_txt else "")
            )
            if not cont_hint:
                cont_hint = _extract_container_hint(extracted_text)
        except Exception as e:
            extracted_text = f"Excel parse note: {e}"
    elif ext == ".pdf":
        try:
            reader = PdfReader(fpath)
            chunks = [p.extract_text() or "" for p in reader.pages[:25]]
            extracted_text = "\n".join(chunks)[:12000]
            if not cont_hint and extracted_text:
                cont_hint = _extract_container_hint(extracted_text)
        except Exception as e:
            extracted_text = f"PDF parse note: {e}"
    elif ext in {".txt", ".csv", ".json"}:
        try:
            extracted_text = open(fpath, "r", encoding="utf-8", errors="ignore").read(12000)
            if not cont_hint and extracted_text:
                cont_hint = _extract_container_hint(extracted_text)
        except Exception:
            extracted_text = ""
    elif ext in {".png", ".jpg", ".jpeg", ".webp"}:
        try:
            os.makedirs(IMAGES_DIR, exist_ok=True)
            safe_name = re.sub(r"[^A-Za-z0-9_.-]+", "_", f"{cont_hint}_{fname}")
            dst = os.path.join(IMAGES_DIR, safe_name)
            shutil.copy2(fpath, dst)
            idx_path = os.path.join(DATA_STORE_DIR, "item_image_index.json")
            idx_data = {"generatedAt": datetime.now(timezone.utc).isoformat(), "images": {}}
            if os.path.exists(idx_path):
                try:
                    idx_data = json.load(open(idx_path, "r", encoding="utf-8"))
                except Exception:
                    pass
            key = os.path.splitext(fname)[0].strip().upper()
            if key:
                idx_data.setdefault("images", {})[key] = f"product_images/{safe_name}"
            if cont_hint:
                idx_data.setdefault("images", {})[f"{cont_hint}:{key}"] = f"product_images/{safe_name}"
            with open(idx_path, "w", encoding="utf-8") as fp:
                json.dump(idx_data, fp, ensure_ascii=False)
            extracted_text = f"Indexed container/product image -> {safe_name}"
        except Exception as e:
            extracted_text = f"Image copy note: {e}"

    conn = get_conn(DB_PATH)
    conn.execute(
        """
        INSERT INTO unstructured_learning_docs (source_group, file_path, file_name, container_hint, ext, extracted_chars, summary_text, ingested_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(file_path) DO UPDATE SET
            container_hint=excluded.container_hint,
            extracted_chars=excluded.extracted_chars,
            summary_text=excluded.summary_text,
            ingested_at=excluded.ingested_at
        """,
        (source_group, fpath, fname, cont_hint, ext, len(extracted_text), extracted_text[:4000], datetime.now(timezone.utc).isoformat()),
    )
    conn.commit()
    conn.close()
    return {"file": fname, "container": cont_hint, "chars": len(extracted_text)}


def _load_state() -> Dict[str, Any]:
    if os.path.exists(STATE_PATH):
        try:
            return json.load(open(STATE_PATH, "r", encoding="utf-8"))
        except Exception:
            pass
    return {"folders": {}, "files": {}, "lastFullTuneAt": 0}


def _save_state(st: Dict[str, Any]) -> None:
    os.makedirs(DATA_STORE_DIR, exist_ok=True)
    with open(STATE_PATH, "w", encoding="utf-8") as fp:
        json.dump(st, fp, ensure_ascii=False)


def _record_learning_curve(summary: Dict[str, Any], cycle_reason: str) -> None:
    history: List[Dict[str, Any]] = []
    if os.path.exists(CURVE_PATH):
        try:
            history = json.load(open(CURVE_PATH, "r", encoding="utf-8"))
        except Exception:
            history = []
    m = summary.get("metrics", {})
    history.append(
        {
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "reason": cycle_reason,
            "shipments": summary.get("dataset", {}).get("shipments", 0),
            "boeItems": summary.get("dataset", {}).get("boeItems", 0),
            "hsnCvAcc": m.get("hsn_8digit_cv_accuracy", 0),
            "bisRocAuc": m.get("bis_required_cv_roc_auc", 0),
            "upliftMae": m.get("valuation_uplift_cv_mae", 0),
        }
    )
    history = history[-250:]
    with open(CURVE_PATH, "w", encoding="utf-8") as fp:
        json.dump(history, fp, ensure_ascii=False, indent=2)


def _trigger_central_meta_hub() -> str:
    """Ping ONLY the local 24x7 Node Meta-Orchestrator (`/api/cron/ml-retrain?force=1`) so Vercel quota stays 100% untouched."""
    base_url = (os.environ.get("LOCAL_APP_URL") or "http://127.0.0.1:3099").strip().rstrip("/")
    secret = os.environ.get("CRON_SECRET") or "cron_secret_bearer_token_998877"
    url = f"{base_url}/api/cron/ml-retrain?force=1"
    try:
        req = urllib.request.Request(url, method="POST", headers={"Authorization": f"Bearer {secret}"})
        with urllib.request.urlopen(req, timeout=300) as resp:
            return f"HTTP {resp.status} ({base_url})"
    except Exception as e:
        return f"Local Node hub deferred ({e})"


def _is_daemon_stop_requested(has_new_data: bool = False) -> tuple[bool, str]:
    """Checks Developer stop flag, MongoDB control doc, AND Central Overfit Monitor policy."""
    stop_flag_path = os.path.join(DATA_STORE_DIR, "daemon_stop_requested.flag")
    if os.path.exists(stop_flag_path):
        return True, "Paused by local Developer flag file (WhatsApp & Host remain LIVE)"
    client = None
    try:
        client, db = get_mongo_db()
        if db is None:
            return False, ""
        ctrl = db["apiusagelogs"].find_one(
            {"apiName": "ml_local_24x7_daemon_control"},
            sort=[("createdAt", -1)],
        )
        if ctrl and bool((ctrl.get("metadata") or {}).get("stopRequested")):
            return True, "Paused by Developer Portal toggle (WhatsApp & Host remain LIVE)"
        hub = db["mlmetaorchestratorstates"].find_one({"hubKey": "master_ml_orchestrator_v1"}) or {}
        policy = hub.get("centralTrainingPolicy") or {}
        if bool(policy.get("globalTrainingPaused")):
            return True, "Global ML training paused by Central Policy (WhatsApp & Host remain LIVE)"
        py_state = (policy.get("modelStates") or {}).get("python_customs_hsn_suite") or {}
        if py_state.get("status") == "AUTO_STOPPED_OVERFIT" and not has_new_data:
            return True, str(py_state.get("reason") or "Central Monitor AUTO_STOPPED_OVERFIT (0 new files)")
    except Exception:
        pass
    finally:
        if client is not None:
            try:
                client.close()
            except Exception:
                pass
    return False, ""


def _log_local_daemon_telemetry_to_mongo(
    summary: Dict[str, Any], reason: str, new_folders: int, new_files: int, paired_invoices: int, duration_ms: int
) -> None:
    """Writes Local 24x7 training run heartbeat & learning curve directly to MongoDB Atlas for Developer Portal UI."""
    client = None
    try:
        client, db = get_mongo_db()
        if db is None:
            return
        m = summary.get("metrics", {})
        ds = summary.get("dataset", {})
        hsn_train = float(m.get("hsn_8digit_train_accuracy", 0) or 0)
        hsn_cv = float(m.get("hsn_8digit_cv_accuracy", 0) or 0)
        hsn_gap = float(m.get("hsn_overfit_gap", max(0.0, hsn_train - hsn_cv)) or 0)
        bcd_gap = float(m.get("bcd_overfit_gap", 0) or 0)
        unstruct_count = 0
        try:
            c = get_conn(DB_PATH)
            unstruct_count = int(c.execute("SELECT COUNT(*) FROM unstructured_learning_docs").fetchone()[0])
            c.close()
        except Exception:
            unstruct_count = 0

        overfit_alert = bool(hsn_gap >= 0.08 or bcd_gap >= 0.08 or (hsn_cv >= 0.74 and new_folders == 0 and new_files == 0))
        if overfit_alert:
            _log(
                f"TEXT ALERT FOR DEVELOPER: Python Customs ML reached training ceiling (HSN CV={hsn_cv:.3f}, gap={hsn_gap:.3f}). "
                "Central Auto-Stop paused redundant retraining to avoid overfitting — use Developer Tab if manual intervention needed; Local Hosting & WhatsApp remain LIVE."
            )
            bot_tok = (os.environ.get("TELEGRAM_BOT_TOKEN") or "").strip()
            chat_id = (os.environ.get("TELEGRAM_ALERT_CHAT_ID") or os.environ.get("TELEGRAM_ADMIN_CHAT_ID") or "").strip()
            if bot_tok and chat_id:
                try:
                    msg = (
                        f"⚠️ USI ML Overfit / Stop Alert\n"
                        f"HSN CV={hsn_cv:.3f} | Overfit Gap={hsn_gap:.3f}\n"
                        f"Central Monitor auto-stopped redundant retraining. Local host & WhatsApp remain active; review in Developer Tab."
                    )
                    req = urllib.request.Request(
                        f"https://api.telegram.org/bot{bot_tok}/sendMessage",
                        data=json.dumps({"chat_id": chat_id, "text": msg}).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                    )
                    urllib.request.urlopen(req, timeout=6)
                except Exception:
                    pass
        db["apiusagelogs"].insert_one(
            {
                "apiName": "ml_local_24x7_daemon",
                "action": f"local_24x7_{reason}",
                "endpoint": "ml_customs.daemon_24x7",
                "model": "customs_24x7_ensemble",
                "status": "success",
                "itemCount": int(ds.get("boeItems", 0)) + int(ds.get("loadingItems", 0)),
                "latencyMs": duration_ms,
                "metadata": {
                    "runtimeEnv": "local_24x7_server",
                    "shipments": ds.get("shipments", 0),
                    "unstructuredDocs": unstruct_count,
                    "hsnTrainAcc": round(hsn_train, 4),
                    "hsnCvAcc": round(hsn_cv, 4),
                    "hsnOverfitGap": round(hsn_gap, 4),
                    "bcdOverfitGap": round(bcd_gap, 4),
                    "overfitAlert": overfit_alert,
                    "bisRocAuc": m.get("bis_required_cv_roc_auc", 0),
                    "upliftMae": m.get("valuation_uplift_cv_mae", 0),
                    "newFolders": new_folders,
                    "newFiles": new_files,
                    "pairedPredictedInvoices": paired_invoices,
                },
                "createdAt": datetime.now(timezone.utc),
                "updatedAt": datetime.now(timezone.utc),
            }
        )
    except Exception as e:
        _log(f"Mongo telemetry note: {e}")
    finally:
        if client is not None:
            try:
                client.close()
            except Exception:
                pass


def run_single_scan_and_sync(force_tune: bool = False) -> Dict[str, Any]:
    _ensure_unstructured_table(DB_PATH)
    state = _load_state()
    env_cfg = resolve_learning_paths_from_env()

    new_folders = 0
    new_files = 0

    # 1. Scan structured shipment folders across built-in + UNC + ML_OTHER_LEARNING_PATH + ML_INVOICE_RESOURCES_PATH
    for sid, fp in _iter_shipment_dirs(DEFAULT_LEARN_DIR):
        try:
            sig = folder_signature(fp)
            if state["folders"].get(sid) == sig:
                continue
            parsed = parse_shipment_folder(fp, shipment_id=sid, read_stock=False)
            upsert_parsed_shipment(parsed, folder_sig=sig, source_type="24x7_env_watch", source_ref=fp, db_path=DB_PATH)
            state["folders"][sid] = sig
            new_folders += 1
        except Exception as e:
            _log(f"Folder ingest note ({sid}): {e}")

    # 2. Scan standalone unstructured files across ALL 4 env paths + temp plans
    watch_groups = (
        [("other_data", p) for p in env_cfg["other"]]
        + [("china_documents", p) for p in env_cfg["china_documents"]]
        + [("predicted_invoices", p) for p in env_cfg["predicted_invoices"]]
        + [("cost_sheets", p) for p in env_cfg.get("cost_sheets", [])]
        + [("extra_learning", p) for p in env_cfg["extra"]]
        + [("temp_plans", os.environ.get("ML_TEMP_PLANS_DIR") or DEFAULT_TEMP_DIR)]
    )
    for grp, root_p in watch_groups:
        if not root_p:
            continue
        if os.path.isfile(root_p):
            candidates = [root_p]
        elif os.path.isdir(root_p):
            candidates = []
            for dp, _, fns in os.walk(root_p):
                if "Generated_PL_CI" in dp:
                    continue
                for fn in fns:
                    if fn.startswith("~$"):
                        continue
                    ext = os.path.splitext(fn)[1].lower()
                    if ext in SUPPORTED_EXTS:
                        candidates.append(os.path.join(dp, fn))
        else:
            continue

        for fpath in candidates:
            try:
                st = os.stat(fpath)
                fp_sig = f"{int(st.st_mtime)}:{st.st_size}"
                if state["files"].get(fpath) == fp_sig:
                    continue
                _ingest_loose_unstructured_file(fpath, grp)
                state["files"][fpath] = fp_sig
                new_files += 1
            except Exception as e:
                _log(f"File ingest note ({fpath}): {e}")

    now_ts = time.time()
    tune_interval_sec = max(5, int(os.environ.get("ML_TUNE_CYCLE_MINUTES") or 15)) * 60
    due_periodic_tune = (now_ts - float(state.get("lastFullTuneAt") or 0)) >= tune_interval_sec

    stop_flag, stop_reason = _is_daemon_stop_requested(has_new_data=(new_folders > 0 or new_files > 0))
    if not force_tune and stop_flag:
        _log(f"Daemon tuning STOPPED cleanly -> {stop_reason}")
        _save_state(state)
        return {"ranTune": False, "paused": True, "reason": stop_reason, "whatsappRemainsLive": True, "newFolders": new_folders, "newFiles": new_files}

    # Skip redundant retraining when zero new folders/files arrived on periodic tick OR Central Overfit Guard converged
    allow_idle_retune = os.environ.get("ML_ALLOW_IDLE_RETUNE", "0").strip() == "1"
    prev_overfit_stopped = bool(state.get("centralAutoStoppedOverfit")) and (new_folders == 0 and new_files == 0)
    if prev_overfit_stopped and not force_tune:
        _log("Central Monitor AUTO-STOPPED overfitting Python retraining (zero new data; WhatsApp & Live Billing unaffected).")
        _save_state(state)
        return {"ranTune": False, "autoStoppedOverfit": True, "whatsappRemainsLive": True, "newFolders": 0, "newFiles": 0}

    if new_folders > 0 or new_files > 0 or force_tune or (due_periodic_tune and allow_idle_retune):
        t0 = time.time()
        reason = "new_data_detected" if (new_folders > 0 or new_files > 0) else "periodic_24x7_tune"
        _log(f"Starting inter-model learning cycle ({reason}): new_folders={new_folders}, new_files={new_files}")
        build_vector_index(DB_PATH)
        ingest_temp_plans_and_generate()
        epochs = int(os.environ.get("ML_DAEMON_EPOCHS") or 100)
        summary = train_all_models(trigger_source=f"daemon_24x7_{reason}")
        _record_learning_curve(summary, reason)
        compute_and_sync_party_profiles(sync_mongo=True)
        compute_and_sync_cost_tags(sync_mongo=True)
        cost_sheet_res = run_actual_cost_sheet_training()
        _log(f"Actual Cost Sheet ML -> sheets={cost_sheet_res.get('sheetsParsed', 0)} | trained={cost_sheet_res.get('ridgeModelTrained', False)}")

        # Count Predicted Invoice vs Actual Other/China paired containers in SQLite
        paired_invoices = 0
        try:
            c = get_conn(DB_PATH)
            paired_invoices = c.execute(
                """
                SELECT COUNT(DISTINCT container_hint) FROM unstructured_learning_docs
                WHERE source_group = 'predicted_invoices' AND container_hint != ''
                  AND container_hint IN (
                    SELECT container_hint FROM unstructured_learning_docs
                    WHERE source_group IN ('other_data', 'china_documents') AND container_hint != ''
                  )
                """
            ).fetchone()[0]
            c.close()
        except Exception:
            pass

        hub_res = _trigger_central_meta_hub()
        duration_ms = int((time.time() - t0) * 1000)
        _log_local_daemon_telemetry_to_mongo(summary, reason, new_folders, new_files, paired_invoices, duration_ms)
        m_stats = summary.get("metrics", {})
        gap_now = float(m_stats.get("hsn_overfit_gap", 0) or 0)
        cv_now = float(m_stats.get("hsn_8digit_cv_accuracy", 0) or 0)
        state["centralAutoStoppedOverfit"] = bool(gap_now >= 0.08 or (cv_now >= 0.74 and new_folders == 0 and new_files == 0))
        state["lastFullTuneAt"] = now_ts
        _save_state(state)
        _log(f"Cycle complete -> HSN_CV={summary.get('metrics', {}).get('hsn_8digit_cv_accuracy')} | paired_pred_inv={paired_invoices} | {hub_res}")
        return {"ranTune": True, "newFolders": new_folders, "newFiles": new_files, "pairedPredictedInvoices": paired_invoices, "hub": hub_res}

    _save_state(state)
    return {"ranTune": False, "newFolders": 0, "newFiles": 0}


def _auto_pull_github_updates() -> bool:
    """When running on remote 24/7 server, automatically pulls new commits via Git OR GitHub ZIP fallback."""
    if os.environ.get("VERCEL") == "1" or os.environ.get("ML_AUTO_GIT_PULL", "1") == "0":
        return False
    repo_root = os.path.dirname(BASE_DIR)
    import subprocess

    # Path A: Standard git pull if git & .git are present
    if os.path.isdir(os.path.join(repo_root, ".git")) and shutil.which("git"):
        try:
            subprocess.run(["git", "fetch", "origin", "main"], cwd=repo_root, capture_output=True, text=True, timeout=20)
            local_h = subprocess.run(["git", "rev-parse", "HEAD"], cwd=repo_root, capture_output=True, text=True).stdout.strip()
            remote_h = subprocess.run(["git", "rev-parse", "origin/main"], cwd=repo_root, capture_output=True, text=True).stdout.strip()
            if local_h and remote_h and local_h != remote_h:
                diff_res = subprocess.run(["git", "diff", "--name-only", local_h, remote_h], cwd=repo_root, capture_output=True, text=True)
                subprocess.run(["git", "checkout", "--", "tsconfig.tsbuildinfo"], cwd=repo_root, capture_output=True, text=True)
                res = subprocess.run(["git", "pull", "--rebase", "--autostash", "origin", "main"], cwd=repo_root, capture_output=True, text=True, timeout=30)
                if res.returncode == 0:
                    _log(f"[AUTO-SYNC] Pulled new update from GitHub ({local_h[:7]} -> {remote_h[:7]})")
                    changed = diff_res.stdout or ""
                    if os.path.isdir(os.path.join(repo_root, ".next")) and any(ext in changed for ext in (".ts", ".tsx", "package.json")):
                        _log("[AUTO-SYNC] Rebuilding local Next.js bundle after update...")
                        npm_cmd = "npm.cmd" if os.name == "nt" else "npm"
                        subprocess.run([npm_cmd, "run", "build"], cwd=repo_root, capture_output=True, text=True, timeout=300)
                    return True
        except Exception as e:
            _log(f"Auto-pull git note: {e}")

    # Path B: Zero-Git HTTPS Zip Sync (for Windows PCs where Git is not installed)
    sha_marker = os.path.join(DATA_STORE_DIR, "github_main_sha.txt")
    try:
        req = urllib.request.Request(
            "https://api.github.com/repos/i4uzats011-max/eta-usi/commits/main",
            headers={"User-Agent": "USI-24x7-Sync"},
        )
        with urllib.request.urlopen(req, timeout=10) as resp:
            meta = json.loads(resp.read().decode("utf-8"))
        remote_sha = str(meta.get("sha") or "").strip()
        prev_sha = open(sha_marker, "r", encoding="utf-8").read().strip() if os.path.exists(sha_marker) else ""
        if remote_sha and remote_sha != prev_sha:
            import zipfile
            import tempfile
            zip_url = "https://github.com/i4uzats011-max/eta-usi/archive/refs/heads/main.zip"
            with tempfile.TemporaryDirectory() as tmpd:
                zip_fp = os.path.join(tmpd, "main.zip")
                urllib.request.urlretrieve(zip_url, zip_fp)
                with zipfile.ZipFile(zip_fp, "r") as zf:
                    zf.extractall(tmpd)
                extracted_dirs = [d for d in os.listdir(tmpd) if os.path.isdir(os.path.join(tmpd, d))]
                if extracted_dirs:
                    src_root = os.path.join(tmpd, extracted_dirs[0])
                    skip_prefixes = (".git", "node_modules", ".next", "ml_customs/data", "ml_customs\\data", ".env")
                    for root_dir, _, files in os.walk(src_root):
                        rel_dir = os.path.relpath(root_dir, src_root)
                        if rel_dir != "." and any(rel_dir.startswith(sp) for sp in skip_prefixes):
                            continue
                        dst_dir = repo_root if rel_dir == "." else os.path.join(repo_root, rel_dir)
                        os.makedirs(dst_dir, exist_ok=True)
                        for fn in files:
                            if fn in (".env", ".env.local"):
                                continue
                            shutil.copy2(os.path.join(root_dir, fn), os.path.join(dst_dir, fn))
            os.makedirs(DATA_STORE_DIR, exist_ok=True)
            with open(sha_marker, "w", encoding="utf-8") as fp:
                fp.write(remote_sha)
            _log(f"[AUTO-SYNC-ZIP] Updated local code from GitHub main ({remote_sha[:7]})")
            if os.path.isdir(os.path.join(repo_root, ".next")):
                npm_cmd = "npm.cmd" if os.name == "nt" else "npm"
                subprocess.run([npm_cmd, "run", "build"], cwd=repo_root, capture_output=True, text=True, timeout=300)
            return True
    except Exception:
        pass
    return False


def run_forever() -> None:
    _load_dotenv_if_present()
    interval = max(15, int(os.environ.get("ML_WATCH_INTERVAL_SEC") or 60))
    env_cfg = resolve_learning_paths_from_env()
    _log(
        f"24/7 ML Daemon online (Local Machine ONLY) | poll={interval}s | OTHER={env_cfg['other']} | CHINA={env_cfg['china_documents']} | PRED_INV={env_cfg['predicted_invoices']}"
    )
    while True:
        try:
            _auto_pull_github_updates()
            run_single_scan_and_sync(force_tune=False)
        except Exception as exc:
            _log(f"Daemon cycle error (auto-recovering): {exc}")
        time.sleep(interval)


if __name__ == "__main__":
    if "--once" in sys.argv:
        _load_dotenv_if_present()
        print(json.dumps(run_single_scan_and_sync(force_tune=("--force" in sys.argv)), indent=2))
    else:
        run_forever()
