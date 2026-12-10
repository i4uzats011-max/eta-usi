"""Semantic header matching with multilingual sentence embeddings and a safe fallback."""
from __future__ import annotations

import os
import re
from functools import lru_cache
from typing import Dict, List, Optional, Sequence, Tuple

import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity

from .clearance_schema import CANONICAL_FIELDS, HeaderMapping


FIELD_LABELS: Dict[str, Sequence[str]] = {
    "description": ("item description", "product name", "goods description", "英文品名", "品名", "商品名称", "品名描述"),
    "chinese_name": ("Chinese item name", "Chinese description", "中文品名", "中文名称", "品名(中文)"),
    "mark": ("shipping mark", "brand mark", "marka", "唛头", "唛头/箱号", "客户标记"),
    "receipt": ("warehouse receipt number", "receipt no", "warehouse entry", "入仓单号", "收货单号", "仓库单号"),
    "material": ("product material", "material composition", "材质", "材料"),
    "model_no": ("model number", "product model", "型号", "款号", "货号"),
    "ctn": ("cartons", "carton quantity", "number of cartons", "ctns", "箱数", "件数", "包装箱数"),
    "qty_per_ctn": ("pieces per carton", "quantity per carton", "pcs/ctn", "qty/ctn", "每箱数量", "装箱数"),
    "qty": ("total quantity", "pieces", "quantity", "total pcs", "数量", "总数量", "发货数量"),
    "uqc": ("unit of measure", "quantity unit", "unit", "单位", "计量单位"),
    "net_wt_kg": ("net weight kg", "net weight", "n.w.", "净重", "净重kg"),
    "gross_wt_kg": ("gross weight kg", "gross weight", "g.w.", "毛重", "毛重kg"),
    "cbm": ("total volume cbm", "cubic meters", "cbm", "volume", "总体积", "体积"),
    "unit_price_usd": ("unit price usd", "price usd", "usd/unit", "单价(美元)", "美元单价"),
    "amount_usd": ("line amount usd", "total price usd", "amount usd", "金额(美元)", "总金额"),
    "hsn_code": ("HS code", "HSN code", "customs tariff code", "海关编码", "税号"),
}

# Deterministic aliases seen in real supplier/warehouse sheets (English, Chinese, abbreviations).
# Matched on the whole normalized header or on its tokens, so "ITEM", "Item Name", "品名",
# "CTNS", "G.W.", "Vol(m3)" are recognised without depending on fuzzy/embedding scores.
RULE_ALIASES: Dict[str, Sequence[str]] = {
    "description": ("item", "items", "item name", "itemname", "name", "product", "product name", "goods", "goods name",
                    "description", "desc", "commodity", "particulars", "english name", "品名", "货物名称", "商品名称", "英文品名", "货名", "产品名称"),
    "chinese_name": ("chinese name", "chinese", "中文品名", "中文名称", "中文名"),
    "mark": ("mark", "marks", "marka", "shipping mark", "ship mark", "customer mark", "唛头", "麦头", "客户", "客户标记"),
    "receipt": ("receipt", "receipt no", "receipt number", "入仓单号", "收货单号", "入库单号"),
    "material": ("material", "材质", "材料"),
    "model_no": ("model", "model no", "model number", "style", "article", "型号", "款号", "货号"),
    "ctn": ("ctn", "ctns", "carton", "cartons", "no of ctn", "no of ctns", "no of cartons", "total ctn", "packages", "pkgs", "box", "boxes", "件数", "箱数", "总箱数", "包装箱数"),
    "qty_per_ctn": ("pcs ctn", "qty ctn", "pcs per ctn", "qty per ctn", "per ctn", "每箱", "每箱数量", "装箱数"),
    "qty": ("qty", "quantity", "pcs", "pieces", "total pcs", "total qty", "nos", "数量", "总数量", "个数"),
    "uqc": ("uqc", "unit", "units", "uom", "单位"),
    "net_wt_kg": ("nw", "n w", "net", "net wt", "net weight", "net weight kg", "nett weight", "净重", "净重kg"),
    "gross_wt_kg": ("gw", "g w", "gross", "gross wt", "gross weight", "gross weight kg", "weight", "wt", "毛重", "毛重kg", "重量"),
    "cbm": ("cbm", "m3", "vol", "volume", "volume cbm", "vol m3", "volume m3", "measurement", "体积", "总体积", "立方"),
    "unit_price_usd": ("unit price", "price", "rate", "per unit", "usd unit", "单价", "美元单价"),
    "amount_usd": ("amount", "total amount", "total price", "value", "usd", "amount usd", "金额", "总金额", "总价"),
    "hsn_code": ("hsn", "hsn code", "hs code", "hscode", "海关编码", "税号"),
}


