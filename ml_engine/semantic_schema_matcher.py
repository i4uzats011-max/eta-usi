from __future__ import annotations

import os
import re
import glob
import json
from collections import Counter, defaultdict
from typing import Optional

import numpy as np
import openpyxl
import pandas as pd
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity

from .config import ARTIFACTS_DIR, RAMA_ROOT
from .parsers import norm_text, norm_cn, parse_num
from .schemas import SheetSchemaMapping

SCHEMA_MODEL_PATH = os.path.join(ARTIFACTS_DIR, "schema_matcher_model.json")

# Rich bilingual prototype descriptions per canonical column role for SentenceTransformer semantic matching
ROLE_PROTOTYPES: dict[str, list[str]] = {
    "sr_no": ["S.NO.", "SR.NO", "NO.", "序号", "项次NO", "编号", "SERIAL NUMBER", "P/N"],
    "image": ["PICTURE", "PHOTO", "IMAGE", "PRODUCT IMAGE", "图片", "产品图片", "实拍图", "简图", "pictrue产品图"],
    "marka": ["MARK", "MARKA", "SHIPPING MARK", "唛头", "正唛", "CUSTOMER MARK"],
    "mark_ctn": ["MARK+CTN NO.", "CARTON NO.", "CTN NO.", "CTN.NO.", "箱号", "外箱唛头", "CARTOON NO."],
    "so_number": ["S/O NUMBER", "SO NO", "入仓号", "收货单", "进仓号", "RECEIPT NO"],
    "item_name_en": ["ENGLISH NAME", "ITEM NAME ENGLISH", "英文品名", "PRODUCT NAME", "COMMODITY ENGLISH"],
    "item_name_cn": ["CHINESE NAME", "ITEM NAME CHINESE", "中文品名", "品名中文"],
    "item_name_any": ["ITEM NAME", "NAME", "COMMODITY", "品名", "产品名称", "货物名称", "类别 ITEM"],
    "description": ["DESCRIPTION", "GOODS DESCRIPTION", "产品描述", "货品名称", "品名规格", "Description描述"],
    "model_no": ["MODEL NO.", "MODEL", "ITEM NO.", "ITEM NO", "型号", "款号", "货号", "款号名称", "产品型号"],
    "material": ["MATERIAL", "MATERIAL DEMANDS", "材料", "材质", "材质要求"],
    "color": ["COLOR", "COLOUR", "颜色"],
    "use_for": ["USE FOR", "USAGE", "APPLICATION", "用途", "生产要求 REQUEST"],
    "unit": ["UNIT", "UQC", "UNIT (PCS/PAIR/SET)", "单位", "个/对/套", "unit（pcs)"],
    "ctn": [
        "CTN", "CTNS", "CNTS", "CARTON", "CARTONS", "TOTAL CTN", "TOTAL CARTON",
        "PACKING QUANTITY", "NO OF CTNS", "件数", "箱数", "总箱数", "件数 CTN",
    ],
    "pcs_per_ctn": [
        "QTY/CTN", "PCS/CTN", "QTY/PKG", "QTY/BOX", "QUANTITY/CARTON",
        "每箱数量", "每箱装箱数", "装箱数", "每件数量", "双/件",
    ],
    "total_pcs": [
        "TOTAL QTY", "T. QTY", "T/PCS", "SUM QUANTITY", "TOTAL QUANTITY",
        "总数量", "总双数", "PCS", "QUANTITY (PCS)", "数量 PC MOQ",
    ],
    "qty_any": ["QTY", "QUANTITY", "Q'TY", "数量"],
    "l_cm": ["L", "L (CM)", "LENGTH", "长", "长 L (CM)", "长(cm)"],
    "b_cm": ["W", "B", "W (CM)", "WIDTH", "宽", "宽 W (CM)", "宽(cm)"],
    "h_cm": ["H", "H (CM)", "HEIGHT", "高", "高 H (CM)", "高(cm)"],
    "dims_str": [
        "SIZE", "CARTON SIZE", "PACKING SIZE", "MEASUREMENT", "DIMENSIONS",
        "SIZE/ CARTON", "箱规", "箱子规格", "外箱规格", "尺寸", "箱规 carton size",
    ],
    "unit_cbm": ["CBM/CTN", "UNIT CBM", "CBM PER CTN", "体积/件", "立方/件"],
    "total_cbm": ["TOTAL CBM", "T.CBM", "TOTAL MEA", "总立方", "总体积", "TOTAL VOLUME"],
    "cbm_any": ["CBM", "CBM(m)", "VOLUME", "CIBIA（M2）", "体积", "体积（M2）"],
    "unit_gw": ["G.W/CTN", "G.W/ CARTON", "GW/CTN", "K.G/CTN", "KG/CTN", "GROSS WT/CTN", "单箱重量", "重量/件", "毛重/每件"],
    "total_gw": ["TOTAL GW", "TOTAL G.W", "T.W", "GROSS WEIGHT", "GROSS WT", "总毛重", "总重量"],
    "gw_any": ["G.W", "GW", "G.W. (KGS)", "WEIGHT", "WT.(kg)", "KGS", "重量"],
    "unit_net_wt": ["N.W/ CARTON", "NW/CTN", "NET WT/CTN", "净重/每件", "单件净重", "米重"],
    "net_wt": ["NET WEIGHT", "NET WT", "TOTAL N.W", "总净重", "N.W"],
    "rate": ["PRICE", "UNIT PRICE", "U/PRICE", "RATE", "单价"],
    "amount": ["AMOUNT", "TOTAL AMOUNT", "金额"],
    "hsn_code": ["HS CODE", "HSN", "HSN CODE", "CTH", "海关编码"],
    "magnetic": ["MAGNETIC", "带磁"],
    "bluetooth": ["BLUETOOTH", "蓝牙"],
    "battery": ["BATTERY", "带电"],
    "logo": ["LOGO", "BRAND", "商标"],
    "supplier": ["SUPPLIER", "发货人"],
    "tel": ["TEL", "TEL.", "TELEPHONE", "联系电话", "电话"],
}

