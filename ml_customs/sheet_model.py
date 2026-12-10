"""USI-CLM v1 — Own Domain Language & Vector Model for Unstructured Supplier Sheets.

Combines three locally-trained components with zero external API requirement:
1. Column Role Classifier: char-ngram header TF-IDF + 12 value-shape statistics ->
   multinomial logistic regression across all 16 canonical packing-list & invoice fields.
   Works even when headers are missing, misspelled, or Chinese-only.
2. Bilingual Customs Phrase & HSN/UQC Knowledge Table: harvested from customs_knowledge.db
   (supplier_packing_items + packing_split_mappings + boe_items) and item_rename_suggestions.json.
3. Domain Semantic Vectorizer: converts extracted rows into normalized sparse/dense vectors
   ready for MongoDB storage (`ClearanceVectorDoc` & `customs_ml_vectors`).

Exports BOTH:
- `ml_customs/data/sheet_column_model.joblib` + `column_vectors.npz` (Python runtime)
- `ml_customs/data/customs_language_model.json` (portable JSON runtime for Next.js / Vercel)

Usage:
  py -m ml_customs.sheet_model train "data for lerning"
  py -m ml_customs.sheet_model predict workbook.xlsx
"""
from __future__ import annotations

import json
import math
import re
import sqlite3
import sys
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import joblib
import numpy as np
import openpyxl
import pandas as pd
from scipy import sparse
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression

from .clearance_schema import CANONICAL_FIELDS
from .semantic_schema_matcher import _rule_field

DATA_DIR = Path(__file__).resolve().parent / "data"
MODEL_PATH = DATA_DIR / "sheet_column_model.joblib"
PORTABLE_MODEL_PATH = DATA_DIR / "customs_language_model.json"
VECTOR_PATH = DATA_DIR / "column_vectors.npz"
VECTOR_LABELS_PATH = DATA_DIR / "column_vectors_labels.json"
DB_PATH = DATA_DIR / "customs_knowledge.db"
RENAME_PATH = DATA_DIR / "item_rename_suggestions.json"

OTHER = "other"
CJK = re.compile(r"[\u4e00-\u9fff]")
HEADER_JUNK = {
    "DESCRIPTION", "ENGLISH", "CHINESE", "MATERIAL", "MODEL", "MODEL NO", "MODEL NO.",
    "USE FOR", "ITEM", "ITEM NAME", "COMMODITY", "PRODUCT", "PRODUCT NAME", "MARK",
    "QTY", "CTN", "UNIT", "PRICE", "AMOUNT", "CBM", "WEIGHT", "TOTAL", "SUBTOTAL",
    "品名", "中文品名", "英文品名", "材质", "型号", "用途", "数量", "箱数", "单位", "单价", "金额",
}


def _text(value: Any) -> str:
    if value is None or (isinstance(value, float) and math.isnan(value)):
        return ""
    return re.sub(r"\s+", " ", str(value)).strip()


def _to_float(value: Any) -> Optional[float]:
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)) and not (isinstance(value, float) and math.isnan(value)):
        return float(value)
    raw = _text(value).replace(",", "").replace("$", "").replace("¥", "").replace("￥", "")
    if not raw:
        return None
    try:
        return float(raw)
    except ValueError:
        return None


def value_features(values: Sequence[Any]) -> List[float]:
    """12 language-independent shape statistics of the cells under a header."""
    cells = [v for v in values if _text(v)]
    n = max(1, len(values))
    if not cells:
        return [1.0] + [0.0] * 11
    texts = [_text(v) for v in cells]
    nums = [x for x in (_to_float(v) for v in cells) if x is not None]
    numeric_ratio = len(nums) / len(cells)
    ints = [x for x in nums if abs(x - round(x)) < 1e-9]
    int_ratio = len(ints) / max(1, len(nums))
    mean = float(np.mean(nums)) if nums else 0.0
    max_val = float(max(nums)) if nums else 0.0
    serial = 0.0
    if len(ints) >= 3 and len(ints) == len(nums):
        diffs = np.diff(nums[:12])
        serial = float(np.all(diffs == 1))
    alpha_texts = [t for t in texts if re.search(r"[A-Za-z]", t)]
    upper_ratio = float(np.mean([t == t.upper() for t in alpha_texts])) if alpha_texts else 0.0
    return [
        1.0 - len(cells) / n,                                                     # 0 empty_ratio
        numeric_ratio,                                                            # 1 numeric_ratio
        int_ratio,                                                                # 2 int_ratio
        math.log10(1.0 + abs(mean)),                                              # 3 log_mean
        math.log10(1.0 + abs(max_val)),                                           # 4 log_max
        float(np.mean([len(t) for t in texts])) / 40.0,                           # 5 avg_len
        float(np.mean([bool(re.search(r"[A-Za-z]", t)) for t in texts])),         # 6 latin_ratio
        float(np.mean([bool(CJK.search(t)) for t in texts])),                     # 7 cjk_ratio
        float(np.mean([bool(re.fullmatch(r"\d{4}[-/.]\d{1,2}[-/.]\d{1,2}.*", t)) for t in texts])),  # 8 date_ratio
        serial,                                                                   # 9 serial_123
        upper_ratio,                                                              # 10 upper_ratio
        len(set(texts)) / len(texts),                                             # 11 uniqueness
    ]


