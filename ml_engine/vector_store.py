import os
import json
import math
import pickle
import hashlib
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone

import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.decomposition import TruncatedSVD

from .config import VECTOR_STORE_DIR
from .excel_image_extractor import compute_image_vector


DEFAULT_DB_PATH = os.path.join(VECTOR_STORE_DIR, "knowledge.db")
DEFAULT_INDEX_PATH = os.path.join(VECTOR_STORE_DIR, "semantic_index.pkl")


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def make_item_uid(source_file: str, sheet_name: str, row_idx: int) -> str:
    key = f"{os.path.basename(source_file)}|{sheet_name}|{row_idx}"
    return hashlib.sha256(key.encode("utf-8")).hexdigest()[:24]


def build_semantic_text(item: dict) -> str:
    parts = [
        f"MARKA:{item.get('marka') or ''}",
        f"SHEET:{item.get('sheet_name') or ''}",
        f"CN:{item.get('cn_name') or ''}",
        f"RAW:{item.get('raw_name') or ''}",
        f"CUSTOMS:{item.get('ai_customs_name') or ''}",
        f"DESC:{item.get('description') or ''}",
        f"MODEL:{item.get('model_no') or ''}",
        f"MAT:{item.get('material') or ''}",
        f"USE:{item.get('use_for') or ''}",
        f"HSN:{item.get('hsn_code') or ''}",
    ]
    return " | ".join(p for p in parts if not p.endswith(":"))


def build_numeric_vector(item: dict) -> list[float]:
    ctn = max(0.0, float(item.get("ctn") or 0.0))
    cbm = max(0.0, float(item.get("total_cbm") or 0.0))
    gw = max(0.0, float(item.get("gross_wt_kg") or 0.0))
    density = (gw / cbm) if cbm > 0.001 else 0.0
    l_cm = max(0.0, float(item.get("l_cm") or 0.0))
    b_cm = max(0.0, float(item.get("b_cm") or 0.0))
    h_cm = max(0.0, float(item.get("h_cm") or 0.0))
    u_cbm = max(0.0, float(item.get("calc_unit_cbm") or 0.0))
    raw = np.array([
        math.log1p(ctn),
        math.log1p(cbm),
        math.log1p(gw),
        math.log1p(density),
        min(l_cm, 500.0) / 500.0,
        min(b_cm, 500.0) / 500.0,
        min(h_cm, 500.0) / 500.0,
        min(u_cbm, 10.0) / 10.0,
    ], dtype=np.float32)
    norm = float(np.linalg.norm(raw))
    if norm > 1e-8:
        raw = raw / norm
    return [round(float(x), 5) for x in raw.tolist()]


