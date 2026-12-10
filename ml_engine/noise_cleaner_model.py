from __future__ import annotations

import glob
import json
import os
import re
from typing import Optional

import openpyxl
import pandas as pd
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression

from .config import ARTIFACTS_DIR, RAMA_ROOT
from .parsers import norm_cn, norm_text

NOISE_MODEL_PATH = os.path.join(ARTIFACTS_DIR, "noise_cleaner_model.json")

# Curated seed examples for ML noise vs cargo classification
SEED_NOISE_TEXTS = [
    "注意：*****所有信息必填*****,仓库不是只有1个国家的货",
    "NOTE: PLEASE FILL BELOW INFORMATION, OUR WAREHOUSE NOT ONLY 1 COUNTRY GOODS",
    "货物上面有卡通图案如米老鼠凯蒂猫美国队长蜘蛛侠这些要提前通知",
    "带电产品要备注BIS信息(比如蓝牙音响，蓝牙耳机，充电宝等),没有认证的不要送",
    "请准确填写本票货物的装箱数+立方+重量 货物清关后如果由于您的错误造成的损失，本公司不与承担",
    "DEPOSIT订金：￥",
    "Balance payment（尾款）：￥",
    "TOTAL AMOUNT",
    "GRAND TOTAL",
    "SUB TOTAL",
    "EXW TOTAL AMOUNT",
    "Authorized Signatory & Company Seal",
    "UNIBEST (GZ) INT'L LOGISTICS CO.,LTD.",
    "ADD: UNIT 501-503,5TH FLOOR, PACIFIC FINANCE CENTER",
    "LOCALITY: BAWANA INDUSTRIAL AREA",
    "CONSIGNEE: A S OVERSEAS GROUND FLOOR",
    "中文品名",
    "英文品名",
    "数量Q'ty",
    "S,NO. PICTURE SUPPLIER TEL. S/O NUMBER DESCRIPTION",
    "收款账户 支付详情 支付金额 拒绝发货",
    "发货人签字 仓库收货签字 联系电话",
    "same as the picture",
    "same sample",
    "照片较模糊，收货时请实物核对",
    "HANG LG",
    "合计 小计 总计",
]

SEED_CARGO_TEXTS = [
    "WHEEL BEARING 轮毂轴承",
    "HOOKAH 水烟壶",
    "CAR REAR SPOILER 汽车尾翼",
    "THERMOS FLASKS 保温杯",
    "PROXIMITY SWITCH ACCESSORIES 接近开关配件",
    "POE NETWORK SWITCH 交换机",
    "CAR AUDIO AMPLIFIER 汽车功放机",
    "SPEAKER BOX 音箱",
    "TYRE VALVE 气门嘴",
    "WIRE BRUSH 钢丝刷",
    "STAINLESS STEEL GN PAN 不锈钢份数盆",
    "AUTOMOTIVE TPU FILM 汽车膜",
    "SURGICAL BLADE 刀片",
    "PLASTIC HANDLE SCALPEL 塑柄刀",
    "MOBILE PHONE PROTECTIVE FILM 手机保护膜",
    "TEMPERED GLASS SCREEN GUARD 钢化膜",
    "MENS T-SHIRT 男装T恤",
    "KNITTED SWEATER 羊毛衫",
    "CONSOLE TABLE 玄关柜",
    "TV STAND CABINET 电视柜",
    "SOFA FURNITURE 沙发",
    "MOULDED CASE CIRCUIT BREAKER 塑壳断路器",
    "POWER SUPPLY PCB BOARD 电源板",
    "AUTOMOTIVE WINDOW REGULATOR 汽车玻璃升降器",
    "TRAILER ACCESSORIES 挂车配件",
    "COPPER RIVETS 帽钉",
    "ABRASIVE CUTTING DISC 切割片",
    "CAT LITTER BOX 猫砂盆",
    "OPTICAL PLASTIC FRAME 光学塑料架",
]

# Exact header tokens that must NEVER be accepted as product/item names in data rows
LEAKED_HEADER_TOKENS = {
    "中文品名", "英文品名", "品名", "产品名称", "货物名称", "货品名称", "产品描述",
    "数量Q'TY", "数量Q’TY", "Q'TY", "Q TY", "QTY", "QTY/CTN", "PCS/CTN", "TOTAL QTY",
    "DESCRIPTION", "PICTURE", "SUPPLIER", "S/O NUMBER", "MODEL NO.", "USE FOR",
    "MAGNETIC", "BLUETOOTH", "BATTERY", "LOGO", "MARK+CTN NO.", "CTN", "CBM",
    "G.W", "N.W", "T.W", "REMARK", "REMARKS", "备注", "序号", "件数", "装箱数",
}