def _rule_field(header: str) -> Optional[str]:
    """Return the canonical field for a cleaned header via exact alias match, else None."""
    h = _clean(header)
    if not h:
        return None
    for field, aliases in RULE_ALIASES.items():
        if h in {_clean(a) for a in aliases}:
            return field
    return None


DEFAULT_MODEL = os.getenv("CLEARANCE_EMBEDDING_MODEL", "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2")


def _clean(text: object) -> str:
    value = str(text or "").replace("\n", " ").replace("\r", " ").strip().lower()
    value = re.sub(r"[\s_./\\:：()（）\[\]{}-]+", " ", value)
    return re.sub(r"\s+", " ", value).strip()


@lru_cache(maxsize=1)
def _load_sentence_model():
    """Load lazily so deterministic fallback still works offline or without model cache."""
    if os.getenv("CLEARANCE_DISABLE_SENTENCE_MODEL", "").lower() in {"1", "true", "yes"}:
        return None
    try:
        from sentence_transformers import SentenceTransformer

        local_only = os.getenv("CLEARANCE_EMBEDDINGS_LOCAL_ONLY", "").lower() in {"1", "true", "yes"}
        return SentenceTransformer(DEFAULT_MODEL, device="cpu", local_files_only=local_only)
    except Exception as exc:  # model may not be cached and network may be unavailable
        print(f"[clearance] sentence-transformer unavailable; using multilingual text fallback: {exc}")
        return None


def _score_headers(headers: Sequence[str]) -> np.ndarray:
    labels = [alias for field in CANONICAL_FIELDS for alias in FIELD_LABELS.get(field, ())]
    model = _load_sentence_model()
    if model is not None:
        try:
            embeddings = model.encode(list(headers) + labels, normalize_embeddings=True, convert_to_numpy=True)
            return cosine_similarity(embeddings[:len(headers)], embeddings[len(headers):])
        except Exception as exc:
            print(f"[clearance] embedding inference failed; using text fallback: {exc}")

    # Character n-grams provide a lightweight multilingual/abbreviation fallback.
    corpus = [_clean(x) for x in list(headers) + labels]
    vectors = TfidfVectorizer(analyzer="char", ngram_range=(2, 5), min_df=1).fit_transform(corpus)
    return cosine_similarity(vectors[:len(headers)], vectors[len(headers):])


def map_headers(headers: Sequence[object]) -> Tuple[Dict[str, Optional[int]], float]:
    """Return one-to-one canonical-to-column mappings and a confidence estimate."""
    clean_headers = [_clean(h) for h in headers]
    if not any(clean_headers):
        return {field: None for field in CANONICAL_FIELDS}, 0.0
    scores = _score_headers(clean_headers)
    aliases = [alias for field in CANONICAL_FIELDS for alias in FIELD_LABELS.get(field, ())]
    offsets: Dict[str, Tuple[int, int]] = {}
    start = 0
    for field in CANONICAL_FIELDS:
        count = len(FIELD_LABELS.get(field, ()))
        offsets[field] = (start, start + count)
        start += count

    best: List[Tuple[float, str, int]] = []
    for col_index, header in enumerate(clean_headers):
        if not header:
            continue
        for field, (left, right) in offsets.items():
            if left == right:
                continue
            score = float(scores[col_index, left:right].max())
            exact = any(header == _clean(x) for x in FIELD_LABELS[field])
            contains = any(len(_clean(x)) > 3 and _clean(x) in header for x in FIELD_LABELS[field])
            if _rule_field(header) == field:
                score = max(score, 1.0)
            if exact:
                score = max(score, 0.99)
            elif contains:
                score = max(score, 0.86)
            if score >= 0.34:
                best.append((score, field, col_index))

    mapping: Dict[str, Optional[int]] = {field: None for field in CANONICAL_FIELDS}
    used_fields, used_columns = set(), set()
    selected_scores: List[float] = []
    for score, field, col_index in sorted(best, reverse=True):
        if field in used_fields or col_index in used_columns:
            continue
        mapping[field] = col_index
        used_fields.add(field)
        used_columns.add(col_index)
        selected_scores.append(score)

    required = ["description", "ctn", "qty"]
    required_scores = [
        max((s for s, f, _ in best if f == field), default=0.0)
        for field in required
    ]
    confidence = float(np.mean(selected_scores)) if selected_scores else 0.0
    if mapping["description"] is None:
        confidence *= 0.35
    confidence = min(1.0, (confidence * 0.75) + (np.mean(required_scores) * 0.25))
    return mapping, round(confidence, 4)


def validate_mapping(header_row: int, columns: Dict[str, Optional[int]], confidence: float) -> HeaderMapping:
    return HeaderMapping(header_row=header_row, columns=columns, confidence=max(0.0, min(1.0, confidence)))
