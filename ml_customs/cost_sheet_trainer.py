"""
Actual Container Cost Sheet ML Trainer (`actual_cost_sheet_ml`)
---------------------------------------------------------------
Watches `ML_COST_SHEETS_PATH` + `data for lerning/actual_cost_sheets/` for Excel files
named after Container Nos (e.g. `USSI-244.xlsx`, `MSKU1234567_CostSheet.xlsx`, `MM-12.xls`).

1. Extracts Container No. directly from the Excel filename.
2. Parses actual Duty, CHA, Shipping Line / Ocean Freight, Transport/Rail, Total Cost, KG & CBM.
3. Saves per-container ground-truth into SQLite (`actual_cost_sheets`) + JSON summary.
4. Trains Ridge/GradientBoosting Actual Cost ML Regressor predicting true landed container cost
   vs estimated cost and syncs `actualCostSheetMlState` into MongoDB `LoadingPlanModelState`.
"""
from __future__ import annotations

import json
import os
import re
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

import joblib
import numpy as np
from openpyxl import load_workbook
from sklearn.linear_model import Ridge, RidgeCV
from sklearn.model_selection import KFold, cross_val_predict
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler

from .database import BASE_DIR, DATA_STORE_DIR, DB_PATH, get_conn, init_db
from .mongo_sync import get_mongo_db

MODELS_DIR = os.path.join(BASE_DIR, "models")
COST_SHEET_MODEL_PATH = os.path.join(MODELS_DIR, "actual_cost_sheet_model.joblib")
COST_SHEET_SUMMARY_PATH = os.path.join(DATA_STORE_DIR, "actual_cost_sheet_summary.json")
DEFAULT_COST_SHEETS_DIR = os.path.join(os.path.dirname(BASE_DIR), "cost sheets")
LEGACY_COST_SHEETS_DIR = os.path.join(os.path.dirname(BASE_DIR), "data for lerning", "actual_cost_sheets")