def _header_text(header: Any) -> str:
    return re.sub(r"[\s_./\\:：()（）\[\]{}\-]+", " ", _text(header).lower()).strip()


class SheetColumnModel:
    VALUE_SCALE = 2.0

    def __init__(self, max_features: int = 800) -> None:
        self.vectorizer = TfidfVectorizer(
            analyzer="char_wb",
            ngram_range=(2, 4),
            min_df=2,
            max_features=max_features,
            sublinear_tf=True,
        )
        self.classifier = LogisticRegression(max_iter=2000, C=5.0, class_weight="balanced")
        self.fitted = False

    def _matrix(self, headers: Sequence[str], values: Sequence[Sequence[Any]], fit: bool = False):
        texts = [_header_text(h) or "empty header" for h in headers]
        text_part = self.vectorizer.fit_transform(texts) if fit else self.vectorizer.transform(texts)
        value_part = sparse.csr_matrix(np.array([value_features(v) for v in values], dtype=float))
        return sparse.hstack([text_part, value_part * self.VALUE_SCALE]).tocsr()

    def fit(self, headers: Sequence[str], values: Sequence[Sequence[Any]], labels: Sequence[str]) -> Dict[str, float]:
        X = self._matrix(headers, values, fit=True)
        self.classifier.fit(X, labels)
        self.fitted = True
        return {"samples": float(len(labels)), "train_accuracy": float(self.classifier.score(X, labels))}

    def predict_columns(self, headers: Sequence[Any], values: Sequence[Sequence[Any]]) -> List[Tuple[str, float]]:
        if not self.fitted or not headers:
            return [(OTHER, 0.0)] * len(headers)
        proba = self.classifier.predict_proba(self._matrix([_header_text(h) for h in headers], values))
        classes = list(self.classifier.classes_)
        return [(classes[int(np.argmax(p))], float(np.max(p))) for p in proba]

    def assign(self, headers: Sequence[Any], values: Sequence[Sequence[Any]], min_prob: float = 0.50) -> Dict[str, Tuple[int, float]]:
        """Assign at most one column per canonical field, highest probability first."""
        if not self.fitted or not headers:
            return {}
        proba = self.classifier.predict_proba(self._matrix([_header_text(h) for h in headers], values))
        classes = list(self.classifier.classes_)
        cands = sorted(
            (
                (float(proba[i, j]), classes[j], i)
                for i in range(len(headers))
                for j in range(len(classes))
                if classes[j] != OTHER
            ),
            reverse=True,
        )
        out: Dict[str, Tuple[int, float]] = {}
        used = set()
        for p, field, col in cands:
            if p < min_prob:
                break
            if field in out or col in used:
                continue
            out[field] = (col, round(p, 4))
            used.add(col)
        return out

    def export_portable(self) -> Dict[str, Any]:
        """Export weights & vocab to compact JSON so TypeScript/Vercel runs the exact same model."""
        vocab_items = sorted(self.vectorizer.vocabulary_.items(), key=lambda kv: kv[1])
        vocab = [k for k, _ in vocab_items]
        idf = [round(float(x), 5) for x in self.vectorizer.idf_]
        classes = [str(c) for c in self.classifier.classes_]
        coef = [[round(float(w), 5) for w in row] for row in self.classifier.coef_]
        intercept = [round(float(b), 5) for b in self.classifier.intercept_]
        return {
            "ngramRange": [2, 4],
            "sublinearTf": True,
            "valueScale": self.VALUE_SCALE,
            "vocab": vocab,
            "idf": idf,
            "classes": classes,
            "coef": coef,
            "intercept": intercept,
        }


