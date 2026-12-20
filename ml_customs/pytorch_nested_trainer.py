#!/usr/bin/env python3
"""
Autonomous Nightly PyTorch + scikit-learn Nested Neural Intent & Confidence Trainer
Runs strictly inside the 12:00 AM - 7:00 AM IST autonomous window (via scripts/vps_autonomous_loop.js)
when KVM resource policy is GREEN. Automatically scales CPU threads for KVM 4 (4 vCPU) & KVM 8 (8 vCPU).

Implements:
- scikit-learn TfidfVectorizer feature extraction
- PyTorch 3-Timescale Nested Learning MLP (inner_fast / middle_consolidation / outer_meta_stability param groups)
- L2 weight decay anti-overfitting + Golden Validation Eval + Automatic Checkpoint Rollback
"""

import json
import os
import re
import shutil
from datetime import datetime, timezone
from pathlib import Path
from typing import List, Tuple

import numpy as np
import torch
import torch.nn as nn
from sklearn.feature_extraction.text import TfidfVectorizer

APP_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = APP_DIR / "ml_customs" / "data"
DISTILLED_PATH = DATA_DIR / "distilled_student_knowledge.jsonl"
CHECKPOINT_PATH = DATA_DIR / "pytorch_intent_router.pt"
BACKUP_CHECKPOINT_PATH = DATA_DIR / "pytorch_intent_router.prev.pt"
STATUS_PATH = DATA_DIR / "pytorch_training_status.json"

INTENT_CLASSES = [
    "receipt_lookup",
    "container_eta",
    "vip_report_export",
    "arrival_notification",
    "general_cargo_chat",
]


def infer_intent_label(text: str) -> int:
    s = (text or "").lower()
    if re.search(r"\b(arrival|arrived|ready for delivery|maal aa gaya|godown)\b", s):
        return 3
    if re.search(r"\b(jpg|jpeg|pdf|excel|xlsx|loading\s*list|loading\s*sheet|summary|dispatch|ledger|khata)\b", s):
        return 2
    if re.search(r"\b(2[3-9]\d{6,9}|receipt|rcpt|slip|marka)\b", s):
        return 0
    if re.search(r"\b(ussi|usi|eta|container|vessel|transit|port|mundra|khatuwas)\b", s):
        return 1
    return 4


class NestedIntentRouterNet(nn.Module):
    """3-Timescale Nested Learning MLP: fast input adapter -> middle consolidation -> slow output head."""

    def __init__(self, in_dim: int, num_classes: int):
        super().__init__()
        self.inner_fast = nn.Sequential(nn.Linear(in_dim, 64), nn.ReLU(), nn.Dropout(0.2))
        self.middle_consolidation = nn.Sequential(nn.Linear(64, 32), nn.ReLU(), nn.Dropout(0.15))
        self.outer_meta_head = nn.Linear(32, num_classes)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        h = self.inner_fast(x)
        h = self.middle_consolidation(h)
        return self.outer_meta_head(h)


def load_training_samples() -> Tuple[List[str], List[int]]:
    texts: List[str] = []
    labels: List[int] = []

    if DISTILLED_PATH.exists():
        for line in DISTILLED_PATH.read_text(encoding="utf-8", errors="ignore").splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
                q = str(obj.get("instruction") or "").strip()
                if len(q) >= 3:
                    texts.append(q)
                    labels.append(infer_intent_label(q))
            except Exception:
                continue

    # Anchor golden domain examples so all 5 classes always stay balanced & never collapse/overfit
    anchors = [
        ("Receipt 261202047 marka WINK25 warehouse RS-21 status", 0),
        ("Check receipt #261205060 item details", 0),
        ("USSI-380 container ETA and transit status", 1),
        ("When will container USSI-377 arrive at Mundra", 1),
        ("Send USSI-380 loading list in Excel PDF and JPG", 2),
        ("ECG in transit shipment summary report", 2),
        ("Arrival Notification: Receipt 261202047 has arrived ready for delivery", 3),
        ("Aapka maal aa gaya hai godown se pickup ready hai", 3),
        ("Hello sir good morning how can I track my shipment", 4),
        ("Thank you sir ok noted", 4),
    ]
    for txt, lbl in anchors:
        texts.append(txt)
        labels.append(lbl)

    return texts, labels