DIMS_3_RE = re.compile(r"\d+(?:\.\d+)?\s*[*×xX]\s*\d+(?:\.\d+)?\s*[*×xX]\s*\d+(?:\.\d+)?", re.IGNORECASE)
HAS_CN_RE = re.compile(r"[\u4e00-\u9fff]")
HAS_EN_RE = re.compile(r"[A-Za-z]{2,}")


def _clean_hdr(text: str) -> str:
    if not text:
        return ""
    s = str(text).replace("\n", " ").replace("\r", " ").replace("\u3000", " ")
    return re.sub(r"\s+", " ", s).strip()


def _is_numeric_like(val) -> bool:
    if isinstance(val, (int, float)):
        return True
    s = str(val or "").strip()
    if not s:
        return False
    # e.g. '18KG', '12/CTN', '10000PCS/CTN'
    return bool(re.fullmatch(r"[\d.,]+(?:\s*(?:kg|kgs|cm|mm|m|pcs|ctn|/ctn|cny|usd|\$|¥|￥))?", s, re.I))


class SemanticSchemaMatcher:
    """
    Semantic + Data-Verified Column Schema Matcher powered by `sentence-transformers` & `pandas`.
    Learns across heterogeneous Chinese & English packing list sheet formats and matches unseen
    column headers to canonical schema roles using embedding cosine similarity + column data profiling.
    """

    def __init__(self, model_name: str = "paraphrase-multilingual-MiniLM-L12-v2", enable_sbert: bool = True):
        self.model_name = model_name
        self.enable_sbert = enable_sbert
        self._sbert = None
        self._sbert_checked = False

        # Trained state
        self.learned_headers: dict[str, dict] = {}  # cleaned_header_upper -> {role, conf, samples}
        self._header_cache: dict[str, tuple[Optional[str], float, str]] = {}
        self._proto_texts: list[str] = []
        self._proto_roles: list[str] = []
        self._proto_sbert_embs: Optional[np.ndarray] = None
        self._tfidf: Optional[TfidfVectorizer] = None
        self._proto_tfidf = None

        self._build_prototype_index()

    def _get_sbert(self):
        if not self.enable_sbert:
            return None
        if self._sbert_checked:
            return self._sbert
        self._sbert_checked = True
        try:
            from sentence_transformers import SentenceTransformer
            # Prefer locally cached model first, otherwise load from HF if online
            try:
                self._sbert = SentenceTransformer(self.model_name, local_files_only=True)
            except Exception:
                self._sbert = SentenceTransformer(self.model_name)
        except Exception:
            self._sbert = None
        return self._sbert

    def _build_prototype_index(self):
        texts = []
        roles = []
        for role, phrases in ROLE_PROTOTYPES.items():
            for p in phrases:
                texts.append(_clean_hdr(p))
                roles.append(role)
        # Include any learned high-confidence headers as extra prototypes
        for hdr_key, info in self.learned_headers.items():
            if info.get("conf", 0.0) >= 0.85 and info.get("role") in ROLE_PROTOTYPES:
                texts.append(_clean_hdr(hdr_key))
                roles.append(info["role"])

        self._proto_texts = texts
        self._proto_roles = roles
        self._tfidf = TfidfVectorizer(analyzer="char_wb", ngram_range=(2, 4), lowercase=True)
        self._proto_tfidf = self._tfidf.fit_transform(texts)
        self._proto_sbert_embs = None  # Lazy encode when SBERT is loaded

    def _ensure_sbert_proto_embs(self):
        if self._proto_sbert_embs is not None:
            return self._proto_sbert_embs
        sbert = self._get_sbert()
        if sbert is None or not self._proto_texts:
            return None
        self._proto_sbert_embs = sbert.encode(self._proto_texts, normalize_embeddings=True, show_progress_bar=False)
        return self._proto_sbert_embs

    @staticmethod
    def rule_classify_header(h: str, parent_h: str = "") -> Optional[str]:
        """Deterministic high-precision rules for standard bilingual header tokens."""
        s = _clean_hdr(h)
        sl = s.lower()
        if not s:
            return None

        # Exact L / W / H child columns
        if sl in ("l", "l (cm)", "l(cm)", "length", "长", "长（length）", "长 l (cm)", "长(cm)") or "长（length" in sl or re.fullmatch(r"长\s*l?\s*\(?cm\)?", sl):
            return "l_cm"
        if sl in ("w", "b", "w (cm)", "w(cm)", "width", "宽", "宽（width）", "宽 w (cm)", "宽(cm)") or "宽（width" in sl or re.fullmatch(r"宽\s*w?\s*\(?cm\)?", sl):
            return "b_cm"
        if sl in ("h", "h (cm)", "h(cm)", "height", "高", "高（height）", "高 h (cm)", "高(cm)") or "高（height" in sl or re.fullmatch(r"高\s*h?\s*\(?cm\)?", sl):
            return "h_cm"

        # Picture / Image (including common typo 'pictrue')
        if any(k in sl for k in ("picture", "pictrue", "photo", "image", "图片", "照片", "产品图片", "简图", "实拍图")):
            return "image"

        # Serial No
        if any(k in sl for k in ("s,no", "s.no", "sr.no", "序号", "项次", "p/n", "编号")) or sl in ("no.", "no"):
            return "sr_no"

        # Dimensions string
        if any(k in sl for k in ("箱规", "箱子尺寸", "外箱规格", "packing size", "carton size", "size/ carton", "size（cm", "size(cm", "尺寸", "dimensions")) and "内盒" not in sl:
            return "dims_str"
        if sl in ("size",):
            return "dims_str"

        # CBM
        if any(k in sl for k in ("t.cbm", "total cbm", "总立方", "总体积", "total mea")):
            return "total_cbm"
        if any(k in sl for k in ("cbm/ctn", "立方/件", "体积/件")):
            return "unit_cbm"
        if any(k in sl for k in ("cbm", "cube meter", "cibia", "体积", "体 积")):
            return "cbm_any"

        # Weight (specific unit/total/net before generic)
        if any(k in sl for k in ("米重", "pcs weight", "单支净重", "n.w/ carton", "n.w/ctn", "nw/ctn", "净重/每件", "单件净重")):
            return "unit_net_wt"
        if any(k in sl for k in ("总净重", "net wt", "net weight", "total n.w", "total nw", "t.n.w", "t.nw")) or sl in ("nw", "n.w"):
            return "net_wt"
        if any(k in sl for k in ("t.w", "总重量", "total g.w", "total gw", "t.g.w", "t.gw", "总毛重", "gross wt", "gross weight")) or sl in ("gw", "g.w"):
            return "total_gw"
        if any(k in sl for k in ("g.w/ctn", "g.w/ carton", "gw/ctn", "毛重/件", "毛重/每件", "每箱重量", "单箱重量", "单件毛重", "kgs/ctn", "k.g/ctn", "kg/ctn", "重量/件", "bag weight")):
            return "unit_gw"
        if any(k in sl for k in ("kgs", "重量", "weight", "g.w.")) or re.search(r"(?<![a-z])(?:kg|wt)(?![a-z])", sl):
            return "gw_any"

        # Names & Descriptions (MUST check before qty/ctn)
        if "英文品名" in s:
            return "item_name_en"
        if "中文品名" in s:
            return "item_name_cn"
        if any(k in sl for k in ("品名", "产品名称", "item name", "commodity", "货物名称")) or sl in ("name", "类别 item"):
            return "item_name_any"
        if any(k in sl for k in ("description", "产品描述", "货品名称", "品名规格", "customer no")):
            return "description"
        if any(k in sl for k in ("model", "modle", "型号", "款号", "货号", "item no")):
            return "model_no"

        # Qty per CTN & Total Qty (MUST check before 'ctn' so 'quantity/carton' doesn't become 'ctn'!)
        if any(k in sl for k in (
            "装箱数", "qty/ctn", "qty/pkg", "qty/box", "pcs/ctn",
            "quantity/carton", "qty/carton", "每箱数量", "每箱装箱数", "每件数量", "quantity per unit", "双/件", "箱/支",
        )):
            return "pcs_per_ctn"
        if any(k in sl for k in ("总数量", "总双数", "t. qty", "t/pcs", "sum quantity", "total qty", "total quantity", "total quality", "the number", "quantity (pcs)", "pc moq")):
            return "total_pcs"
        if sl == "pcs":
            return "total_pcs"

        # Mark + CTN No (MUST check 'ctn.no' / 'ctn no' / 'cartoon no' BEFORE 'ctn'!)
        if any(k in sl for k in ("ctn no", "ctn.no", "cartoon no", "箱号", "mark+ctn")) or sl == "cnt":
            return "mark_ctn"

        # Cartons (CTN) — includes 'packing quantity', 'cnts', 'carton', 'box qty'
        if any(k in sl for k in (
            "件数", "箱数", "总箱数", "number of boxes", "total box", "box qty",
            "packing quantity", "total carton", "total ctn", "ctn", "ctns", "cnts", "carton",
        )) or sl in ("number", "bag", "bags", "boxes", "box"):
            return "ctn"

        if any(k in sl for k in ("数量", "quantity", "q'ty", "qty", "数 量")):
            return "qty_any"
        if any(k in sl for k in ("material", "材料", "材质")):
            return "material"
        if any(k in sl for k in ("color", "colour", "颜色")):
            return "color"
        if any(k in sl for k in ("use for", "用途")):
            return "use_for"
        if any(k in sl for k in ("unit", "单位")):
            return "unit"
        if any(k in sl for k in ("price", "u/pric", "单价")):
            return "rate"
        if any(k in sl for k in ("amount", "amoun", "金额")):
            return "amount"
        if any(k in sl for k in ("hs code", "hsn")):
            return "hsn_code"
        if any(k in sl for k in ("s/o", "入仓号", "收货单")):
            return "so_number"
        if any(k in sl for k in ("唛头", "mark", "正唛")):
            return "marka"
        if any(k in sl for k in ("magnetic", "带磁")):
            return "magnetic"
        if any(k in sl for k in ("bluetooth", "蓝牙")):
            return "bluetooth"
        if any(k in sl for k in ("battery", "带电")):
            return "battery"
        if any(k in sl for k in ("logo", "商标")):
            return "logo"
        if any(k in sl for k in ("supplier", "发货人")):
            return "supplier"
        if any(k in sl for k in ("tel", "电话")):
            return "tel"

        if parent_h and parent_h != s:
            if "箱规" in parent_h or "size" in parent_h.lower():
                return "dims_str"
        return None

    def semantic_classify_header(self, header_text: str, parent_header: str = "", min_sim: float = 0.68) -> tuple[Optional[str], float, str]:
        """
        Classify a single header string into a canonical role using:
          1. Exact/rule match (confidence 0.99)
          2. Learned training headers from historical workbooks
          3. SentenceTransformer multilingual embeddings (cosine similarity against ROLE_PROTOTYPES)
          4. TF-IDF char n-gram cosine similarity fallback
        Returns (role, confidence, method).
        """
        cleaned = _clean_hdr(header_text)
        if not cleaned:
            return None, 0.0, "empty"

        cache_key = f"{cleaned}|||{_clean_hdr(parent_header)}|||{min_sim}"
        if cache_key in self._header_cache:
            return self._header_cache[cache_key]

        def _ret(role, conf, method):
            res = (role, conf, method)
            self._header_cache[cache_key] = res
            return res

        # Never treat numbers, dimensions, DISPIMG formulas, or long sentences as headers
        if (
            len(cleaned) > 45
            or "DISPIMG(" in cleaned.upper()
            or DIMS_3_RE.search(cleaned)
            or re.fullmatch(r"[\d.\-+/\\:：￥$¥,\s]+", cleaned)
            or re.fullmatch(r"[A-Z]{1,4}-\d{1,6}", cleaned.upper())
        ):
            return _ret(None, 0.0, "non_header")

        rule_role = self.rule_classify_header(cleaned, parent_header)
        if rule_role:
            return _ret(rule_role, 0.99, "rule")

        key_up = cleaned.upper()
        if key_up in self.learned_headers:
            info = self.learned_headers[key_up]
            if info.get("conf", 0.0) >= 0.70:
                return _ret(info["role"], float(info["conf"]), "learned")

        # SentenceTransformer semantic similarity
        proto_embs = self._ensure_sbert_proto_embs()
        if proto_embs is not None and self._sbert is not None:
            q_emb = self._sbert.encode([cleaned], normalize_embeddings=True, show_progress_bar=False)
            sims = (q_emb @ proto_embs.T).flatten()
            best_idx = int(np.argmax(sims))
            best_sim = float(sims[best_idx])
            if best_sim >= min_sim:
                return _ret(self._proto_roles[best_idx], round(best_sim, 4), "sbert")

        # TF-IDF char n-gram fallback
        if self._tfidf is not None and self._proto_tfidf is not None:
            q_vec = self._tfidf.transform([cleaned])
            sims = cosine_similarity(q_vec, self._proto_tfidf).flatten()
            best_idx = int(np.argmax(sims))
            best_sim = float(sims[best_idx])
            if best_sim >= 0.65:
                return _ret(self._proto_roles[best_idx], round(best_sim * 0.95, 4), "tfidf")

        return _ret(None, 0.0, "unmatched")

    @staticmethod
    def profile_dataframe_columns(df: pd.DataFrame) -> dict[int, dict]:
        """Use pandas to profile each column's actual runtime values for data-verified auditing."""
        profiles = {}
        for col_idx in df.columns:
            series = df[col_idx].dropna()
            vals = [v for v in series.tolist() if str(v).strip() != ""]
            n = len(vals)
            if n == 0:
                profiles[col_idx] = {"non_empty": 0, "num_ratio": 0.0, "dims_ratio": 0.0, "cn_ratio": 0.0, "en_ratio": 0.0, "sum_num": 0.0, "avg_num": 0.0}
                continue
            num_vals = []
            dims_cnt = 0
            cn_cnt = 0
            en_cnt = 0
            dispimg_cnt = 0
            for v in vals:
                sv = str(v).strip()
                if "DISPIMG" in sv.upper():
                    dispimg_cnt += 1
                    continue
                if DIMS_3_RE.search(sv):
                    dims_cnt += 1
                if HAS_CN_RE.search(sv):
                    cn_cnt += 1
                if HAS_EN_RE.search(sv):
                    en_cnt += 1
                if _is_numeric_like(v):
                    pn = parse_num(v)
                    if pn is not None:
                        num_vals.append(pn)
            profiles[col_idx] = {
                "non_empty": n,
                "num_ratio": len(num_vals) / n,
                "dims_ratio": dims_cnt / n,
                "cn_ratio": cn_cnt / n,
                "en_ratio": en_cnt / n,
                "dispimg_ratio": dispimg_cnt / n,
                "sum_num": float(sum(num_vals)) if num_vals else 0.0,
                "avg_num": float(np.mean(num_vals)) if num_vals else 0.0,
            }
        return profiles

    def audit_roles_with_dataframe(
        self,
        col_roles: dict[str, int],
        col_confs: dict[str, float],
        df: pd.DataFrame,
        lp_ctn: float = 0.0,
        tab_ctn: Optional[float] = None,
    ) -> tuple[dict[str, int], dict[str, float]]:
        """
        Verify and refine column assignments against actual pandas column profiles & Loading Plan CTN.
        Prevents text codes like 'RSP2042E-65' from being mapped to numeric 'ctn',
        and recovers shifted CTN columns (e.g. KB-11 7 where CTN col is blank & QTY/CTN holds 7).
        """
        if df.empty:
            return col_roles, col_confs

        prof = self.profile_dataframe_columns(df)
        roles = dict(col_roles)
        confs = dict(col_confs)

        # 1. If 'ctn' points to a non-numeric column (e.g. 'CTN.NO.' = 'RSP2042E-65'), demote it to mark_ctn/model_no
        if "ctn" in roles:
            c_idx = roles["ctn"]
            p = prof.get(c_idx, {})
            if p.get("non_empty", 0) > 0 and p.get("num_ratio", 0.0) < 0.40:
                del roles["ctn"]
                confs.pop("ctn", None)
                roles.setdefault("model_no", c_idx)

        # 2. If 'ctn' col is completely empty in data rows, check adjacent/candidate numeric columns
        target_ctn = lp_ctn if lp_ctn > 0 else (tab_ctn or 0.0)
        if "ctn" in roles:
            c_idx = roles["ctn"]
            if prof.get(c_idx, {}).get("non_empty", 0) == 0:
                # Look at pcs_per_ctn or qty_any if 'ctn' is blank (KB-11 7 shifted-column case)
                best_col = None
                best_diff = 1e18
                for cand_col, cp in prof.items():
                    if cand_col == c_idx or cp.get("non_empty", 0) == 0 or cp.get("num_ratio", 0.0) < 0.7:
                        continue
                    s_val = cp.get("sum_num", 0.0)
                    if target_ctn > 0 and s_val > 0:
                        diff = abs(s_val - target_ctn)
                        if diff < best_diff:
                            best_diff = diff
                            best_col = cand_col
                if best_col is not None and (target_ctn <= 0 or best_diff <= max(2.0, target_ctn * 0.25)):
                    roles["ctn"] = best_col
                    confs["ctn"] = 0.88

        # 3. Ensure numeric roles actually point to numeric/dims columns, never pure Chinese descriptions
        for num_role in ("ctn", "pcs_per_ctn", "total_pcs", "unit_cbm", "total_cbm", "unit_gw", "total_gw", "net_wt"):
            if num_role in roles:
                c_idx = roles[num_role]
                p = prof.get(c_idx, {})
                if p.get("non_empty", 0) >= 2 and p.get("num_ratio", 0.0) < 0.25 and p.get("dims_ratio", 0.0) < 0.25:
                    del roles[num_role]
                    confs.pop(num_role, None)

        return roles, confs

    def train_from_workbooks(self, input_dir: str = RAMA_ROOT) -> dict:
        """
        Scan all multi-sheet Chinese workbooks in `input_dir`, extract every header variant
        across heterogeneous user formats, verify roles using pandas data profiling,
        and persist the trained schema matcher model.
        """
        header_role_counts: dict[str, Counter] = defaultdict(Counter)
        files = sorted(glob.glob(os.path.join(input_dir, "*.xlsx")))
        sheets_scanned = 0
        headers_learned = 0

        for fp in files:
            if os.path.basename(fp).startswith("~$"):
                continue
            try:
                wb = openpyxl.load_workbook(fp, read_only=True, data_only=True)
            except Exception:
                continue

            for sname in wb.sheetnames[1:]:
                ws = wb[sname]
                rows = []
                for idx, r in enumerate(ws.iter_rows(values_only=True), 1):
                    if idx > 40:
                        break
                    rows.append(list(r[:30]))
                if not rows:
                    continue
                sheets_scanned += 1

                # Find best header row in first 25 rows using deterministic rules (fast & immune to data rows)
                best_r_idx = -1
                best_hits = 0
                for r_idx, row_vals in enumerate(rows[:25]):
                    hits = 0
                    num_cells = 0
                    for v in row_vals:
                        if v is None:
                            continue
                        if isinstance(v, (int, float)):
                            num_cells += 1
                            continue
                        sv = _clean_hdr(str(v))
                        if not sv or len(sv) > 45 or DIMS_3_RE.search(sv):
                            continue
                        if self.rule_classify_header(sv):
                            hits += 1
                    if num_cells >= 3:
                        continue
                    if hits > best_hits:
                        best_hits = hits
                        best_r_idx = r_idx

                if best_r_idx >= 0 and best_hits >= 3:
                    cand_rows = [r for r in (best_r_idx - 1, best_r_idx, best_r_idx + 1) if 0 <= r < len(rows)]
                    # Filter cand_rows to only real header rows (no >=3 numeric cells)
                    cand_rows = [r for r in cand_rows if sum(1 for v in rows[r] if isinstance(v, (int, float))) < 3] or [best_r_idx]
                    data_rows = rows[max(cand_rows) + 1 : max(cand_rows) + 16]
                    df_sample = pd.DataFrame(data_rows) if data_rows else pd.DataFrame()
                    prof = self.profile_dataframe_columns(df_sample) if not df_sample.empty else {}

                    for r_idx in cand_rows:
                        for c_idx, v in enumerate(rows[r_idx]):
                            if v is None or isinstance(v, (int, float)):
                                continue
                            sv = _clean_hdr(str(v))
                            if not sv or len(sv) > 45 or re.fullmatch(r"[\d.\-]+", sv):
                                continue
                            role, conf, _ = self.semantic_classify_header(sv, min_sim=0.68)
                            if role:
                                p = prof.get(c_idx, {})
                                if role in ("ctn", "pcs_per_ctn", "total_pcs") and p.get("non_empty", 0) >= 2 and p.get("num_ratio", 0.0) < 0.25:
                                    continue
                                header_role_counts[sv.upper()][role] += 1

            wb.close()

        self.learned_headers = {}
        for hdr_up, cnt in header_role_counts.items():
            top_role, top_c = cnt.most_common(1)[0]
            tot = sum(cnt.values())
            conf = round((top_c / tot) * (tot / (tot + 0.3)), 4)
            self.learned_headers[hdr_up] = {"role": top_role, "conf": conf, "samples": tot}
            headers_learned += 1

        self._build_prototype_index()
        self.save()
        return {
            "workbooks_scanned": len(files),
            "sheets_scanned": sheets_scanned,
            "unique_headers_learned": headers_learned,
            "sbert_active": self._get_sbert() is not None,
            "model_path": SCHEMA_MODEL_PATH,
        }

    def save(self, path: str = SCHEMA_MODEL_PATH):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            json.dump({
                "model_name": self.model_name,
                "learned_headers": self.learned_headers,
            }, f, ensure_ascii=False, indent=2)

    @classmethod
    def load(cls, path: str = SCHEMA_MODEL_PATH, enable_sbert: bool = True) -> "SemanticSchemaMatcher":
        if os.path.exists(path):
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)
            obj = cls(model_name=data.get("model_name", "paraphrase-multilingual-MiniLM-L12-v2"), enable_sbert=enable_sbert)
            obj.learned_headers = data.get("learned_headers", {})
            obj._build_prototype_index()
            return obj
        return cls(enable_sbert=enable_sbert)