_MODEL: Optional[SheetColumnModel] = None


def load_model() -> Optional[SheetColumnModel]:
    global _MODEL
    if _MODEL is None and MODEL_PATH.exists():
        try:
            _MODEL = joblib.load(MODEL_PATH)
        except Exception as exc:
            print(f"[sheet_model] cannot load model: {exc}")
    return _MODEL


# ---------------------------------------------------------------- fast harvesting
def _find_header_row_rows(rows: List[List[Any]]) -> Optional[Tuple[int, Dict[int, str]]]:
    best: Tuple[int, Dict[int, str]] = (-1, {})
    for r, row in enumerate(rows[:26]):
        hits = {c: f for c, cell in enumerate(row) if (f := _rule_field(_text(cell)))}
        if len(hits) > len(best[1]):
            best = (r, hits)
    if len(best[1]) >= 3 and ("description" in best[1].values() or "chinese_name" in best[1].values()):
        return best
    return None


def harvest(folder: Path, limit_files: int = 180) -> Tuple[List[str], List[List[Any]], List[str]]:
    """Fast read_only openpyxl harvesting across supplier workbooks."""
    headers: List[str] = []
    values: List[List[Any]] = []
    labels: List[str] = []
    files = [
        p for p in sorted(folder.rglob("*.xlsx"))
        if not p.name.startswith("~$") and "IMAGE" not in p.name.upper()
    ]
    # Sample evenly across the whole corpus so all supplier/USI formats are represented.
    if len(files) > limit_files:
        step = len(files) / limit_files
        files = [files[int(i * step)] for i in range(limit_files)]

    for path in files:
        wb = None
        try:
            wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
            for sname in wb.sheetnames[:12]:
                ws = wb[sname]
                rows: List[List[Any]] = []
                for idx, row in enumerate(ws.iter_rows(values_only=True)):
                    rows.append(list(row[:26]))
                    if idx >= 75:
                        break
                if len(rows) < 3:
                    continue
                found = _find_header_row_rows(rows)
                if not found:
                    continue
                h_row, hits = found
                body = rows[h_row + 1: h_row + 51]
                col_count = len(rows[h_row])
                for col in range(col_count):
                    head = _text(rows[h_row][col])
                    if not head and col not in hits:
                        continue
                    col_vals = [r[col] if col < len(r) else None for r in body]
                    headers.append(head)
                    values.append(col_vals)
                    labels.append(hits.get(col, OTHER))
        except Exception:
            continue
        finally:
            if wb is not None:
                try:
                    wb.close()
                except Exception:
                    pass
    return headers, values, labels