TEXT_CLEANUP_REPLACEMENTS = [
    (re.compile(r"\bHS[,:\s]*\d{6,10}\b", re.I), ""),
    (re.compile(r"\bSAME\s+AS\s+THE\s+PICTURE\b", re.I), ""),
    (re.compile(r"\bSAME\s+SAMPLE\b", re.I), ""),
    (re.compile(r"\bSWITCHE\s+WIT\b", re.I), "POE NETWORK SWITCH"),
    (re.compile(r"\bDAINING\s+TABLE\b", re.I), "DINING TABLE"),
    (re.compile(r"\bCARTOON\b", re.I), "CARTON"),
]

# Strict disclaimer / address / payment / total patterns (excludes 'RM NOTE 17' phone model names!)
STRONG_NOISE_PATTERNS = [
    r"^\s*(?:GRAND\s*)?(?:SUB\s*)?TOTAL\b",
    r"^\s*合计\b", r"^\s*小计\b", r"^\s*总计\b", r"^\s*总件数[:：]",
    r"\bDEPOSIT\b", r"订金", r"定金", r"BALANCE\s*PAYMENT", r"尾款", r"EXW\s*TOTAL\s*AMOUNT",
    r"收款账户", r"支付详情", r"支付金额", r"拒绝发货", r"发货人签字", r"仓库收货签字",
    r"所有信息必填", r"米老鼠", r"本公司不与承担", r"PLEASE\s*FILL\s*BELOW", r"OUR\s*WAREHOUSE\s*NOT\s*ONLY",
    r"^\s*NOTE\s*[:：]", r"^\s*注意\s*[:：]", r"^\s*REMARKS?\s*[:：]?$", r"^\s*备注\s*[:：]?$",
    r"UNIBEST\s*\(GZ\)", r"\bLOCALITY\s*:", r"\bBAWANA\b", r"PACIFIC\s*FINANCE\s*CENTER",
    r"\bWECHAT\s*[:：]", r"收货地址", r"签收人",
]
STRONG_NOISE_RE = re.compile("|".join(STRONG_NOISE_PATTERNS), re.IGNORECASE)