def main() -> None:
    cpu_count = os.cpu_count() or 4
    safe_threads = max(2, min(4, cpu_count // 2 if cpu_count >= 4 else cpu_count))
    torch.set_num_threads(safe_threads)
    torch.manual_seed(42)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    device_name = torch.cuda.get_device_name(0) if device.type == "cuda" else f"CPU ({safe_threads}/{cpu_count} threads)"

    texts, labels = load_training_samples()
    vectorizer = TfidfVectorizer(max_features=256, ngram_range=(1, 2), sublinear_tf=True)
    X_np = vectorizer.fit_transform(texts).toarray().astype(np.float32)
    y_np = np.array(labels, dtype=np.int64)

    n = len(texts)
    idx = np.arange(n)
    rng = np.random.default_rng(42)
    rng.shuffle(idx)
    val_size = max(4, min(20, n // 5))
    val_idx, train_idx = idx[:val_size], idx[val_size:]

    X_train = torch.from_numpy(X_np[train_idx]).to(device)
    y_train = torch.from_numpy(y_np[train_idx]).to(device)
    X_val = torch.from_numpy(X_np[val_idx]).to(device)
    y_val = torch.from_numpy(y_np[val_idx]).to(device)

    model = NestedIntentRouterNet(in_dim=X_np.shape[1], num_classes=len(INTENT_CLASSES)).to(device)
    # 3-Timescale Nested Learning optimizer parameter groups (fast -> middle -> slow meta head)
    optimizer = torch.optim.AdamW(
        [
            {"params": model.inner_fast.parameters(), "lr": 0.012, "weight_decay": 1e-3},
            {"params": model.middle_consolidation.parameters(), "lr": 0.006, "weight_decay": 2e-3},
            {"params": model.outer_meta_head.parameters(), "lr": 0.003, "weight_decay": 4e-3},
        ]
    )
    criterion = nn.CrossEntropyLoss()

    best_val_loss = float("inf")
    patience = 4
    stale_epochs = 0
    epochs_ran = 0
    final_train_loss = 0.0

    for epoch in range(1, 26):
        epochs_ran = epoch
        model.train()
        optimizer.zero_grad()
        logits = model(X_train)
        loss = criterion(logits, y_train)
        loss.backward()
        nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        optimizer.step()
        final_train_loss = float(loss.item())

        model.eval()
        with torch.no_grad():
            val_logits = model(X_val)
            val_loss = float(criterion(val_logits, y_val).item())
        if val_loss + 1e-4 < best_val_loss:
            best_val_loss = val_loss
            stale_epochs = 0
        else:
            stale_epochs += 1
            if stale_epochs >= patience:
                break

    model.eval()
    with torch.no_grad():
        val_preds = model(X_val).argmax(dim=1)
        val_acc_pct = round(float((val_preds == y_val).float().mean().item() * 100.0), 1)
        train_preds = model(X_train).argmax(dim=1)
        train_acc_pct = round(float((train_preds == y_train).float().mean().item() * 100.0), 1)

    prev_best = 0.0
    prev_history = []
    if STATUS_PATH.exists():
        try:
            prev_obj = json.loads(STATUS_PATH.read_text(encoding="utf-8"))
            prev_best = float(prev_obj.get("bestValAccuracyPct") or 0.0)
            if isinstance(prev_obj.get("history"), list):
                prev_history = prev_obj.get("history")[-29:]
        except Exception:
            prev_best = 0.0
            prev_history = []

    rolled_back = False
    if prev_best > 0 and (val_acc_pct + 5.0 < prev_best) and BACKUP_CHECKPOINT_PATH.exists():
        shutil.copyfile(BACKUP_CHECKPOINT_PATH, CHECKPOINT_PATH)
        rolled_back = True
    else:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        if CHECKPOINT_PATH.exists():
            shutil.copyfile(CHECKPOINT_PATH, BACKUP_CHECKPOINT_PATH)
        torch.save(
            {
                "state_dict": model.state_dict(),
                "vocab": vectorizer.vocabulary_,
                "classes": INTENT_CLASSES,
                "val_acc_pct": val_acc_pct,
                "trained_at": datetime.now(timezone.utc).isoformat(),
            },
            CHECKPOINT_PATH,
        )

    now_utc = datetime.now(timezone.utc)
    ist_hour = (now_utc.hour + 5 + (now_utc.minute + 30) // 60) % 24
    ist_min = (now_utc.minute + 30) % 60
    ist_label = f"{now_utc.strftime('%d-%b')} {ist_hour:02d}:{ist_min:02d} IST"

    run_entry = {
        "ts": now_utc.isoformat(),
        "istLabel": ist_label,
        "status": "AUTO_ROLLED_BACK" if rolled_back else "PYTORCH_TRAINED_OK",
        "device": device.type,
        "deviceName": device_name,
        "valAccuracyPct": val_acc_pct,
        "trainAccuracyPct": train_acc_pct,
        "finalTrainLoss": round(final_train_loss, 4),
        "epochsRan": epochs_ran,
        "samplesTotal": n,
        "cpuCores": cpu_count,
        "cpuThreads": safe_threads,
    }
    history = prev_history + [run_entry]

    status = {
        "status": run_entry["status"],
        "pytorchVersion": torch.__version__,
        "device": device.type,
        "deviceName": device_name,
        "cpuCoresDetected": cpu_count,
        "cpuThreadsUsed": safe_threads,
        "samplesTotal": n,
        "trainSamples": len(train_idx),
        "valSamples": len(val_idx),
        "epochsRan": epochs_ran,
        "earlyStopped": stale_epochs >= patience,
        "finalTrainLoss": round(final_train_loss, 4),
        "trainAccuracyPct": train_acc_pct,
        "valAccuracyPct": val_acc_pct,
        "bestValAccuracyPct": max(prev_best, val_acc_pct),
        "rolledBack": rolled_back,
        "nestedParamGroups": ["inner_fast(lr=0.012)", "middle_consolidation(lr=0.006)", "outer_meta_head(lr=0.003)"],
        "checkpointFile": str(CHECKPOINT_PATH.name),
        "completedAt": now_utc.isoformat(),
        "istLabel": ist_label,
        "totalRuns": len(history),
        "history": history,
    }
    STATUS_PATH.write_text(json.dumps(status, indent=2), encoding="utf-8")
    print("[PYTORCH-NESTED-TRAINER]", json.dumps(status))


if __name__ == "__main__":
    main()