def harvest_bilingual_lexicon() -> Tuple[Dict[str, Dict[str, Any]], Dict[str, float]]:
    """Build compact Chinese->English customs lexicon + domain token IDF weights from SQLite & JSON."""
    cn_to_en: Dict[str, Counter] = defaultdict(Counter)
    cn_meta: Dict[str, Dict[str, Counter]] = defaultdict(lambda: {"material": Counter(), "useFor": Counter(), "uqc": Counter()})
    en_hsn: Dict[str, Counter] = defaultdict(Counter)
    en_uqc: Dict[str, Counter] = defaultdict(Counter)
    token_df: Counter = Counter()
    total_docs = 0

    def _valid_text(s: str) -> bool:
        return bool(s) and len(s) >= 2 and s.upper() not in HEADER_JUNK and not re.fullmatch(r"[\d.,/\-\s]+", s)

    if DB_PATH.exists():
        try:
            con = sqlite3.connect(DB_PATH)
            for cn, en, mat, use_for, unit in con.execute(
                "SELECT chinese_name, english_name, material, use_for, unit FROM supplier_packing_items"
            ):
                cn_s, en_s = _text(cn), _text(en)
                if _valid_text(cn_s) and _valid_text(en_s) and CJK.search(cn_s) and re.search(r"[A-Za-z]{2,}", en_s) and not CJK.search(en_s):
                    cn_to_en[cn_s][en_s.upper()] += 1
                    if _valid_text(_text(mat)) and not CJK.search(_text(mat)):
                        cn_meta[cn_s]["material"][_text(mat).upper()] += 1
                    if _valid_text(_text(use_for)) and not CJK.search(_text(use_for)):
                        cn_meta[cn_s]["useFor"][_text(use_for).upper()] += 1
                    if _text(unit).upper() in {"PCS", "KGS", "DOZ"}:
                        cn_meta[cn_s]["uqc"][_text(unit).upper()] += 1
                doc_tokens = set(re.findall(r"[A-Z0-9]{2,}|[\u4e00-\u9fff]{2,}", f"{en_s} {cn_s}".upper()))
                if doc_tokens:
                    total_docs += 1
                    for tok in doc_tokens:
                        token_df[tok] += 1

            for orig, decl, hsn, uqc in con.execute(
                "SELECT original_item_name, declared_item_name, hsn_code, uqc FROM packing_split_mappings"
            ):
                orig_s, decl_s, hsn_s, uqc_s = _text(orig).upper(), _text(decl).upper(), _text(hsn), _text(uqc).upper()
                if _valid_text(decl_s) and hsn_s and len(re.sub(r"\D", "", hsn_s)) >= 6:
                    clean_hsn = re.sub(r"\D", "", hsn_s)[:8]
                    en_hsn[decl_s][clean_hsn] += 1
                    if _valid_text(orig_s):
                        en_hsn[orig_s][clean_hsn] += 1
                if _valid_text(decl_s) and uqc_s in {"PCS", "KGS", "DOZ"}:
                    en_uqc[decl_s][uqc_s] += 1
                doc_tokens = set(re.findall(r"[A-Z0-9]{2,}|[\u4e00-\u9fff]{2,}", f"{orig_s} {decl_s}"))
                if doc_tokens:
                    total_docs += 1
                    for tok in doc_tokens:
                        token_df[tok] += 1
            con.close()
        except Exception as exc:
            print(f"[sheet_model] DB lexicon warning: {exc}")

    # Merge any Chinese keys from item_rename_suggestions.json
    if RENAME_PATH.exists():
        try:
            raw = json.loads(RENAME_PATH.read_text(encoding="utf-8"))
            mappings = raw.get("mappings", raw) if isinstance(raw, dict) else {}
            for k, entry in mappings.items():
                if not isinstance(entry, dict):
                    continue
                k_s = _text(k)
                sug = _text(entry.get("suggestedCustomsName", "")).upper()
                hsn = re.sub(r"\D", "", _text(entry.get("hsnCode", "")))[:8]
                uqc = _text(entry.get("uqc", "")).upper()
                if CJK.search(k_s) and _valid_text(sug) and not CJK.search(sug):
                    cn_to_en[k_s][sug] += 2
                if _valid_text(k_s) and len(hsn) >= 6:
                    en_hsn[k_s.upper()][hsn] += 2
                if _valid_text(k_s) and uqc in {"PCS", "KGS", "DOZ"}:
                    en_uqc[k_s.upper()][uqc] += 2
        except Exception:
            pass

    lexicon: Dict[str, Dict[str, Any]] = {}
    for cn_key, counts in sorted(cn_to_en.items(), key=lambda kv: -sum(kv[1].values()))[:1500]:
        en_best = counts.most_common(1)[0][0]
        entry: Dict[str, Any] = {"en": en_best}
        if en_hsn.get(en_best):
            entry["hsn"] = en_hsn[en_best].most_common(1)[0][0]
        if cn_meta[cn_key]["uqc"]:
            entry["uqc"] = cn_meta[cn_key]["uqc"].most_common(1)[0][0]
        elif en_uqc.get(en_best):
            entry["uqc"] = en_uqc[en_best].most_common(1)[0][0]
        if cn_meta[cn_key]["material"]:
            entry["mat"] = cn_meta[cn_key]["material"].most_common(1)[0][0]
        if cn_meta[cn_key]["useFor"]:
            entry["use"] = cn_meta[cn_key]["useFor"].most_common(1)[0][0]
        lexicon[cn_key] = entry

    # Compact IDF dictionary (top 1200 informative customs tokens)
    total_docs = max(1, total_docs)
    token_idf: Dict[str, float] = {}
    for tok, df in token_df.most_common(1200):
        if df >= 2:
            token_idf[tok] = round(math.log((total_docs + 1) / (df + 1)) + 1.0, 4)

    return lexicon, token_idf