class VectorKnowledgeStore:
    """
    Persistent local vector store for AI-understood Chinese packing lists and extracted product images.
    Stores structured metadata in SQLite and normalized dense semantic, numeric, and visual vectors.
    """

    def __init__(self, db_path: str = DEFAULT_DB_PATH, index_path: str = DEFAULT_INDEX_PATH):
        self.db_path = db_path
        self.index_path = index_path
        os.makedirs(os.path.dirname(self.db_path), exist_ok=True)
        self._init_db()
        self._vectorizer = None
        self._svd = None
        self._uids = []
        self._matrix = None
        self._load_index()

    @contextmanager
    def _connect(self):
        conn = sqlite3.connect(self.db_path)
        try:
            yield conn
        finally:
            conn.close()

    def _init_db(self):
        with self._connect() as conn:
            conn.execute("""
                CREATE TABLE IF NOT EXISTS workbooks (
                    plan_id TEXT PRIMARY KEY,
                    source_file TEXT,
                    processed_at TEXT,
                    lp_total_ctn REAL,
                    lp_total_cbm REAL,
                    lp_total_wt REAL,
                    pl_matched_ctn REAL,
                    pl_matched_cbm REAL,
                    pl_matched_wt REAL,
                    images_saved INTEGER,
                    summary_json TEXT
                )
            """)
            conn.execute("""
                CREATE TABLE IF NOT EXISTS images (
                    image_sha256 TEXT PRIMARY KEY,
                    saved_path TEXT,
                    embed_path TEXT,
                    source_type TEXT,
                    width INTEGER,
                    height INTEGER,
                    image_vector_json TEXT,
                    first_seen_plan TEXT,
                    first_seen_sheet TEXT
                )
            """)
            conn.execute("""
                CREATE TABLE IF NOT EXISTS items (
                    uid TEXT PRIMARY KEY,
                    plan_id TEXT,
                    source_file TEXT,
                    sheet_name TEXT,
                    row_idx INTEGER,
                    marka TEXT,
                    receipt_no TEXT,
                    raw_name TEXT,
                    cn_name TEXT,
                    description TEXT,
                    ai_customs_name TEXT,
                    hsn_code TEXT,
                    uqc TEXT,
                    model_no TEXT,
                    material TEXT,
                    use_for TEXT,
                    ctn REAL,
                    pcs_per_ctn REAL,
                    total_pcs REAL,
                    l_cm REAL,
                    b_cm REAL,
                    h_cm REAL,
                    calc_unit_cbm REAL,
                    total_cbm REAL,
                    net_wt_kg REAL,
                    gross_wt_kg REAL,
                    load_match_status TEXT,
                    loaded_ctn_alloc REAL,
                    loaded_cbm_alloc REAL,
                    loaded_wt_alloc REAL,
                    ai_confidence REAL,
                    saved_image_path TEXT,
                    image_sha256 TEXT,
                    semantic_text TEXT,
                    text_vector_json TEXT,
                    numeric_vector_json TEXT,
                    image_vector_json TEXT,
                    metadata_json TEXT,
                    updated_at TEXT
                )
            """)
            conn.commit()

    def _load_index(self):
        if os.path.exists(self.index_path):
            try:
                with open(self.index_path, "rb") as f:
                    payload = pickle.load(f)
                self._vectorizer = payload.get("vectorizer")
                self._svd = payload.get("svd")
                self._uids = payload.get("uids", [])
                self._matrix = payload.get("matrix")
            except Exception:
                pass

    def _save_index(self):
        with open(self.index_path, "wb") as f:
            pickle.dump({
                "vectorizer": self._vectorizer,
                "svd": self._svd,
                "uids": self._uids,
                "matrix": self._matrix,
            }, f)

    def upsert_workbook_summary(self, summary: dict):
        with self._connect() as conn:
            conn.execute("""
                INSERT INTO workbooks (
                    plan_id, source_file, processed_at,
                    lp_total_ctn, lp_total_cbm, lp_total_wt,
                    pl_matched_ctn, pl_matched_cbm, pl_matched_wt,
                    images_saved, summary_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(plan_id) DO UPDATE SET
                    source_file=excluded.source_file,
                    processed_at=excluded.processed_at,
                    lp_total_ctn=excluded.lp_total_ctn,
                    lp_total_cbm=excluded.lp_total_cbm,
                    lp_total_wt=excluded.lp_total_wt,
                    pl_matched_ctn=excluded.pl_matched_ctn,
                    pl_matched_cbm=excluded.pl_matched_cbm,
                    pl_matched_wt=excluded.pl_matched_wt,
                    images_saved=excluded.images_saved,
                    summary_json=excluded.summary_json
            """, (
                summary.get("plan_id", ""),
                summary.get("source_file", ""),
                _utc_now(),
                float(summary.get("lp_total_ctn") or 0.0),
                float(summary.get("lp_total_cbm") or 0.0),
                float(summary.get("lp_total_wt") or 0.0),
                float(summary.get("pl_matched_ctn") or 0.0),
                float(summary.get("pl_matched_cbm") or 0.0),
                float(summary.get("pl_matched_wt") or 0.0),
                int(summary.get("images_saved") or 0),
                json.dumps(summary, ensure_ascii=False),
            ))
            conn.commit()

    def upsert_understood_items(self, items: list[dict], images: list[dict] | None = None, plan_id: str = ""):
        """
        Persist AI-understood items and image vectors into SQLite, then rebuild/refresh
        the normalized dense TF-IDF + SVD vector embeddings for every stored record.
        """
        now = _utc_now()
        with self._connect() as conn:
            if images:
                for img in images:
                    sha = img.get("sha256")
                    if not sha:
                        continue
                    conn.execute("""
                        INSERT INTO images (
                            image_sha256, saved_path, embed_path, source_type,
                            width, height, image_vector_json, first_seen_plan, first_seen_sheet
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                        ON CONFLICT(image_sha256) DO UPDATE SET
                            saved_path=excluded.saved_path,
                            embed_path=COALESCE(excluded.embed_path, images.embed_path),
                            image_vector_json=CASE WHEN length(excluded.image_vector_json) > 4 THEN excluded.image_vector_json ELSE images.image_vector_json END
                    """, (
                        sha,
                        img.get("saved_path", ""),
                        img.get("embed_path"),
                        img.get("source_type", ""),
                        img.get("width"),
                        img.get("height"),
                        json.dumps(img.get("image_vector") or []),
                        plan_id,
                        img.get("sheet_name", ""),
                    ))

            for it in items:
                uid = it.get("uid") or make_item_uid(
                    it.get("source_file", ""),
                    it.get("sheet_name", ""),
                    int(it.get("row_idx") or 0),
                )
                it["uid"] = uid
                sem_text = build_semantic_text(it)
                num_vec = build_numeric_vector(it)
                img_vec = it.get("image_vector") or []
                it["semantic_text"] = sem_text
                it["numeric_vector"] = num_vec

                conn.execute("""
                    INSERT INTO items (
                        uid, plan_id, source_file, sheet_name, row_idx,
                        marka, receipt_no, raw_name, cn_name, description,
                        ai_customs_name, hsn_code, uqc, model_no, material, use_for,
                        ctn, pcs_per_ctn, total_pcs, l_cm, b_cm, h_cm,
                        calc_unit_cbm, total_cbm, net_wt_kg, gross_wt_kg,
                        load_match_status, loaded_ctn_alloc, loaded_cbm_alloc, loaded_wt_alloc,
                        ai_confidence, saved_image_path, image_sha256,
                        semantic_text, text_vector_json, numeric_vector_json, image_vector_json,
                        metadata_json, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(uid) DO UPDATE SET
                        marka=excluded.marka,
                        receipt_no=excluded.receipt_no,
                        raw_name=excluded.raw_name,
                        cn_name=excluded.cn_name,
                        description=excluded.description,
                        ai_customs_name=excluded.ai_customs_name,
                        hsn_code=excluded.hsn_code,
                        uqc=excluded.uqc,
                        model_no=excluded.model_no,
                        material=excluded.material,
                        use_for=excluded.use_for,
                        ctn=excluded.ctn,
                        pcs_per_ctn=excluded.pcs_per_ctn,
                        total_pcs=excluded.total_pcs,
                        l_cm=excluded.l_cm,
                        b_cm=excluded.b_cm,
                        h_cm=excluded.h_cm,
                        calc_unit_cbm=excluded.calc_unit_cbm,
                        total_cbm=excluded.total_cbm,
                        net_wt_kg=excluded.net_wt_kg,
                        gross_wt_kg=excluded.gross_wt_kg,
                        load_match_status=excluded.load_match_status,
                        loaded_ctn_alloc=excluded.loaded_ctn_alloc,
                        loaded_cbm_alloc=excluded.loaded_cbm_alloc,
                        loaded_wt_alloc=excluded.loaded_wt_alloc,
                        ai_confidence=excluded.ai_confidence,
                        saved_image_path=excluded.saved_image_path,
                        image_sha256=excluded.image_sha256,
                        semantic_text=excluded.semantic_text,
                        numeric_vector_json=excluded.numeric_vector_json,
                        image_vector_json=excluded.image_vector_json,
                        metadata_json=excluded.metadata_json,
                        updated_at=excluded.updated_at
                """, (
                    uid,
                    it.get("plan_id", plan_id),
                    it.get("source_file", ""),
                    it.get("sheet_name", ""),
                    int(it.get("row_idx") or 0),
                    it.get("marka", ""),
                    it.get("receipt_no", ""),
                    it.get("raw_name", ""),
                    it.get("cn_name", ""),
                    it.get("description", ""),
                    it.get("ai_customs_name", ""),
                    it.get("hsn_code", ""),
                    it.get("uqc", ""),
                    it.get("model_no", ""),
                    it.get("material", ""),
                    it.get("use_for", ""),
                    float(it.get("ctn") or 0.0),
                    float(it.get("pcs_per_ctn") or 0.0),
                    float(it.get("total_pcs") or 0.0),
                    it.get("l_cm"),
                    it.get("b_cm"),
                    it.get("h_cm"),
                    float(it.get("calc_unit_cbm") or 0.0),
                    float(it.get("total_cbm") or 0.0),
                    float(it.get("net_wt_kg") or 0.0),
                    float(it.get("gross_wt_kg") or 0.0),
                    it.get("load_match_status", ""),
                    float(it.get("loaded_ctn_alloc") or 0.0),
                    float(it.get("loaded_cbm_alloc") or 0.0),
                    float(it.get("loaded_wt_alloc") or 0.0),
                    float(it.get("ai_confidence") or 0.0),
                    it.get("saved_image_path", ""),
                    it.get("image_sha256", ""),
                    sem_text,
                    "[]",
                    json.dumps(num_vec),
                    json.dumps(img_vec),
                    json.dumps({
                        "remarks": it.get("remarks", []),
                        "cbm_source": it.get("cbm_source", ""),
                        "image_embed_path": it.get("image_embed_path", ""),
                    }, ensure_ascii=False),
                    now,
                ))
            conn.commit()

        vec_map = self.rebuild_semantic_vectors()
        for it in items:
            uid = it["uid"]
            if uid in vec_map:
                it["text_vector"] = vec_map[uid]
        return len(items)

    def rebuild_semantic_vectors(self) -> dict[str, list[float]]:
        """Recompute L2-normalized dense semantic vectors across all stored items."""
        with self._connect() as conn:
            rows = conn.execute("SELECT uid, semantic_text FROM items ORDER BY rowid").fetchall()
            if not rows:
                return {}

            uids = [r[0] for r in rows]
            texts = [r[1] or "" for r in rows]

            vec = TfidfVectorizer(analyzer="char_wb", ngram_range=(2, 4), max_features=4096)
            tfidf = vec.fit_transform(texts)
            n_docs, n_feats = tfidf.shape

            if n_docs >= 4 and n_feats >= 4:
                n_comp = min(128, n_docs - 1, n_feats - 1)
                svd = TruncatedSVD(n_components=n_comp, random_state=42)
                dense = svd.fit_transform(tfidf).astype(np.float32)
            else:
                svd = None
                dense = tfidf.toarray().astype(np.float32)

            norms = np.linalg.norm(dense, axis=1, keepdims=True)
            norms[norms < 1e-8] = 1.0
            dense = dense / norms

            self._vectorizer = vec
            self._svd = svd
            self._uids = uids
            self._matrix = dense
            self._save_index()

            uid_to_vec = {}
            updates = []
            for i, uid in enumerate(uids):
                v_list = [round(float(x), 5) for x in dense[i].tolist()]
                uid_to_vec[uid] = v_list
                updates.append((json.dumps(v_list), uid))
            conn.executemany("UPDATE items SET text_vector_json = ? WHERE uid = ?", updates)
            conn.commit()
            return uid_to_vec

    def encode_query_text(self, query_text: str) -> np.ndarray | None:
        if self._vectorizer is None or not query_text:
            return None
        tfidf = self._vectorizer.transform([query_text])
        dense = self._svd.transform(tfidf).astype(np.float32) if self._svd is not None else tfidf.toarray().astype(np.float32)
        norm = float(np.linalg.norm(dense))
        if norm > 1e-8:
            dense = dense / norm
        return dense[0]

    def search_text(self, query_text: str, top_k: int = 10, marka: str | None = None) -> list[dict]:
        """Semantic vector search over all AI-understood packing list items."""
        qvec = self.encode_query_text(query_text)
        if qvec is None or self._matrix is None or len(self._uids) == 0:
            return []

        scores = self._matrix @ qvec
        ranked_idx = np.argsort(-scores)

        with self._connect() as conn:
            conn.row_factory = sqlite3.Row
            out = []
            for idx in ranked_idx:
                uid = self._uids[int(idx)]
                score = float(scores[int(idx)])
                row = conn.execute(
                    "SELECT uid, plan_id, sheet_name, row_idx, marka, cn_name, raw_name, ai_customs_name, "
                    "hsn_code, uqc, model_no, material, ctn, total_cbm, gross_wt_kg, saved_image_path, ai_confidence "
                    "FROM items WHERE uid = ?",
                    (uid,),
                ).fetchone()
                if not row:
                    continue
                if marka and (row["marka"] or "").upper() != marka.strip().upper():
                    continue
                rec = dict(row)
                rec["similarity"] = round(score, 4)
                out.append(rec)
                if len(out) >= top_k:
                    break
            return out

    def search_by_image(self, image_path_or_bytes, top_k: int = 5) -> list[dict]:
        """Visual similarity search against stored extracted product image vectors."""
        if isinstance(image_path_or_bytes, (bytes, bytearray)):
            qvec = compute_image_vector(bytes(image_path_or_bytes))
        else:
            with open(image_path_or_bytes, "rb") as f:
                qvec = compute_image_vector(f.read())
        if not qvec:
            return []
        q = np.asarray(qvec, dtype=np.float32)

        with self._connect() as conn:
            conn.row_factory = sqlite3.Row
            rows = conn.execute(
                "SELECT uid, plan_id, sheet_name, marka, cn_name, ai_customs_name, hsn_code, "
                "saved_image_path, image_vector_json FROM items WHERE length(image_vector_json) > 4"
            ).fetchall()

        scored = []
        for r in rows:
            try:
                v = np.asarray(json.loads(r["image_vector_json"]), dtype=np.float32)
                if v.shape != q.shape:
                    continue
                sim = float(np.dot(q, v))
                rec = dict(r)
                del rec["image_vector_json"]
                rec["image_similarity"] = round(sim, 4)
                scored.append(rec)
            except Exception:
                continue
        scored.sort(key=lambda x: -x["image_similarity"])
        return scored[:top_k]

    def stats(self) -> dict:
        with self._connect() as conn:
            n_wb = conn.execute("SELECT COUNT(*) FROM workbooks").fetchone()[0]
            n_items = conn.execute("SELECT COUNT(*) FROM items").fetchone()[0]
            n_imgs = conn.execute("SELECT COUNT(*) FROM images").fetchone()[0]
            n_with_img = conn.execute("SELECT COUNT(*) FROM items WHERE length(saved_image_path) > 0").fetchone()[0]
            vec_dim = int(self._matrix.shape[1]) if self._matrix is not None and self._matrix.ndim == 2 else 0
        return {
            "workbooks": n_wb,
            "items": n_items,
            "unique_images": n_imgs,
            "items_with_image": n_with_img,
            "semantic_vector_dim": vec_dim,
            "db_path": self.db_path,
        }