def ensure_cost_sheets_table(db_path: str = DB_PATH) -> None:
    init_db(db_path)
    conn = get_conn(db_path)
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS actual_cost_sheets (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            container_no TEXT NOT NULL,
            file_path TEXT UNIQUE NOT NULL,
            file_name TEXT NOT NULL,
            duty_inr REAL DEFAULT 0,
            cha_inr REAL DEFAULT 0,
            freight_inr REAL DEFAULT 0,
            transport_inr REAL DEFAULT 0,
            other_inr REAL DEFAULT 0,
            total_cost_inr REAL DEFAULT 0,
            total_weight_kg REAL DEFAULT 0,
            total_cbm REAL DEFAULT 0,
            cost_per_kg REAL DEFAULT 0,
            cost_per_cbm REAL DEFAULT 0,
            parsed_at TEXT
        )
        """
    )
    conn.commit()
    conn.close()


def extract_container_no_from_filename(file_name: str) -> str:
    stem = os.path.splitext(os.path.basename(file_name))[0]
    m = re.search(r"(?:^|[^A-Za-z0-9])((?:USSI|USI|MM|AS|RS|YW)[-_ ]?\d{1,5}|[A-Z]{4}\d{7})(?=$|[^A-Za-z0-9])", stem, re.I)
    if m:
        return m.group(1).upper().replace(" ", "-")
    clean = re.sub(r"[^A-Za-z0-9\-_]+", "_", stem).strip("_")
    return clean.upper()[:32] or "UNKNOWN_CONTAINER"


def _to_float(val: Any) -> float:
    if isinstance(val, (int, float)):
        return float(val)
    if val is None:
        return 0.0
    s = re.sub(r"[₹$,\s]", "", str(val)).strip()
    m = re.search(r"-?\d+(?:\.\d+)?", s)
    return float(m.group(0)) if m else 0.0


def parse_cost_sheet_excel(file_path: str) -> Dict[str, Any]:
    fname = os.path.basename(file_path)
    container_no = extract_container_no_from_filename(fname)
    duty = cha = freight = transport = other = total_cost = weight_kg = total_cbm = 0.0

    ext = os.path.splitext(fname)[1].lower()
    rows_iter: List[List[Any]] = []
    if ext in (".xlsx", ".xlsm"):
        wb = load_workbook(file_path, data_only=True, read_only=True)
        for ws in wb.worksheets[:6]:
            for row in ws.iter_rows(values_only=True):
                rows_iter.append(list(row))
        wb.close()
    elif ext == ".xls":
        try:
            import xlrd
            book = xlrd.open_workbook(file_path)
            for si in range(min(6, book.nsheets)):
                sh = book.sheet_by_index(si)
                for ri in range(sh.nrows):
                    rows_iter.append([sh.cell_value(ri, ci) for ci in range(sh.ncols)])
        except Exception:
            pass

    for row in rows_iter:
        cells = [c for c in row if c is not None and str(c).strip() != ""]
        if not cells:
            continue
        row_text = " ".join(str(c) for c in cells[:4]).lower()
        nums = [_to_float(c) for c in cells if _to_float(c) > 0]
        if not nums:
            continue
        val = max(nums)

        if any(k in row_text for k in ("grand total", "total cost", "net payable", "total landed", "all total", "total expense")):
            if val > total_cost:
                total_cost = val
        elif any(k in row_text for k in ("custom duty", "duty", "bcd", "igst", "social welfare")):
            if val < 10_000_000:
                duty += val if duty == 0 else 0
                if val > duty:
                    duty = val
        elif any(k in row_text for k in ("cha", "clearance", "agency", "broker", "customs handling")):
            if val < 2_000_000 and val > cha:
                cha = val
        elif any(k in row_text for k in ("ocean", "shipping line", "freight", "do charge", "thc", "cfs", "detention", "line charge")):
            if val < 10_000_000 and val > freight:
                freight = val
        elif any(k in row_text for k in ("transport", "rail", "concor", "cartage", "lorry", "delivery charge", "unloading")):
            if val < 5_000_000 and val > transport:
                transport = val
        elif "weight" in row_text or "wt" in row_text or "kgs" in row_text:
            for c_idx, c in enumerate(cells):
                if re.search(r"weight|kgs?|wt", str(c), re.I) and c_idx + 1 < len(cells):
                    w = _to_float(cells[c_idx + 1])
                    if 10 <= w <= 100_000 and w > weight_kg:
                        weight_kg = w
        elif "cbm" in row_text or "volume" in row_text:
            for c_idx, c in enumerate(cells):
                if re.search(r"cbm|volume", str(c), re.I) and c_idx + 1 < len(cells):
                    v = _to_float(cells[c_idx + 1])
                    if 0.1 <= v <= 200 and v > total_cbm:
                        total_cbm = v

    if total_cost <= 0:
        total_cost = round(duty + cha + freight + transport + other, 2)
    else:
        known_sum = duty + cha + freight + transport
        if total_cost > known_sum:
            other = round(total_cost - known_sum, 2)

    cost_per_kg = round(total_cost / weight_kg, 2) if weight_kg > 0 and total_cost > 0 else 0.0
    cost_per_cbm = round(total_cost / total_cbm, 2) if total_cbm > 0 and total_cost > 0 else 0.0

    return {
        "container_no": container_no,
        "file_path": os.path.abspath(file_path),
        "file_name": fname,
        "duty_inr": round(duty, 2),
        "cha_inr": round(cha, 2),
        "freight_inr": round(freight, 2),
        "transport_inr": round(transport, 2),
        "other_inr": round(other, 2),
        "total_cost_inr": round(total_cost, 2),
        "total_weight_kg": round(weight_kg, 2),
        "total_cbm": round(total_cbm, 3),
        "cost_per_kg": cost_per_kg,
        "cost_per_cbm": cost_per_cbm,
    }


def _collect_cost_sheet_dirs(extra_dirs: Optional[List[str]] = None) -> List[str]:
    dirs: List[str] = [DEFAULT_COST_SHEETS_DIR, LEGACY_COST_SHEETS_DIR]
    env_raw = os.environ.get("ML_COST_SHEETS_PATH") or os.environ.get("LEARNING_PATH_COST_SHEETS") or ""
    for tok in re.split(r"[;\n,]+", env_raw):
        p = tok.strip().strip('"').strip("'")
        if p:
            dirs.append(p)
    if extra_dirs:
        dirs.extend(extra_dirs)
    return list(dict.fromkeys([d for d in dirs if d]))


def run_actual_cost_sheet_training(extra_dirs: Optional[List[str]] = None) -> Dict[str, Any]:
    ensure_cost_sheets_table(DB_PATH)
    os.makedirs(DEFAULT_COST_SHEETS_DIR, exist_ok=True)
    readme_fp = os.path.join(DEFAULT_COST_SHEETS_DIR, "README_DROP_CONTAINER_COST_SHEETS.txt")
    if not os.path.exists(readme_fp):
        with open(readme_fp, "w", encoding="utf-8") as rf:
            rf.write(
                "Drop actual container cost sheet Excel files (.xlsx / .xlsm / .xls) here.\n"
                "Name each file with the Container No. (e.g. USSI-244.xlsx, MSKU1234567_Cost.xlsx).\n"
                "The 24/7 Local ML Daemon automatically learns Duty, CHA, Freight, Transport & Landed Cost!\n"
            )

    dirs = _collect_cost_sheet_dirs(extra_dirs)
    excel_files: List[str] = []
    for d in dirs:
        if os.path.isfile(d) and d.lower().endswith((".xlsx", ".xlsm", ".xls")):
            excel_files.append(d)
        elif os.path.isdir(d):
            for dp, _, fns in os.walk(d):
                for fn in fns:
                    if not fn.startswith("~$") and fn.lower().endswith((".xlsx", ".xlsm", ".xls")):
                        excel_files.append(os.path.join(dp, fn))

    conn = get_conn(DB_PATH)
    now_iso = datetime.now(timezone.utc).isoformat()
    parsed_records: List[Dict[str, Any]] = []
    for fp in sorted(set(excel_files)):
        try:
            rec = parse_cost_sheet_excel(fp)
            conn.execute(
                """
                INSERT INTO actual_cost_sheets (
                    container_no, file_path, file_name, duty_inr, cha_inr, freight_inr,
                    transport_inr, other_inr, total_cost_inr, total_weight_kg, total_cbm,
                    cost_per_kg, cost_per_cbm, parsed_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(file_path) DO UPDATE SET
                    container_no=excluded.container_no,
                    duty_inr=excluded.duty_inr,
                    cha_inr=excluded.cha_inr,
                    freight_inr=excluded.freight_inr,
                    transport_inr=excluded.transport_inr,
                    other_inr=excluded.other_inr,
                    total_cost_inr=excluded.total_cost_inr,
                    total_weight_kg=excluded.total_weight_kg,
                    total_cbm=excluded.total_cbm,
                    cost_per_kg=excluded.cost_per_kg,
                    cost_per_cbm=excluded.cost_per_cbm,
                    parsed_at=excluded.parsed_at
                """,
                (
                    rec["container_no"], rec["file_path"], rec["file_name"],
                    rec["duty_inr"], rec["cha_inr"], rec["freight_inr"], rec["transport_inr"],
                    rec["other_inr"], rec["total_cost_inr"], rec["total_weight_kg"], rec["total_cbm"],
                    rec["cost_per_kg"], rec["cost_per_cbm"], now_iso,
                ),
            )
            parsed_records.append(rec)
        except Exception:
            continue

    conn.commit()
    rows = conn.execute("SELECT container_no, duty_inr, cha_inr, freight_inr, transport_inr, total_cost_inr, total_weight_kg, total_cbm, cost_per_kg, cost_per_cbm FROM actual_cost_sheets").fetchall()
    conn.close()

    # Anti-Overfit Ridge Cost Estimator: IQR Winsorization + StandardScaler + K-Fold Cross-Validation
    valid_rows = [r for r in rows if float(r[5] or 0) > 0]
    mae_inr = 0.0
    val_mae_inr = 0.0
    overfit_gap_pct = 0.0
    r2_score = 0.0
    selected_alpha = 25.0
    model_trained = False
    if len(valid_rows) >= 3:
        X = np.array(
            [[float(r[6] or 0), float(r[7] or 0), float(r[1] or 0), float(r[2] or 0), float(r[3] or 0)] for r in valid_rows],
            dtype=np.float64,
        )
        y_raw = np.array([float(r[5] or 0) for r in valid_rows], dtype=np.float64)
        # IQR / Percentile clipping so extreme outliers cannot cause overfitting
        if len(y_raw) >= 6:
            q1, q3 = np.percentile(y_raw, [15, 85])
            iqr = max(1.0, q3 - q1)
            y = np.clip(y_raw, max(1.0, q1 - 1.5 * iqr), q3 + 1.5 * iqr)
        else:
            y = y_raw

        n_splits = max(2, min(5, len(valid_rows) // 2))
        kf = KFold(n_splits=n_splits, shuffle=True, random_state=42)

        if len(valid_rows) >= 6:
            pipe = Pipeline([
                ("scaler", StandardScaler()),
                ("ridge", RidgeCV(alphas=np.array([5.0, 15.0, 30.0, 60.0, 100.0]), cv=kf, scoring="neg_mean_absolute_error")),
            ])
            pipe.fit(X, y)
            selected_alpha = float(pipe.named_steps["ridge"].alpha_)
        else:
            # Small-sample guard: enforce strong L2 penalty (alpha=25.0) to strictly prevent overfitting when n < 6
            selected_alpha = 25.0
            pipe = Pipeline([
                ("scaler", StandardScaler()),
                ("ridge", Ridge(alpha=selected_alpha)),
            ])
            pipe.fit(X, y)

        train_preds = pipe.predict(X)
        mae_inr = round(float(np.mean(np.abs(y - train_preds))), 2)
        cv_preds = cross_val_predict(
            Pipeline([("scaler", StandardScaler()), ("ridge", Ridge(alpha=selected_alpha))]),
            X, y, cv=kf,
        )
        val_mae_inr = round(float(np.mean(np.abs(y - cv_preds))), 2)
        overfit_gap_pct = round(abs(val_mae_inr - mae_inr) / max(1.0, val_mae_inr) * 100.0, 2)

        # Auto-dampen if out-of-fold gap exceeds 15%
        if overfit_gap_pct > 15.0:
            selected_alpha = max(selected_alpha * 3.0, 60.0)
            pipe = Pipeline([("scaler", StandardScaler()), ("ridge", Ridge(alpha=selected_alpha))])
            pipe.fit(X, y)
            train_preds = pipe.predict(X)
            cv_preds = cross_val_predict(pipe, X, y, cv=kf)
            mae_inr = round(float(np.mean(np.abs(y - train_preds))), 2)
            val_mae_inr = round(float(np.mean(np.abs(y - cv_preds))), 2)
            overfit_gap_pct = round(abs(val_mae_inr - mae_inr) / max(1.0, val_mae_inr) * 100.0, 2)

        denom = float(np.sum((y - np.mean(y)) ** 2))
        r2_score = round(float(1.0 - np.sum((y - cv_preds) ** 2) / denom), 4) if denom > 0 else 0.0
        os.makedirs(MODELS_DIR, exist_ok=True)
        joblib.dump(pipe, COST_SHEET_MODEL_PATH)
        model_trained = True

    containers_map = {
        str(r[0]): {
            "dutyInr": r[1],
            "chaInr": r[2],
            "freightInr": r[3],
            "transportInr": r[4],
            "totalActualCostInr": r[5],
            "weightKg": r[6],
            "cbm": r[7],
            "costPerKg": r[8],
            "costPerCbm": r[9],
        }
        for r in rows
    }

    summary = {
        "modelId": "actual_cost_sheet_ml",
        "sheetsParsed": len(rows),
        "newlyProcessed": len(parsed_records),
        "validCostSheets": len(valid_rows),
        "ridgeModelTrained": model_trained,
        "trainMaeInr": mae_inr,
        "valMaeInr": val_mae_inr,
        "overfitGapPct": overfit_gap_pct,
        "l2AlphaSelected": selected_alpha,
        "trainR2": r2_score,
        "antiOverfitPolicy": "StandardScaler + RidgeCV + IQR_Winsorize + KFold_CV",
        "watchedFolders": dirs,
        "containers": containers_map,
        "trainedAt": now_iso,
    }
    os.makedirs(DATA_STORE_DIR, exist_ok=True)
    with open(COST_SHEET_SUMMARY_PATH, "w", encoding="utf-8") as fp:
        json.dump(summary, fp, ensure_ascii=False, indent=2)

    # Sync summary directly to MongoDB LoadingPlanModelState so UI & Meta-Hub see live state
    client = None
    try:
        client, db = get_mongo_db()
        if db is not None:
            db["loadingplanmodelstates"].update_one(
                {"modelKey": "primary_loading_plan_model"},
                {"$set": {"featureWeights.actualCostSheetMlState": {k: v for k, v in summary.items() if k != "containers"}}},
                upsert=True,
            )
    except Exception:
        pass
    finally:
        if client is not None:
            try:
                client.close()
            except Exception:
                pass

    return summary