def save_vectors(model: SheetColumnModel, headers: Sequence[str], values: Sequence[Sequence[Any]], labels: Sequence[str]) -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    matrix = model._matrix([_header_text(h) for h in headers], values)
    sparse.save_npz(VECTOR_PATH, matrix)
    VECTOR_LABELS_PATH.write_text(
        json.dumps([{"header": h, "label": l} for h, l in zip(headers, labels)], ensure_ascii=False),
        encoding="utf-8",
    )


def train(folder: Path, limit_files: int = 180) -> Dict[str, Any]:
    headers, values, labels = harvest(folder, limit_files=limit_files)
    if len(set(labels)) < 3 or len(labels) < 30:
        raise RuntimeError(f"Not enough labelled columns found in {folder} ({len(labels)}).")
    model = SheetColumnModel(max_features=800)
    stats = model.fit(headers, values, labels)

    # 20% holdout validation (with headers AND header-less value-only test)
    idx = np.arange(len(labels))
    test = idx % 5 == 0
    check = SheetColumnModel(max_features=800)
    check.fit(
        [h for h, t in zip(headers, test) if not t],
        [v for v, t in zip(values, test) if not t],
        [l for l, t in zip(labels, test) if not t],
    )
    pred = [p for p, _ in check.predict_columns([h for h, t in zip(headers, test) if t], [v for v, t in zip(values, test) if t])]
    truth = [l for l, t in zip(labels, test) if t]
    stats["holdout_accuracy"] = round(float(np.mean([a == b for a, b in zip(pred, truth)])), 4)
    blind = [p for p, _ in check.predict_columns([""] * int(test.sum()), [v for v, t in zip(values, test) if t])]
    stats["holdout_accuracy_without_headers"] = round(float(np.mean([a == b for a, b in zip(blind, truth)])), 4)

    lexicon, token_idf = harvest_bilingual_lexicon()
    stats["bilingual_lexicon_entries"] = len(lexicon)
    stats["semantic_vocab_tokens"] = len(token_idf)
    stats["classes"] = sorted(set(labels))

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    joblib.dump(model, MODEL_PATH)
    save_vectors(model, headers, values, labels)

    portable = {
        "modelName": "USI-CLM-v1",
        "trainedAt": datetime.now(timezone.utc).isoformat(),
        "metrics": {
            "samples": int(stats["samples"]),
            "trainAccuracy": round(float(stats["train_accuracy"]), 4),
            "holdoutAccuracy": stats["holdout_accuracy"],
            "holdoutWithoutHeaders": stats["holdout_accuracy_without_headers"],
            "bilingualLexiconEntries": len(lexicon),
            "semanticVocabTokens": len(token_idf),
        },
        "columnClassifier": model.export_portable(),
        "bilingualLexicon": lexicon,
        "tokenIdf": token_idf,
    }
    PORTABLE_MODEL_PATH.write_text(json.dumps(portable, ensure_ascii=False), encoding="utf-8")
    stats["portable_model_kb"] = round(PORTABLE_MODEL_PATH.stat().st_size / 1024.0, 1)
    return stats


def main() -> int:
    if len(sys.argv) >= 3 and sys.argv[1] == "train":
        limit = int(sys.argv[3]) if len(sys.argv) >= 4 else 180
        print(json.dumps(train(Path(sys.argv[2]), limit_files=limit), indent=2))
        return 0
    if len(sys.argv) >= 3 and sys.argv[1] == "predict":
        model = load_model()
        if model is None:
            print('No trained model yet. Run: py -m ml_customs.sheet_model train "data for lerning"')
            return 1
        for name, frame in pd.read_excel(sys.argv[2], sheet_name=None, header=None, dtype=object).items():
            rows = frame.values.tolist()
            found = _find_header_row_rows(rows)
            row = found[0] if found else 0
            heads = [_text(x) for x in rows[row]]
            vals = [[r[c] if c < len(r) else None for r in rows[row + 1: row + 51]] for c in range(len(heads))]
            print(name, model.assign(heads, vals))
        return 0
    print(__doc__)
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