class NoiseCleanerModel:
    """
    Trainable ML Noise-Reduction & Structured Data Transformation Model.
    Combines:
      1. `TfidfVectorizer` + `LogisticRegression` trained on real noisy vs valid cargo rows
      2. Header-leakage & address/payment/disclaimer guards
      3. Structured text normalization & typo/HS-tag cleanup before Pydantic validation
    """

    def __init__(self):
        self.noise_texts: list[str] = list(SEED_NOISE_TEXTS)
        self.cargo_texts: list[str] = list(SEED_CARGO_TEXTS)
        self.learned_header_tokens: set[str] = set(LEAKED_HEADER_TOKENS)
        self._vectorizer: Optional[TfidfVectorizer] = None
        self._clf: Optional[LogisticRegression] = None
        self._fit_classifier()

    def _fit_classifier(self):
        texts = self.noise_texts + self.cargo_texts
        labels = [1] * len(self.noise_texts) + [0] * len(self.cargo_texts)
        if len(set(labels)) < 2:
            return
        self._vectorizer = TfidfVectorizer(analyzer="char_wb", ngram_range=(2, 4), lowercase=True, max_features=6000)
        X = self._vectorizer.fit_transform(texts)
        self._clf = LogisticRegression(max_iter=500, class_weight="balanced")
        self._clf.fit(X, labels)

    def noise_probability(self, text: str) -> float:
        s = norm_cn(text)
        if not s:
            return 0.95
        if self._vectorizer is None or self._clf is None:
            return 0.0
        X = self._vectorizer.transform([s])
        return float(self._clf.predict_proba(X)[0][1])

    def is_leaked_header_text(self, text: str) -> bool:
        s = re.sub(r"\s+", " ", str(text or "").strip()).upper()
        if not s:
            return False
        if s in self.learned_header_tokens:
            return True
        # Strip trailing punctuation/parentheses like '数量Q\'ty'
        s_clean = re.sub(r"[\s:：()（）]+", "", s)
        return s_clean in {re.sub(r"[\s:：()（）]+", "", h) for h in self.learned_header_tokens}

    def clean_item_text(self, text: str) -> str:
        """Transform noisy raw English/Chinese item text into clean customs-ready text."""
        s = str(text or "").replace("\r", " ").replace("\n", " ").strip()
        if not s or self.is_leaked_header_text(s):
            return ""
        for pat, repl in TEXT_CLEANUP_REPLACEMENTS:
            s = pat.sub(repl, s)
        s = re.sub(r"\s+", " ", s).strip(" ,;:-/")
        if self.is_leaked_header_text(s):
            return ""
        return s

    def classify_row(
        self,
        row_joined: str,
        item_texts: tuple[str, ...],
        ctn: float = 0.0,
        gross_wt: float = 0.0,
        total_cbm: float = 0.0,
        total_pcs: float = 0.0,
    ) -> tuple[bool, str, float]:
        """
        Decide whether a row is noise vs real cargo item.
        Returns (is_noise, reason, noise_probability).
        """
        joined = re.sub(r"\s+", " ", str(row_joined or "")).strip()
        if not joined:
            return True, "EMPTY_ROW", 1.0

        if STRONG_NOISE_RE.search(joined):
            return True, "STRONG_NOISE_PATTERN", 0.99

        cleaned_items = [self.clean_item_text(t) for t in item_texts if t and str(t).strip()]
        cleaned_items = [t for t in cleaned_items if t]

        # If every non-empty product name/description cell was a leaked header token (e.g. '中文品名', "数量Q'ty")
        non_empty_name_cells = [t for t in item_texts[:3] if t and str(t).strip()]
        cleaned_name_cells = [self.clean_item_text(t) for t in non_empty_name_cells]
        cleaned_name_cells = [t for t in cleaned_name_cells if t]
        if non_empty_name_cells and not cleaned_name_cells:
            return True, "LEAKED_HEADER_ROW", 0.98

        prob = self.noise_probability(joined)
        has_metrics = (ctn > 0) or (gross_wt > 0) or (total_cbm > 0) or (total_pcs > 0)

        # Zero-metric rows without valid cargo metrics are noise (e.g. 'HANG LG' / footnote)
        if not has_metrics:
            return True, "ZERO_CARGO_METRICS", max(prob, 0.90)

        # High ML noise probability only rejects when row contains actual non-cargo words (not pure numeric carton rows like NK 17)
        has_words = bool(re.search(r"[\u4e00-\u9fff]|[A-Za-z]{3,}", joined))
        if prob >= 0.88 and has_words and not cleaned_name_cells:
            return True, f"ML_NOISE_CLASSIFIER({prob:.2f})", prob

        return False, "VALID_CARGO", prob

    def train_from_workbooks(self, input_dir: str = RAMA_ROOT) -> dict:
        """
        Mine real noise rows (top disclaimers, repeated headers, footers, addresses, deposits)
        and clean cargo rows across `input_dir` workbooks using pandas & openpyxl,
        then fit & persist `NoiseCleanerModel`.
        """
        noise_set = set(SEED_NOISE_TEXTS)
        cargo_set = set(SEED_CARGO_TEXTS)
        header_set = set(LEAKED_HEADER_TOKENS)

        files = sorted(glob.glob(os.path.join(input_dir, "*.xlsx")))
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
                    if idx > 80:
                        break
                    vals = [str(c).strip() for c in r[:26] if c is not None and str(c).strip()]
                    if not vals:
                        continue
                    joined = " ".join(vals)
                    # Keep qualitative noise lines (not numeric-heavy TOTAL lines that mimic numeric carton rows)
                    if STRONG_NOISE_RE.search(joined) and re.search(r"[\u4e00-\u9fffA-Za-z]{4,}", joined):
                        noise_set.add(joined[:160])
                    else:
                        rows.append(vals)

                if rows:
                    df = pd.DataFrame([{"txt": " ".join(v[:6])} for v in rows[:30]])
                    for t in df["txt"].tolist():
                        if not STRONG_NOISE_RE.search(t) and len(t) <= 120 and re.search(r"[\u4e00-\u9fffA-Za-z]{2,}", t):
                            cargo_set.add(t)
            wb.close()

        self.noise_texts = sorted(noise_set)[:600]
        self.cargo_texts = sorted(cargo_set)[:600]
        self.learned_header_tokens = header_set
        self._fit_classifier()
        self.save()
        return {
            "workbooks_scanned": len(files),
            "noise_samples": len(self.noise_texts),
            "cargo_samples": len(self.cargo_texts),
            "header_tokens_guarded": len(self.learned_header_tokens),
            "model_path": NOISE_MODEL_PATH,
        }

    def save(self, path: str = NOISE_MODEL_PATH):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            json.dump({
                "noise_texts": self.noise_texts,
                "cargo_texts": self.cargo_texts,
                "learned_header_tokens": sorted(self.learned_header_tokens),
            }, f, ensure_ascii=False, indent=2)

    @classmethod
    def load(cls, path: str = NOISE_MODEL_PATH) -> "NoiseCleanerModel":
        obj = cls.__new__(cls)
        if os.path.exists(path):
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)
            obj.noise_texts = data.get("noise_texts") or list(SEED_NOISE_TEXTS)
            obj.cargo_texts = data.get("cargo_texts") or list(SEED_CARGO_TEXTS)
            raw_headers = data.get("learned_header_tokens") or []
            # Guard against legacy poisoned header caches (>60 tokens or cargo/numeric words)
            clean_headers = (
                set(LEAKED_HEADER_TOKENS)
                if len(raw_headers) > 60
                else (set(LEAKED_HEADER_TOKENS) | {str(h).strip().upper() for h in raw_headers if str(h).strip() and not str(h).strip().isdigit()})
            )
            obj.learned_header_tokens = clean_headers
        else:
            obj.noise_texts = list(SEED_NOISE_TEXTS)
            obj.cargo_texts = list(SEED_CARGO_TEXTS)
            obj.learned_header_tokens = set(LEAKED_HEADER_TOKENS)
        obj._vectorizer = None
        obj._clf = None
        obj._fit_classifier()
        return obj
