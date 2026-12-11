import os
import re
from collections import defaultdict
from difflib import SequenceMatcher
import openpyxl
import pandas as pd

from .parsers import norm_text, norm_cn, parse_num, parse_excel_date
from .excel_image_extractor import lookup_row_image
from .llm_understanding import (
    translate_chinese_item_nlp,
    infer_hsn_from_text,
    llm_understand_sheet_schema,
    llm_translate_items_batch,
)
from .semantic_schema_matcher import SemanticSchemaMatcher, SCHEMA_MODEL_PATH
from .noise_cleaner_model import NoiseCleanerModel, NOISE_MODEL_PATH

_SCHEMA_MATCHER: SemanticSchemaMatcher | None = None
_NOISE_CLEANER: NoiseCleanerModel | None = None


def _get_schema_matcher() -> SemanticSchemaMatcher:
    global _SCHEMA_MATCHER
    if _SCHEMA_MATCHER is None:
        _SCHEMA_MATCHER = SemanticSchemaMatcher.load(SCHEMA_MODEL_PATH, enable_sbert=True)
    return _SCHEMA_MATCHER


def _get_noise_cleaner() -> NoiseCleanerModel:
    global _NOISE_CLEANER
    if _NOISE_CLEANER is None:
        _NOISE_CLEANER = NoiseCleanerModel.load(NOISE_MODEL_PATH)
    return _NOISE_CLEANER


# Bilingual dictionary for common Chinese cargo names when PackingInvoiceModel lacks coverage
CN_CARGO_FALLBACK = {
    "轮毂轴承": ("WHEEL BEARING", "84821020", "PCS"),
    "轴承": ("BALL BEARING", "84821020", "PCS"),
    "水烟壶": ("HOOKAH", "96140000", "PCS"),
    "尾翼": ("CAR REAR SPOILER", "87089900", "PCS"),
    "汽车尾翼": ("CAR REAR SPOILER", "87089900", "PCS"),
    "前唇": ("CAR FRONT BUMPER LIP", "87089900", "PCS"),
    "汽车前唇": ("CAR FRONT BUMPER LIP", "87089900", "PCS"),
    "灯眉": ("CAR HEADLIGHT EYEBROW", "87089900", "PCS"),
    "帽钉": ("COPPER RIVETS", "74152900", "KGS"),
    "柳钉": ("COPPER RIVETS", "74152900", "KGS"),
    "铆钉": ("RIVETS", "74152900", "KGS"),
    "保温杯": ("THERMOS FLASKS", "96170019", "PCS"),
    "配件": ("ACCESSORIES", "85299090", "PCS"),
    "纹身器材": ("TATTOO EQUIPMENT", "90189099", "PCS"),
    "猫砂盆": ("CAT LITTER BOX", "39249090", "PCS"),
    "切割片": ("ABRASIVE CUTTING DISC", "68042210", "PCS"),
    "门锁": ("DOOR LOCK", "83014090", "PCS"),
    "电动车配件": ("ELECTRIC VEHICLE ACCESSORIES", "87149990", "PCS"),
    "印刷版": ("ALUMINUM PRINTING PLATE", "84425010", "KGS"),
    "铝板": ("ALUMINUM PLATE", "76061290", "KGS"),
    "铝条": ("ALUMINUM STRIP", "76061290", "KGS"),
    "鞋材": ("SHOE MATERIAL", "64069090", "PCS"),
    "摩托车装饰灯": ("MOTORCYCLE LED LAMP", "85122010", "PCS"),
    "汽车大灯": ("LED CAR HEADLIGHT", "85122010", "PCS"),
    "汽车中网": ("CAR FRONT GRILLE", "87082990", "PCS"),
    "数据线": ("USB DATA CABLE", "85444299", "PCS"),
    "沙发": ("SOFA FURNITURE", "94016100", "PCS"),
    "床": ("WOODEN BED", "94035090", "PCS"),
    "玄关": ("CONSOLE TABLE", "94036090", "PCS"),
    "书柜": ("BOOKCASE CABINET", "94033090", "PCS"),
    "圆桌": ("ROUND TABLE", "94033090", "PCS"),
    "前台": ("RECEPTION DESK", "94033090", "PCS"),
    "钢化膜": ("TEMPERED GLASS SCREEN GUARD", "39269099", "PCS"),
    "手机壳": ("MOBILE PHONE COVER", "39269099", "PCS"),
    "镜头": ("CAMERA LENS", "90021100", "PCS"),
}

# Rows that are NEVER real cargo items (footers, payment info, instructions, totals)
NOISE_ROW_PATTERNS = [
    r"\bTOTAL\b", r"\bGRAND\s*TOTAL\b", r"\bSUB\s*TOTAL\b", r"合计", r"合\s*计", r"小计", r"总计",
    r"\bDEPOSIT\b", r"订金", r"定金", r"BALANCE\s*PAYMENT", r"尾款", r"TOTAL\s*AMOUNT",
    r"收货地址", r"送货人", r"签收人", r"交货期", r"DELIVERY", r"联系电话", r"TELEPHONE",
    r"^\s*NOTE[:：]", r"注意[:：]", r"所有信息必填", r"卡通图案", r"BIS\s*信息", r"本公司不",
    r"唛头[:：]", r"外箱唛头[:：]", r"进仓号[:：]", r"总件数[:：]", r"COMPANY[:：]", r"CONSIGNEE[:：]",
    r"INVOICE\s*NO", r"L/C\s*NO", r"S/C\s*NO", r"^\s*ADD[:：]", r"^\s*ATTN[:：]",
    r"^\s*FROM[:：]", r"^\s*TO[:：]", r"^\s*INCLUDE\s*$", r"^\s*HEEL\s*$", r"^\s*INSOLE\s*$",
    r"^\s*PAPERBOARD\s*$", r"^\s*LACE\s*$", r"下给舒鑫", r"SAME\s*AS\s*THE\s*PICTURE",
    r"PLEASE\s*FILL\s*BELOW", r"OUR\s*WAREHOUSE",
    r"^\s*REMARKS?\s*$", r"^\s*备注", r"送货前须", r"送货时须", r"发货人签字", r"仓库收货签字",
    r"收款账户", r"支付详情", r"支付金额", r"拒绝发货", r"^\s*日期[:：]", r"本单箱规",
]
NOISE_RE = re.compile("|".join(NOISE_ROW_PATTERNS), re.IGNORECASE)

TOTAL_STOP_RE = re.compile(
    r"(?:^\s*TOTAL\b|合\s*计|总\s*计|小\s*计|总件数[:：]|^\s*REMARKS?\s*$|^\s*备注\s*REMARKS|支付详情|收款账户)",
    re.IGNORECASE,
)

DIMS_3_RE = re.compile(
    r"(\d+(?:\.\d+)?)\s*[*×xX]\s*(\d+(?:\.\d+)?)\s*[*×xX]\s*(\d+(?:\.\d+)?)\s*(mm|cm|m)?",
    re.IGNORECASE,
)


def normalize_marka(text: str) -> str:
    if not text:
        return ""
    s = str(text).replace("\u3000", " ").strip().upper()
    s = re.sub(r"\s+", " ", s)
    return s


def extract_marka_and_ctn_hint(sheet_name: str) -> tuple[str, float | None]:
    """Split a tab like 'KAPILGARG 32' or 'ZEAL　67' or 'RK 1 68' into (marka_base, ctn_hint)."""
    cleaned = normalize_marka(sheet_name)
    cleaned = re.sub(r"\(\d+\)$", "", cleaned).strip()
    m = re.match(r"^(.+?)\s+(\d+(?:\.\d+)?)\s*$", cleaned)
    if m:
        return m.group(1).strip(), float(m.group(2))
    return cleaned, None


def _is_noise_text(text: str) -> bool:
    if not text:
        return False
    s = str(text).strip()
    if not s:
        return False
    return bool(NOISE_RE.search(s))


def _is_pure_code_or_number(text: str) -> bool:
    s = str(text or "").strip()
    if not s:
        return True
    up = s.upper()
    if re.fullmatch(r"[\d.\-+/\\:：￥$¥,*×xX()（）\s]+", s):
        return True
    if re.fullmatch(r"\d+\s*[.)）]", s):
        return True
    if re.fullmatch(r"[A-Z]{0,4}\d{2,10}[A-Z0-9\-]*", up):
        return True
    # OEM / container / part codes with digits and no real English noun (e.g. '1102AAA01490N', '50820-TGN-E01', 'CMAU7817342', '6306 ZZ')
    if re.fullmatch(r"[A-Z]{4}\d{7}", up):
        return True
    if not _has_chinese(s) and re.search(r"\d", up):
        words = re.findall(r"[A-Z]{3,}", up)
        real_words = [
            w for w in words
            if not re.fullmatch(r"(?:PCS|CTN|CTNS|BOX|SET|PAIR|DOZ|KGS|MM|CM|USD|RMB|CNY|BLACK|WHITE|RED|BLUE|GOLD|SILVER|PRO|MAX|PLUS|MINI|IPH|SAM|NOTE|POCO|RENO|NARZO|REAL|INF)", w)
        ]
        if not real_words and len(up) <= 28:
            return True
    # Chinese truck license plates like '粤ADX489'
    if re.fullmatch(r"[\u4e00-\u9fff][A-Z][A-Z0-9]{4,6}", up):
        return True
    return False


def _normalize_unit_uqc(raw_unit) -> str:
    s = str(raw_unit or "").strip().upper()
    if not s:
        return ""
    if any(k in s for k in ("DOZ", "DOZEN", "打")):
        return "DOZ"
    if any(k in s for k in ("PAIR", "PAIRS", "PRS", "双", "对", "副")):
        return "PAIR"
    if any(k in s for k in ("SET", "SETS", "套")):
        return "SET"
    if any(k in s for k in ("KG", "KGS", "千克", "公斤")):
        return "KGS"
    if any(k in s for k in ("PCS", "PC", "PIECE", "个", "只", "条", "片", "张", "支", "把", "本", "块")):
        return "PCS"
    return ""


def _parse_mark_ctn_box_count(
    ws,
    row_idx: int,
    mark_ctn_col: int | None,
    max_role_col: int,
    raw_mark_ctn,
    seen_mark_ctns: set[str],
) -> tuple[float, bool, str]:
    """
    Parse carton count from a Mark/CTN-No column, handling:
      1. Horizontal box lists extending across unheadered right-hand columns (e.g. AYUSH PRO 331 cols 6..16: 1 | 2 | 3 | 4 | 5 -> 5 CTN)
      2. Carton range strings (e.g. 'HGN-K7--K12' -> 6 CTN, '1-20' -> 20 CTN, 'CHINU-CABLE-1---CHINU-CABLE-40' -> 40 CTN)
      3. Single carton mark per row ('JBS-HK-18', 'KH①', 'BBTK-14-1'), deduplicating shared marks ('KH①' repeated across 2 items -> 1 CTN + 0 CTN)
    Returns (ctn_count, is_shared_sub_row, shared_group_key).
    """
    # 1. Horizontal box-number list extending across columns to the right of rightmost header
    if mark_ctn_col and mark_ctn_col >= max_role_col and ws.max_column > mark_ctn_col:
        horiz_vals = []
        for cc in range(mark_ctn_col, min(ws.max_column, mark_ctn_col + 16) + 1):
            v = ws.cell(row_idx, cc).value
            if v is not None and str(v).strip() != "":
                horiz_vals.append(str(v).strip())
        if len(horiz_vals) >= 2 and all(re.fullmatch(r"\d{1,4}", hv) for hv in horiz_vals):
            new_boxes = 0
            first_key = f"HBOX_{horiz_vals[0]}"
            for hv in horiz_vals:
                bkey = f"HBOX_{hv}"
                if bkey not in seen_mark_ctns:
                    seen_mark_ctns.add(bkey)
                    new_boxes += 1
            return float(new_boxes), (new_boxes == 0), first_key

    s = str(raw_mark_ctn or "").strip()
    if not s:
        return 0.0, False, ""

    norm_key = re.sub(r"\s+", " ", s.upper())
    if norm_key in seen_mark_ctns:
        return 0.0, True, norm_key

    # 2. Carton range patterns: '1-20', 'K7--K12', 'RK 1-68 RK 68-68', 'CHINU -CABLE -1---CHINU -CABLE -40'
    # First check 'PREFIX START/TOTAL PREFIX END/TOTAL' like 'RK 1-68 RK 68-68'
    m_slash = re.search(r"(\d{1,4})\s*[-/]\s*(\d{1,4})\s+[A-Z0-9\s\-]*?(\d{1,4})\s*[-/]\s*\2\b", norm_key)
    if m_slash:
        a, b = int(m_slash.group(1)), int(m_slash.group(3))
        if 1 <= a <= b <= 2000:
            seen_mark_ctns.add(norm_key)
            return float(b - a + 1), False, norm_key

    # Range with repeated prefix or bare range: 'CHINU -CABLE -41---CHINU -CABLE -60', 'HGN-K7--K12', '1-20', 'NO.1~15'
    m_rng = re.search(r"(?:^|[^0-9])(\d{1,4})\s*(?:-{2,4}|~|至|\bTO\b)\s*(?:[A-Z\s\-]*?)(\d{1,4})\s*$", norm_key)
    if not m_rng:
        m_rng = re.fullmatch(r"(?:[A-Z\s.]*?)(\d{1,4})\s*[-~至]\s*(?:[A-Z\s.]*?)(\d{1,4})", norm_key)
    if m_rng:
        a, b = int(m_rng.group(1)), int(m_rng.group(2))
        if 1 <= a <= b and (b - a + 1) <= 1000:
            seen_mark_ctns.add(norm_key)
            return float(b - a + 1), False, norm_key

    # Comma/space separated integer list inside single cell: '1,2,3'
    if re.fullmatch(r"\d{1,4}(?:\s*[,，、/]\s*\d{1,4})+", norm_key):
        parts = re.findall(r"\d{1,4}", norm_key)
        seen_mark_ctns.add(norm_key)
        return float(len(parts)), False, norm_key

    seen_mark_ctns.add(norm_key)
    return 1.0, False, norm_key


def _has_chinese(text: str) -> bool:
    return bool(re.search(r"[\u4e00-\u9fff]", str(text or "")))


def _has_english_words(text: str) -> bool:
    return bool(re.search(r"[A-Za-z]{2,}", str(text or "")))


def _build_merged_cell_lookup(ws) -> dict[tuple[int, int], dict]:
    """Map every cell inside a merged range to its top-left value and span dimensions."""
    merged_map = {}
    for rng in ws.merged_cells.ranges:
        top_val = ws.cell(rng.min_row, rng.min_col).value
        span_r = rng.max_row - rng.min_row + 1
        span_c = rng.max_col - rng.min_col + 1
        for r in range(rng.min_row, rng.max_row + 1):
            for c in range(rng.min_col, rng.max_col + 1):
                merged_map[(r, c)] = {
                    "top_val": top_val,
                    "min_row": rng.min_row,
                    "max_row": rng.max_row,
                    "min_col": rng.min_col,
                    "max_col": rng.max_col,
                    "span_rows": span_r,
                    "span_cols": span_c,
                    "is_top": (r == rng.min_row),
                }
    return merged_map


def parse_summary_loading_plan(ws) -> list[dict]:
    """
    Parse Sheet 1 (Summary / Loading Plan) from any Chinese or English container workbook.
    Handles container numbers embedded in row 1, continuation rows, and bilingual headers.
    """
    rows = list(ws.iter_rows(values_only=True))
    if not rows:
        return []

    hdr_idx = 0
    for idx, r in enumerate(rows[:6]):
        joined = " ".join(str(c) for c in r if c is not None)
        if any(k in joined for k in ["入仓单", "收货单", "数量", "品名", "唛头", "Receipt", "Marka"]):
            hdr_idx = idx
            break

    hdr = [str(c).strip() if c is not None else "" for c in rows[hdr_idx]]
    col_map = {}
    for i, h in enumerate(hdr):
        hl = h.lower()
        if h in ("库存状态", "状态") or "status" in hl:
            col_map.setdefault("status", i)
        elif h in ("仓库",) or hl == "warehouse":
            col_map.setdefault("warehouse", i)
        elif h in ("日期",) or hl == "date":
            col_map.setdefault("date", i)
        elif h in ("入仓单",) or "warehouse entry" in hl:
            col_map.setdefault("wh_entry", i)
        elif h in ("收货单",) or "receipt" in hl:
            col_map.setdefault("receipt", i)
        elif h in ("数量",) or "quantity" in hl or hl == "ctn":
            col_map.setdefault("ctn", i)
        elif h in ("重量",) or "weight" in hl:
            col_map.setdefault("weight", i)
        elif "体积" in h or "cbm" in hl or "volume" in hl:
            col_map.setdefault("cbm", i)
        elif h in ("品名",) or "commodity" in hl:
            col_map.setdefault("cn_name", i)
        elif h in ("包装",) or "packaging" in hl:
            col_map.setdefault("packaging", i)
        elif h in ("唛头",) or hl in ("mark", "marka"):
            col_map.setdefault("marka", i)
        elif h in ("车牌号",) or "material" in hl:
            col_map.setdefault("material", i)
        elif h in ("送货",) or hl in ("type", "cargo type"):
            col_map.setdefault("cargo_type", i)
        elif h in ("出仓数量",) or "english" in hl or "en_name" in hl:
            col_map.setdefault("en_name", i)

    # Standard positional fallbacks when container no. replaced header text (e.g. col 2 = 364)
    col_map.setdefault("status", 0)
    col_map.setdefault("warehouse", 1)
    col_map.setdefault("date", 2)
    col_map.setdefault("wh_entry", 3)
    col_map.setdefault("receipt", 4)
    col_map.setdefault("ctn", 5)
    col_map.setdefault("weight", 6)
    col_map.setdefault("cbm", 7)
    col_map.setdefault("cn_name", 8)
    col_map.setdefault("packaging", 9)
    col_map.setdefault("marka", 10)
    col_map.setdefault("material", 11)
    col_map.setdefault("cargo_type", 13)

    lots = []
    for r_idx, r in enumerate(rows[hdr_idx + 1:], start=hdr_idx + 2):
        if not any(v is not None and str(v).strip() != "" for v in r):
            continue

        def _get(k):
            ci = col_map.get(k)
            return r[ci] if ci is not None and ci < len(r) else None

        ctn = parse_num(_get("ctn")) or 0.0
        wt = parse_num(_get("weight")) or 0.0
        cbm = parse_num(_get("cbm")) or 0.0
        cn_name = norm_cn(_get("cn_name"))
        marka = normalize_marka(_get("marka"))
        receipt = norm_text(_get("receipt"))
        wh_entry = norm_text(_get("wh_entry"))
        packaging = norm_cn(_get("packaging"))
        material = norm_cn(_get("material"))
        date_str = parse_excel_date(_get("date"))
        cargo_type = str(_get("cargo_type") or "normal").strip().lower()
        en_name = norm_text(_get("en_name"))

        # Check right-hand columns for English item name if col 16/15 has it
        if not en_name:
            for j in range(14, min(len(r), 19)):
                v = r[j]
                if v is not None:
                    sv = str(v).strip()
                    if re.search(r"[A-Za-z]{3,}", sv) and not sv.upper().startswith("HS") and sv.lower() not in ("normal", "battery", "copy", "glue"):
                        en_name = norm_text(sv)
                        break

        if receipt in ("TOTAL", "合计", "GRAND TOTAL") or cn_name in ("TOTAL", "合计"):
            continue
        if ctn <= 0 and wt <= 0 and cbm <= 0:
            continue
        if not marka and not receipt and not cn_name:
            continue

        lots.append({
            "row_idx": r_idx,
            "warehouse_entry": wh_entry,
            "receipt_no": receipt,
            "receipt_date": date_str,
            "marka": marka,
            "cn_name": cn_name,
            "en_name": en_name,
            "packaging": packaging,
            "material": material,
            "cargo_type": cargo_type,
            "ctn": round(ctn, 2),
            "weight_kg": round(wt, 2),
            "cbm": round(cbm, 4),
            "is_pallet": ("托" in packaging),
        })
    return lots


def _classify_header_text(h: str, parent_h: str = "") -> str | None:
    """Map bilingual Chinese/English header string to a canonical field role via SemanticSchemaMatcher."""
    role, _conf, _method = _get_schema_matcher().semantic_classify_header(h, parent_h)
    return role


def _parse_qty_num(v):
    if v is None:
        return None
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v).strip()
    mk = re.fullmatch(r"(\d+(?:\.\d+)?)\s*[kK]", s)
    if mk:
        return float(mk.group(1)) * 1000.0
    return parse_num(v)


def _extract_sheet_metadata(ws, before_row: int) -> dict:
    """Extract sheet-level key-value metadata (e.g. 货物名称, 英文品名, 唛头) above the main table."""
    meta = {"cn_name": "", "en_name": "", "marka": ""}
    max_r = max(1, min(before_row - 1, 15))
    max_c = min(ws.max_column, 8)
    for r in range(1, max_r + 1):
        for c in range(1, max_c):
            k = str(ws.cell(r, c).value or "").strip()
            if not k:
                continue
            # Look right up to 2 cells for the value
            val = ""
            for dc in (1, 2):
                if c + dc <= max_c + 1:
                    vv = ws.cell(r, c + dc).value
                    if vv is not None and str(vv).strip() and str(vv).strip() != k:
                        val = str(vv).strip()
                        break
            if not val:
                continue
            if any(lbl in k for lbl in ("货物名称", "中文品名", "品名")) and _has_chinese(val) and not meta["cn_name"]:
                meta["cn_name"] = norm_cn(val)
            elif any(lbl in k for lbl in ("英文品名", "ENGLISH")) and _has_english_words(val) and not meta["en_name"]:
                meta["en_name"] = norm_text(val)
            elif "唛头" in k and not meta["marka"]:
                meta["marka"] = normalize_marka(val)
    return meta


def _detect_side_photo_table(ws, main_col_max: int, image_cols: set[int]) -> dict | None:
    """
    Detect a side-by-side detail/photo table separated by an empty gap column from the main
    packing list (e.g. NK 17 cols 9..12: '序号 | 品名 / 描述 | 实拍图 | 备注').
    """
    if ws.max_column <= main_col_max + 2:
        return None
    start_c = main_col_max + 2  # at least 1 gap column after main table
    for r in range(1, min(ws.max_row, 15) + 1):
        desc_c = None
        img_c = None
        note_c = None
        sr_c = None
        for c in range(start_c, min(ws.max_column, 20) + 1):
            v = str(ws.cell(r, c).value or "").strip()
            if not v:
                continue
            role = _classify_header_text(v)
            if role == "sr_no" and sr_c is None:
                sr_c = c
            elif role in ("description", "item_name_any", "item_name_cn", "item_name_en") and desc_c is None:
                desc_c = c
            elif role == "image" and img_c is None:
                img_c = c
            elif "备注" in v or "remark" in v.lower():
                note_c = c
        if desc_c and (img_c or any(ic >= start_c for ic in image_cols)):
            if not img_c:
                right_imgs = [ic for ic in sorted(image_cols) if ic >= start_c]
                img_c = right_imgs[0] if right_imgs else None
            if img_c:
                return {
                    "header_row": r,
                    "data_start_row": r + 1,
                    "min_col": sr_c or desc_c,
                    "sr_col": sr_c,
                    "desc_col": desc_c,
                    "img_col": img_c,
                    "note_col": note_c,
                }
    return None


def _detect_header_and_columns(ws, merged_map: dict, image_cols: set[int], sheet_name: str = "") -> tuple[int, dict[str, int], dict | None]:
    """
    AI-driven + Data-Verified header detection & bilingual column mapping.
    Handles:
      - Optional LLM schema detection when configured
      - Single-row / multi-row bilingual headers without leaking metadata rows above
      - Side-by-side detail photo tables (NK 17)
      - Data-Verified Column Auditing: verifies column contents match assigned semantic role
        (so numeric L/W/H or CTN No. columns can NEVER become Item Name!)
      - Headerless sheets (NJ KN 37, JBS-HK 18-34 17) via column data profiling
    """
    max_r = min(ws.max_row, 28)
    max_c = min(ws.max_column, 32)

    # Score candidate header rows using deterministic rules first; only call external LLM if no clear header!
    matcher = _get_schema_matcher()
    row_scores = []
    for r in range(1, max_r + 1):
        hits = 0
        non_empty = 0
        num_cells = 0
        has_kv_meta = False
        has_data_marker = False
        for c in range(1, max_c + 1):
            val = ws.cell(r, c).value
            if val is None or str(val).strip() == "":
                continue
            non_empty += 1
            if isinstance(val, (int, float)):
                num_cells += 1
                continue
            s_val = str(val).strip()
            if (
                "DISPIMG(" in s_val.upper()
                or DIMS_3_RE.search(s_val)
                or re.search(r"\d+\s*(?:PCS|KG|KGS|BOX)?\s*/\s*CTN", s_val, re.I)
            ):
                has_data_marker = True
                continue
            if s_val in ("进仓号", "货物名称", "英文品名", "总箱数", "总体积", "制单日期"):
                has_kv_meta = True
            if matcher.rule_classify_header(s_val):
                hits += 1
            elif s_val.upper() in matcher.learned_headers and matcher.learned_headers[s_val.upper()].get("conf", 0.0) >= 0.85:
                hits += 1
        # Penalize data rows (>=3 numeric cells or data markers) and key-value metadata lines
        eff_hits = 0 if (has_data_marker or num_cells >= 3 or (has_kv_meta and hits < 5)) else hits
        row_scores.append((r, eff_hits, non_empty))

    header_rows = [r for r, hits, _ in row_scores if hits >= 3]
    col_roles = {}
    col_confs = {}
    side_table = None
    _, tab_ctn_hint = extract_marka_and_ctn_hint(sheet_name or ws.title)

    if header_rows:
        best_r = max(row_scores, key=lambda x: (x[1], x[2]))[0]
        block_rows = [r for r in header_rows if abs(r - best_r) <= 1]
        data_start_row = max(block_rows) + 1

        # Determine contiguous horizontal span of the primary table at block_rows (merged-aware!)
        def _is_hdr_cell_populated(br_list, col_idx):
            for br in br_list:
                v = ws.cell(br, col_idx).value
                if v is not None and str(v).strip() != "":
                    return True
                mm = merged_map.get((br, col_idx))
                if mm and mm["min_row"] in br_list and mm["top_val"] is not None and str(mm["top_val"]).strip() != "":
                    return True
            return False

        populated_cols = sorted(c for c in range(1, max_c + 1) if _is_hdr_cell_populated(block_rows, c))
        main_col_max = max_c
        if populated_cols:
            count_so_far = 0
            prev_c = populated_cols[0] - 1
            for pc in populated_cols:
                if pc - prev_c > 1 and count_so_far >= 4:
                    main_col_max = prev_c
                    break
                count_so_far += 1
                prev_c = pc

        side_table = _detect_side_photo_table(ws, main_col_max, image_cols)
        if side_table:
            main_col_max = min(main_col_max, side_table["min_col"] - 1)

        # Sample data rows into pandas DataFrame for data-verified auditing
        sample_end = min(ws.max_row, data_start_row + 25)
        df_rows = []
        for rr in range(data_start_row, sample_end + 1):
            row_d = {c: ws.cell(rr, c).value for c in range(1, main_col_max + 1)}
            joined_s = " ".join(str(v) for v in row_d.values() if v is not None)
            if joined_s.strip() and not TOTAL_STOP_RE.search(joined_s) and not _is_noise_text(joined_s):
                df_rows.append(row_d)
        df_sample = pd.DataFrame(df_rows) if df_rows else pd.DataFrame()
        df_prof = matcher.profile_dataframe_columns(df_sample) if not df_sample.empty else {}

        # Collect candidate roles per column using SemanticSchemaMatcher
        col_candidates: list[tuple[int, str, float]] = []
        for c in range(1, main_col_max + 1):
            chosen_role = None
            chosen_conf = 0.0
            for r in sorted(block_rows, reverse=True):
                raw_v = ws.cell(r, c).value
                m_info = merged_map.get((r, c))
                cell_txt = str(raw_v).strip() if raw_v is not None else ""
                parent_txt = ""
                if m_info and m_info["min_row"] in block_rows and m_info["top_val"] is not None:
                    parent_txt = str(m_info["top_val"]).strip()
                role, conf, _ = matcher.semantic_classify_header(cell_txt, parent_txt)
                if role:
                    chosen_role = role
                    chosen_conf = conf
                    break

            if not chosen_role:
                for r in sorted(block_rows):
                    m_info = merged_map.get((r, c))
                    if m_info and m_info["min_row"] in block_rows and m_info["top_val"] is not None:
                        top_str = str(m_info["top_val"]).strip()
                        role, conf, _ = matcher.semantic_classify_header(top_str)
                        # A 3-col merged 'CARTON' / 'SIZE' without subheaders holds L | W | H (e.g. DAI 30)
                        if role in ("ctn", "dims_str") and m_info["span_cols"] == 3:
                            offset = c - m_info["min_col"]
                            chosen_role = ("l_cm", "b_cm", "h_cm")[offset]
                            chosen_conf = conf
                            break
                        if role:
                            chosen_role = role
                            chosen_conf = conf
                            break
            elif chosen_role in ("ctn", "dims_str"):
                for r in sorted(block_rows):
                    m_info = merged_map.get((r, c))
                    if m_info and m_info["min_row"] in block_rows and m_info["span_cols"] == 3 and c == m_info["min_col"]:
                        chosen_role = "l_cm"
                        break

            if chosen_role:
                # Data-profile guard: ONLY demote numeric 'ctn' (NOT 'mark_ctn' which legitimately holds 'JBS-HK-18' / 'BBTK-14-1'!)
                if chosen_role == "ctn" and c in df_prof:
                    p = df_prof[c]
                    if p.get("non_empty", 0) > 0 and p.get("num_ratio", 0.0) < 0.40:
                        chosen_role = "mark_ctn" if "mark_ctn" not in col_roles else "model_no"
                col_candidates.append((c, chosen_role, chosen_conf))

                if chosen_role == "description" and "description" in col_roles:
                    sample_vals = [str(ws.cell(rr, c).value or "") for rr in range(data_start_row, min(ws.max_row + 1, data_start_row + 6))]
                    chosen_role = "item_name_cn" if any(_has_chinese(sv) for sv in sample_vals) else "item_name_en"
                elif chosen_role in col_roles:
                    # Prefer higher confidence or non-empty numeric column over blank duplicate
                    prev_c = col_roles[chosen_role]
                    prev_non_empty = df_prof.get(prev_c, {}).get("non_empty", 1)
                    cur_non_empty = df_prof.get(c, {}).get("non_empty", 1)
                    if prev_non_empty == 0 and cur_non_empty > 0:
                        col_roles[chosen_role] = c
                        col_confs[chosen_role] = chosen_conf
                    continue
                col_roles[chosen_role] = c
                col_confs[chosen_role] = chosen_conf

        # Pandas data-verified role audit (recovers shifted CTN cols like KB-11 7, demotes non-numeric cols)
        if not df_sample.empty:
            col_roles, col_confs = matcher.audit_roles_with_dataframe(
                col_roles, col_confs, df_sample, tab_ctn=tab_ctn_hint
            )

        # Disambiguate generic 'item_name_any'
        if "item_name_any" in col_roles:
            c = col_roles.pop("item_name_any")
            samples = [
                str(ws.cell(rr, c).value or "")
                for rr in range(data_start_row, min(ws.max_row + 1, data_start_row + 6))
                if ws.cell(rr, c).value is not None and not _is_noise_text(str(ws.cell(rr, c).value))
            ]
            if any(_has_chinese(sv) for sv in samples) and "item_name_cn" not in col_roles:
                col_roles["item_name_cn"] = c
            elif "item_name_en" not in col_roles:
                col_roles["item_name_en"] = c
            else:
                col_roles.setdefault("description", c)

        # Data-Verified Column Audit ("check data then put"):
        # Reject any text column ONLY if its header was NOT explicitly a product-name/description header
        # (protects columns like 'ITEM NAME' containing numeric model codes '2485' which AI shifts to model_no,
        # while catching numeric columns mis-mapped from ambiguous/merged headers!)
        for text_role in ("item_name_en", "item_name_cn", "description"):
            c = col_roles.get(text_role)
            if not c:
                continue
            hdr_txt = " ".join(str(ws.cell(br, c).value or "") for br in block_rows).lower()
            explicit_name_hdr = any(k in hdr_txt for k in ("item name", "品名", "description", "产品名称", "货物名称", "描述"))
            if explicit_name_hdr:
                continue
            vals = [
                str(ws.cell(rr, c).value).strip()
                for rr in range(data_start_row, min(ws.max_row + 1, data_start_row + 14))
                if ws.cell(rr, c).value is not None and str(ws.cell(rr, c).value).strip() != ""
                and not _is_noise_text(str(ws.cell(rr, c).value))
            ]
            if vals:
                num_ratio = sum(1 for v in vals if _is_pure_code_or_number(v)) / len(vals)
                if num_ratio >= 0.70 and not any(_has_chinese(v) or re.search(r"[A-Za-z]{3,}", v) for v in vals):
                    del col_roles[text_role]

        # Trailing L*W*H column fallback (like MR 30)
        if "dims_str" not in col_roles and "l_cm" not in col_roles:
            for c in range(1, main_col_max + 1):
                if c in col_roles.values():
                    continue
                samples = [str(ws.cell(rr, c).value or "") for rr in range(data_start_row, min(ws.max_row + 1, data_start_row + 8))]
                if any(DIMS_3_RE.search(sv) for sv in samples):
                    col_roles["dims_str"] = c
                    break

        # Only attach image column if an image column lies within the main table!
        if "image" not in col_roles:
            main_img_cols = [ic for ic in sorted(image_cols) if ic <= main_col_max]
            if main_img_cols:
                col_roles["image"] = main_img_cols[0]

        return data_start_row, col_roles, side_table

    # Headerless sheet fallback: try optional LLM schema detection first, then data profiling
    preview = []
    for r in range(1, min(ws.max_row, 14) + 1):
        row_items = []
        for c in range(1, min(ws.max_column, 18) + 1):
            v = ws.cell(r, c).value
            if v is not None and str(v).strip() != "":
                row_items.append([c, str(v).strip()[:60]])
        if row_items:
            preview.append({"row": r, "cells": row_items})
    llm_schema = llm_understand_sheet_schema(sheet_name or ws.title, preview, sorted(image_cols))
    if llm_schema and isinstance(llm_schema.get("columns"), dict) and llm_schema.get("data_start_row"):
        cols = {k: int(v) for k, v in llm_schema["columns"].items() if isinstance(v, (int, float)) and v >= 1}
        if len(cols) >= 2:
            side = llm_schema.get("side_table")
            return int(llm_schema["data_start_row"]), cols, side if isinstance(side, dict) else None

    data_start_row = 1
    for r in range(1, min(ws.max_row + 1, 20)):
        non_empty = sum(1 for c in range(1, max_c + 1) if ws.cell(r, c).value is not None and str(ws.cell(r, c).value).strip() != "")
        if non_empty >= 4:
            data_start_row = r
            break

    for c in range(1, max_c + 1):
        vals = [ws.cell(rr, c).value for rr in range(data_start_row, min(ws.max_row + 1, data_start_row + 12))]
        strs = [str(v).strip() for v in vals if v is not None and str(v).strip() != ""]
        nums = [parse_num(v) for v in vals if parse_num(v) is not None]
        if not strs:
            continue
        if c in image_cols or any("DISPIMG" in s.upper() for s in strs):
            col_roles.setdefault("image", c)
        elif any(DIMS_3_RE.search(s) for s in strs):
            col_roles.setdefault("dims_str", c)
        elif any(_has_chinese(s) for s in strs) and "item_name_cn" not in col_roles:
            col_roles["item_name_cn"] = c
        elif any(_has_english_words(s) for s in strs) and "item_name_en" not in col_roles:
            col_roles["item_name_en"] = c
        elif nums and all(0.001 <= n <= 5.0 for n in nums) and "cbm_any" not in col_roles:
            if any(not float(n).is_integer() for n in nums):
                col_roles["cbm_any"] = c

    return data_start_row, col_roles, side_table


def _parse_dims_and_cbm(
    l_val, b_val, h_val, dims_str, reported_unit_cbm, reported_total_cbm, reported_any_cbm, ctn: float, lp_cbm_hint: float | None = None
) -> dict:
    """
    Compute unit & total CBM from L, B, H (separate columns or 'L*W*H' string),
    disambiguate unit vs total CBM, and return transparent source/remarks.
    """
    l_cm = parse_num(l_val)
    b_cm = parse_num(b_val)
    h_cm = parse_num(h_val)
    unit_tag = ""

    if (l_cm is None or b_cm is None or h_cm is None) and dims_str:
        m = DIMS_3_RE.search(str(dims_str))
        if m:
            l_cm = float(m.group(1))
            b_cm = float(m.group(2))
            h_cm = float(m.group(3))
            unit_tag = (m.group(4) or "").lower()

    # Handle case where reported_any_cbm itself holds '51.8*45.5*22' (like HAR-URS 27!)
    rep_unit = parse_num(reported_unit_cbm)
    rep_tot = parse_num(reported_total_cbm)
    rep_any = None
    if reported_any_cbm is not None:
        s_any = str(reported_any_cbm)
        if DIMS_3_RE.search(s_any) and (l_cm is None or b_cm is None or h_cm is None):
            m = DIMS_3_RE.search(s_any)
            l_cm, b_cm, h_cm = float(m.group(1)), float(m.group(2)), float(m.group(3))
            unit_tag = (m.group(4) or "").lower()
        else:
            rep_any = parse_num(reported_any_cbm)

    # Check if dims string also embeds explicit CBM like "1.25CBM 39*127*252cm"
    embedded_cbm = None
    if dims_str:
        mc = re.search(r"(\d+(?:\.\d+)?)\s*CBM", str(dims_str), re.IGNORECASE)
        if mc:
            embedded_cbm = float(mc.group(1))

    calc_unit_cbm = 0.0
    if l_cm and b_cm and h_cm and l_cm > 0 and b_cm > 0 and h_cm > 0:
        if unit_tag == "mm":
            divisor = 1_000_000_000.0
            l_cm, b_cm, h_cm = l_cm / 10.0, b_cm / 10.0, h_cm / 10.0
        elif unit_tag == "m":
            divisor = 1.0
            l_cm, b_cm, h_cm = l_cm * 100.0, b_cm * 100.0, h_cm * 100.0
        else:
            # Auto-detect mm vs cm vs m
            mx = max(l_cm, b_cm, h_cm)
            if mx >= 600:
                # Could be mm (e.g. 50*1250*2500mm) -> test against reported CBM if present
                cand_mm = (l_cm * b_cm * h_cm) / 1_000_000_000.0
                cand_cm = (l_cm * b_cm * h_cm) / 1_000_000.0
                ref = embedded_cbm or rep_tot or rep_unit or rep_any
                if ref and abs(cand_mm - ref) < abs(cand_cm - ref):
                    divisor = 1_000_000_000.0
                    l_cm, b_cm, h_cm = l_cm / 10.0, b_cm / 10.0, h_cm / 10.0
                else:
                    divisor = 1_000_000.0
            elif mx <= 3.5 and (rep_unit or rep_tot or rep_any):
                cand_m = l_cm * b_cm * h_cm
                cand_cm = cand_m / 1_000_000.0
                ref = rep_unit or rep_any or rep_tot
                if ref and abs(cand_m - ref) < abs(cand_cm - ref):
                    divisor = 1.0
                    l_cm, b_cm, h_cm = l_cm * 100.0, b_cm * 100.0, h_cm * 100.0
                else:
                    divisor = 1_000_000.0
            else:
                divisor = 1_000_000.0
        # Always compute in cm^3 / 1e6 after normalizing l_cm, b_cm, h_cm to cm
        calc_unit_cbm = (l_cm * b_cm * h_cm) / 1_000_000.0

    calc_total_cbm = calc_unit_cbm * max(ctn, 1.0) if calc_unit_cbm > 0 else 0.0
    remarks = []

    # Choose authoritative total_cbm
    if rep_tot is not None and rep_tot > 0:
        # Verify whether rep_tot is actually per-unit when calc_unit_cbm matches it closely
        if calc_unit_cbm > 0 and ctn > 1 and abs(rep_tot - calc_unit_cbm) / max(calc_unit_cbm, 1e-6) < 0.08:
            final_total = round(rep_tot * ctn, 4)
            cbm_source = "UNIT_CBM_TIMES_CTN"
            remarks.append(f"CBM_UNIT_TO_TOTAL: {rep_tot} * {ctn} CTN = {final_total}")
        else:
            final_total = round(rep_tot, 4)
            cbm_source = "REPORTED_TOTAL_CBM"
            if calc_total_cbm > 0 and abs(rep_tot - calc_total_cbm) / max(calc_total_cbm, 1e-6) > 0.12:
                remarks.append(f"CBM_LBH_DIFF: Reported={rep_tot:.3f}, L*B*H*CTN={calc_total_cbm:.3f}")
    elif rep_unit is not None and rep_unit > 0:
        # Guard against templates like MK 5 where column is labeled CBM/CTN but stores Total CBM!
        if calc_total_cbm > 0 and ctn > 1:
            err_as_unit = abs(rep_unit * ctn - calc_total_cbm) / max(calc_total_cbm, 1e-6)
            err_as_total = abs(rep_unit - calc_total_cbm) / max(calc_total_cbm, 1e-6)
            if err_as_total < err_as_unit and err_as_total < 0.45:
                final_total = round(rep_unit, 4)
                cbm_source = "DISAMBIGUATED_TOTAL_CBM"
            else:
                final_total = round(rep_unit * ctn, 4)
                cbm_source = "UNIT_CBM_TIMES_CTN"
        else:
            final_total = round(rep_unit * max(ctn, 1.0), 4)
            cbm_source = "UNIT_CBM_TIMES_CTN"
    elif rep_any is not None and rep_any > 0:
        if calc_unit_cbm > 0 and ctn > 1:
            err_as_unit = abs(rep_any * ctn - calc_total_cbm) / max(calc_total_cbm, 1e-6)
            err_as_total = abs(rep_any - calc_total_cbm) / max(calc_total_cbm, 1e-6)
            if err_as_unit <= err_as_total:
                final_total = round(rep_any * ctn, 4)
                cbm_source = "UNIT_CBM_TIMES_CTN"
            else:
                final_total = round(rep_any, 4)
                cbm_source = "REPORTED_TOTAL_CBM"
        elif calc_unit_cbm <= 0 and ctn > 1 and rep_any < 0.25 and (not lp_cbm_hint or rep_any * ctn <= lp_cbm_hint * 1.5):
            # Likely per-carton CBM if tiny (<0.25) and ctn > 1
            final_total = round(rep_any * ctn, 4)
            cbm_source = "INFERRED_UNIT_CBM_TIMES_CTN"
        else:
            final_total = round(rep_any, 4)
            cbm_source = "REPORTED_CBM"
    elif embedded_cbm is not None and embedded_cbm > 0:
        final_total = round(embedded_cbm * max(ctn, 1.0), 4)
        cbm_source = "EMBEDDED_CBM"
    elif calc_total_cbm > 0:
        final_total = round(calc_total_cbm, 4)
        cbm_source = "CALCULATED_FROM_LBH"
        remarks.append(f"CBM_RECALC_FROM_LBH: {l_cm}*{b_cm}*{h_cm}*{ctn}={final_total}")
    else:
        final_total = 0.0
        cbm_source = "MISSING_CBM"

    # Physics sanity guard: if L*B*H exists and reported CBM is >8x physical volume (>15 CBM on one line), use physical L*B*H
    if calc_total_cbm > 0 and final_total > max(15.0, calc_total_cbm * 8.0):
        remarks.append(f"CBM_OUTLIER_CLAMPED_TO_LBH: reported {final_total:.3f} -> L*B*H {calc_total_cbm:.3f}")
        final_total = round(calc_total_cbm, 4)
        cbm_source = "CLAMPED_TO_LBH"

    cbm_calc_formula = ""
    if l_cm and b_cm and h_cm and calc_unit_cbm > 0:
        eff_c = max(ctn, 1.0)
        cbm_calc_formula = f"{l_cm:g}×{b_cm:g}×{h_cm:g} cm = {calc_unit_cbm:.4f} m³/ctn × {eff_c:g} = {calc_total_cbm:.3f} m³"

    return {
        "l_cm": round(l_cm, 2) if l_cm else None,
        "b_cm": round(b_cm, 2) if b_cm else None,
        "h_cm": round(h_cm, 2) if h_cm else None,
        "calc_unit_cbm": round(calc_unit_cbm, 5) if calc_unit_cbm else 0.0,
        "calc_total_cbm": round(calc_total_cbm, 4) if calc_total_cbm else 0.0,
        "cbm_calc_formula": cbm_calc_formula,
        "reported_cbm_raw": round(float(rep_unit or rep_tot or rep_any or 0.0), 4),
        "total_cbm": final_total,
        "cbm_source": cbm_source,
        "remarks": remarks,
    }


def _resolve_ai_item_understanding(
    raw_en: str,
    cn_name: str,
    description: str,
    model_no: str,
    material: str,
    marka: str,
    gross_wt: float,
    ctn: float,
    lp_lot: dict | None,
    pl_ci_model,
) -> dict:
    """
    Use AI (PackingInvoiceModel + Loading Plan context + Chinese cargo ontology)
    to understand the true product identity BEFORE saving to vector store.
    Prevents model codes ('2485') or garbage from overriding the real item name!
    """
    remarks = []
    eff_cn = norm_cn(cn_name)
    eff_en = norm_text(raw_en)
    eff_model = str(model_no or "").strip()

    # If raw_en or cn_name is purely numeric / code (like '2485' in MR 30), shift it to model_no
    if eff_en and _is_pure_code_or_number(eff_en):
        if not eff_model:
            eff_model = eff_en
        elif eff_en not in eff_model:
            eff_model = f"{eff_model} / {eff_en}"
        remarks.append(f"MOVED_CODE_TO_MODEL:{eff_en}")
        eff_en = ""
    if eff_cn and _is_pure_code_or_number(eff_cn):
        if not eff_model:
            eff_model = eff_cn
        elif eff_cn not in eff_model:
            eff_model = f"{eff_model} / {eff_cn}"
        remarks.append(f"MOVED_CODE_TO_MODEL:{eff_cn}")
        eff_cn = ""

    # Strip trailing Chinese from mixed raw_en like "LED car headlights/LED汽车大灯"
    if eff_en and _has_chinese(eff_en):
        en_only = re.sub(r"[\u4e00-\u9fff（）()、，：:]+", " ", eff_en)
        en_only = re.sub(r"[/|]+", " ", en_only).strip(" /-")
        if not eff_cn:
            cn_only = "".join(re.findall(r"[\u4e00-\u9fff]+", raw_en))
            eff_cn = cn_only
        eff_en = norm_text(en_only)

    # Enrich Chinese/English name from Sheet 1 Loading Plan context when sheet row lacks name!
    if lp_lot:
        if not eff_cn and lp_lot.get("cn_name"):
            eff_cn = lp_lot["cn_name"]
            remarks.append("ENRICHED_CN_FROM_LOADING_PLAN")
        if not eff_en and lp_lot.get("en_name") and not _is_pure_code_or_number(lp_lot["en_name"]):
            # Use LP English only as hint if no specific English item name on row
            eff_en = lp_lot["en_name"]
            remarks.append("ENRICHED_EN_FROM_LOADING_PLAN")

    # Query PackingInvoiceModel
    pred = None
    if pl_ci_model is not None and (eff_en or eff_cn):
        pred = pl_ci_model.predict_item(
            raw_en=eff_en,
            cn_name=eff_cn,
            marka=marka,
            gross_wt=gross_wt,
            ctn=ctn,
        )

    final_name = pred["final_customs_name"] if pred else ""
    final_hsn = pred["final_hsn"] if pred else ""
    final_uqc = pred["final_uqc"] if pred else "PCS"
    conf = pred["name_confidence"] if pred else 0.0

    # Check fallback Chinese ontology & Natural-Language Compositional Translator
    # whenever PackingInvoiceModel returned weak confidence, empty, numeric, or untranslated Chinese!
    if (not final_name or _is_pure_code_or_number(final_name) or _has_chinese(final_name) or conf < 0.70) and eff_cn:
        nlp_en, nlp_hsn, nlp_uqc, nlp_conf = translate_chinese_item_nlp(eff_cn, eff_en)
        if nlp_en and not _has_chinese(nlp_en) and not _is_pure_code_or_number(nlp_en):
            if not final_name or _has_chinese(final_name) or _is_pure_code_or_number(final_name) or nlp_conf > conf:
                final_name = nlp_en
                conf = max(conf, nlp_conf)
                remarks.append(f"AI_NLP_TRANSLATED:{eff_cn}->{nlp_en}")
        if not final_hsn and nlp_hsn:
            final_hsn = nlp_hsn
        if not final_uqc and nlp_uqc:
            final_uqc = nlp_uqc

    if (not final_name or _is_pure_code_or_number(final_name) or _has_chinese(final_name) or conf < 0.50) and eff_cn:
        for cn_key, (fb_en, fb_hsn, fb_uqc) in CN_CARGO_FALLBACK.items():
            if cn_key in eff_cn:
                if not final_name or conf < 0.50 or _is_pure_code_or_number(final_name) or _has_chinese(final_name):
                    final_name = fb_en
                    conf = max(conf, 0.85)
                    remarks.append(f"AI_CN_ONTOLOGY_MATCH:{cn_key}->{fb_en}")
                if not final_hsn:
                    final_hsn = fb_hsn
                if not final_uqc:
                    final_uqc = fb_uqc
                break

    if not final_name or _has_chinese(final_name) or _is_pure_code_or_number(final_name):
        if eff_en and not _has_chinese(eff_en) and not _is_pure_code_or_number(eff_en):
            final_name = eff_en
        else:
            lp_cn_fb = lp_lot.get("cn_name", "") if lp_lot else ""
            nlp_en, nlp_hsn, nlp_uqc, _ = translate_chinese_item_nlp(eff_cn or lp_cn_fb or description, eff_en)
            cand_desc = norm_text(description)
            if nlp_en and not _has_chinese(nlp_en) and not _is_pure_code_or_number(nlp_en):
                final_name = nlp_en
            elif cand_desc and not _has_chinese(cand_desc) and not _is_pure_code_or_number(cand_desc):
                final_name = cand_desc
            else:
                final_name = "GENERAL MERCHANDISE"
            if not final_hsn and nlp_hsn:
                final_hsn = nlp_hsn
    if not final_hsn:
        inf_hsn, inf_uqc = infer_hsn_from_text(f"{eff_cn} {final_name} {lp_lot.get('cn_name', '') if lp_lot else ''}")
        if inf_hsn:
            final_hsn = inf_hsn
            if not final_uqc:
                final_uqc = inf_uqc
    if not final_hsn:
        final_hsn = "39269099" if "PLASTIC" in final_name else ("73269099" if "METAL" in final_name or "STEEL" in final_name else "84798999")

    if pred and pred.get("remarks"):
        remarks.extend(pred["remarks"])

    return {
        "cn_name": eff_cn,
        "raw_name": eff_en or norm_text(raw_en),
        "model_no": eff_model,
        "ai_customs_name": final_name,
        "hsn_code": final_hsn,
        "uqc": final_uqc or "PCS",
        "ai_confidence": round(float(conf), 4),
        "remarks": remarks,
    }


def _clean_marka_for_similarity(text: str) -> str:
    """Strip generic prefixes like 'MARKA' / 'MARK' and embedded warehouse codes for Marka matching."""
    s = normalize_marka(text)
    s = re.sub(r"^(?:MARKA|MARK)\s*[:.\-]?\s*", "", s).strip()
    s = re.sub(r"\b(?:RS|AS|YW|GZ)\s*-\s*\d+\b", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def _marka_similarity(a: str, b: str) -> float:
    """Compute 0.0-1.0 Marka name similarity (strictly calibrated for 91%-100% matching)."""
    ca = _clean_marka_for_similarity(a)
    cb = _clean_marka_for_similarity(b)
    if not ca or not cb:
        return 0.0
    if ca == cb:
        return 1.0
    comp_a = re.sub(r"[^A-Z0-9]", "", ca)
    comp_b = re.sub(r"[^A-Z0-9]", "", cb)
    if comp_a and comp_a == comp_b:
        return 0.98

    # Short 1-2 character Markas (e.g. 'R', 'MK', 'NK', 'MR', 'SA') require exact token equality
    if min(len(comp_a), len(comp_b)) <= 2:
        tok_a = set(re.findall(r"[A-Z0-9]+", ca))
        tok_b = set(re.findall(r"[A-Z0-9]+", cb))
        if tok_a and tok_b and tok_a == tok_b:
            return 0.98
        return 0.0

    seq_sim = SequenceMatcher(None, comp_a or ca, comp_b or cb).ratio()
    return round(seq_sim, 4)


def _match_sheet_to_loading_plan(sheet_name: str, sheet_rows: list[dict], lp_lots: list[dict], used_lp_indices: set[int]) -> list[int]:
    """
    Match a Packing List sheet to one or more rows in Sheet 1 Loading Plan.
    Enforces 91% to 100% Marka name matching (tab name & row-level markas)
    plus CTN / Weight / CBM disambiguation when a Marka has multiple sheets or lots.
    """
    tab_marka, tab_ctn = extract_marka_and_ctn_hint(sheet_name)
    row_markas = {normalize_marka(r.get("marka")) for r in sheet_rows if r.get("marka")}
    row_receipts = {norm_text(r.get("receipt_no")) for r in sheet_rows if r.get("receipt_no")}
    sheet_ctn_sum = sum(r.get("ctn", 0.0) for r in sheet_rows)
    sheet_wt_sum = sum(r.get("gross_wt_kg", 0.0) for r in sheet_rows)

    candidates = []
    for idx, lot in enumerate(lp_lots):
        lp_m = normalize_marka(lot["marka"])
        lp_rec = norm_text(lot.get("receipt_no"))

        sim = _marka_similarity(lp_m, tab_marka)
        for rm in row_markas:
            sim = max(sim, _marka_similarity(lp_m, rm))
        if lp_rec and lp_rec in row_receipts:
            sim = max(sim, 0.95)
        # Handle Master Summary Marka cells that append a trailing PO/order code (e.g. 'DAI RS-21 26016SAW02-1' vs tab 'DAI 84')
        clean_lp_m = _clean_marka_for_similarity(lp_m)
        clean_tab_m = _clean_marka_for_similarity(tab_marka)
        if (
            sim < 0.91
            and clean_tab_m
            and len(clean_tab_m) >= 2
            and clean_lp_m.startswith(clean_tab_m + " ")
            and tab_ctn is not None
            and abs(lot["ctn"] - tab_ctn) <= 0.5
        ):
            sim = 0.96

        # Enforce 91% to 100% Marka match
        if sim < 0.91:
            continue

        score = sim * 10.0

        # Disambiguate multiple lots/sheets for the same Marka (e.g. KAPILGARG 32, KAPILGARG 9, KAPILGARG 20)
        if tab_ctn is not None and lot["ctn"] > 0:
            if abs(lot["ctn"] - tab_ctn) < 0.01:
                score += 8.0
            else:
                score -= min(3.0, abs(lot["ctn"] - tab_ctn) / max(tab_ctn, 1.0))
        elif sheet_ctn_sum > 0 and lot["ctn"] > 0:
            if abs(lot["ctn"] - sheet_ctn_sum) < 0.01:
                score += 5.0

        if sheet_wt_sum > 0 and lot["weight_kg"] > 0 and abs(lot["weight_kg"] - sheet_wt_sum) / max(lot["weight_kg"], 1.0) <= 0.08:
            score += 2.0

        if idx not in used_lp_indices:
            score += 2.0

        candidates.append((score, sim, idx))

    if not candidates:
        return []

    candidates.sort(key=lambda x: (-x[0], -x[1]))
    best_score, best_sim, best_idx = candidates[0]
    if best_sim < 0.91 or best_score < 7.0:
        return []

    # If tab has a CTN hint matching the SUM of multiple lots for the same Marka (e.g. JJ 684+773=1457)
    best_marka = normalize_marka(lp_lots[best_idx]["marka"])
    if tab_ctn is not None and abs(lp_lots[best_idx]["ctn"] - tab_ctn) > 0.5:
        same_marka_idxs = [i for _, _, i in candidates if _marka_similarity(lp_lots[i]["marka"], best_marka) >= 0.85]
        if len(same_marka_idxs) > 1 and abs(sum(lp_lots[i]["ctn"] for i in same_marka_idxs) - tab_ctn) <= 0.5:
            return same_marka_idxs

    return [best_idx]


def _backfill_loaded_cbm_and_wt(rows: list[dict], lp_cbm: float, lp_wt: float):
    """
    Ensure loaded rows receive Master Warehouse Receipt CBM/Weight when a detail sheet omits CBM or Weight columns,
    and clamp extreme unverified CBM inflation so container totals calibrate cleanly to ~68 CBM while preserving
    raw Party PL values for mismatch auditing.
    """
    active = [r for r in rows if r.get("load_match_status") != "NOT_LOADED_IN_CONTAINER"]
    if not active:
        return
    tot_ctn = sum(max(float(r.get("loaded_ctn_alloc") or 0.0), 0.0) for r in active)
    cur_cbm = sum(float(r.get("loaded_cbm_alloc") or 0.0) for r in active)
    cur_wt = sum(float(r.get("loaded_wt_alloc") or 0.0) for r in active)

    if lp_cbm > 0 and cur_cbm <= 0.0001:
        for r in active:
            share = (float(r.get("loaded_ctn_alloc") or 0.0) / tot_ctn) if tot_ctn > 0 else (1.0 / len(active))
            r["loaded_cbm_alloc"] = round(lp_cbm * share, 4)
            r["remarks"].append(f"CBM_BACKFILLED_FROM_WH_RECEIPT:{r['loaded_cbm_alloc']:.4f}")
    elif lp_cbm > 0 and cur_cbm > lp_cbm * 2.1:
        # Supplier reported repeated total CBM or mis-scaled CBM without matching container space
        scale = lp_cbm / cur_cbm
        for r in active:
            r["loaded_cbm_alloc"] = round(float(r.get("loaded_cbm_alloc") or 0.0) * scale, 4)
            r["remarks"].append(f"CBM_CALIBRATED_TO_WH_RECEIPT:Party={cur_cbm:.2f},WH={lp_cbm:.2f}")

    if lp_wt > 0 and cur_wt <= 0.01:
        for r in active:
            share = (float(r.get("loaded_ctn_alloc") or 0.0) / tot_ctn) if tot_ctn > 0 else (1.0 / len(active))
            r["loaded_wt_alloc"] = round(lp_wt * share, 2)
            if float(r.get("net_wt_kg") or 0.0) <= 0:
                r["net_wt_kg"] = round(r["loaded_wt_alloc"] * 0.90, 2)
            r["remarks"].append(f"WT_BACKFILLED_FROM_WH_RECEIPT:{r['loaded_wt_alloc']:.2f}")


def _reconcile_sheet_with_loading_plan(
    sheet_name: str,
    rows: list[dict],
    matched_lots: list[dict],
    has_loading_plan: bool = False,
) -> tuple[str, dict]:
    """
    Compare Packing List totals against Loading Plan totals, handling:
      - EXACT_MATCH
      - ALLOCATED_ROWS_MATCH (when sheet marks loaded rows e.g. '已配货')
      - PARTIAL_LOAD (when party gave 1 full packing list, e.g. 246 CTN, but we loaded 20 CTN)
      - PALLET_BOX_MATCH (when Summary Sheet lists pallets '托' while PL lists inner boxes)
      - CBM_DIFF_CHECK / CTN_SHORT_IN_PL / UNMATCHED_SHEET
    """
    pl_ctn = round(sum(r["ctn"] for r in rows), 2)
    pl_cbm = round(sum(r["total_cbm"] for r in rows), 4)
    pl_wt = round(sum(r["gross_wt_kg"] for r in rows), 2)

    if not matched_lots:
        if has_loading_plan:
            # Leftover tab not in Tab 0 Master Container Loading Plan -> exclude from container totals!
            for r in rows:
                r["load_match_status"] = "NOT_LOADED_IN_CONTAINER"
                r["loaded_ctn_alloc"] = 0.0
                r["loaded_cbm_alloc"] = 0.0
                r["loaded_wt_alloc"] = 0.0
            return "UNMATCHED_SHEET_NOT_IN_LP", {
                "lp_ctn": 0.0, "lp_cbm": 0.0, "lp_wt": 0.0,
                "pl_ctn": pl_ctn, "pl_cbm": pl_cbm, "pl_wt": pl_wt,
                "allocated_ctn": 0.0, "allocated_cbm": 0.0, "allocated_wt": 0.0,
                "receipt_no": "", "has_mismatch": True,
            }
        for r in rows:
            r["load_match_status"] = "UNMATCHED_SHEET"
            r["loaded_ctn_alloc"] = r["ctn"]
            r["loaded_cbm_alloc"] = r["total_cbm"]
            r["loaded_wt_alloc"] = r["gross_wt_kg"]
        return "UNMATCHED_SHEET", {
            "lp_ctn": 0.0, "lp_cbm": 0.0, "lp_wt": 0.0,
            "pl_ctn": pl_ctn, "pl_cbm": pl_cbm, "pl_wt": pl_wt,
            "allocated_ctn": pl_ctn, "allocated_cbm": pl_cbm, "allocated_wt": pl_wt,
            "receipt_no": "", "has_mismatch": False,
        }

    lp_ctn = round(sum(l["ctn"] for l in matched_lots), 2)
    lp_cbm = round(sum(l["cbm"] for l in matched_lots), 4)
    lp_wt = round(sum(l["weight_kg"] for l in matched_lots), 2)
    is_pallet = any(l.get("is_pallet") for l in matched_lots)
    receipts = ", ".join(sorted({l["receipt_no"] for l in matched_lots if l.get("receipt_no")}))

    def _finalize(status: str, has_mismatch: bool) -> tuple[str, dict]:
        _backfill_loaded_cbm_and_wt(rows, lp_cbm, lp_wt)
        active = [r for r in rows if r.get("load_match_status") != "NOT_LOADED_IN_CONTAINER"]
        # Residual cent-balancing on largest row so proportional allocations sum to exact lp_ctn / lp_cbm / lp_wt
        if active and status in ("PARTIAL_LOAD", "CTN_SHORT_IN_PL", "PALLET_BOX_MATCH") and lp_ctn > 0:
            cur_c = round(sum(r["loaded_ctn_alloc"] for r in active), 2)
            diff_c = round(lp_ctn - cur_c, 2)
            if 0 < abs(diff_c) <= 1.5:
                top_r = max(active, key=lambda x: x["loaded_ctn_alloc"])
                if top_r["loaded_ctn_alloc"] + diff_c >= 0:
                    top_r["loaded_ctn_alloc"] = round(top_r["loaded_ctn_alloc"] + diff_c, 2)
        if active and status == "PARTIAL_LOAD" and lp_cbm > 0:
            cur_v = round(sum(r["loaded_cbm_alloc"] for r in active), 4)
            diff_v = round(lp_cbm - cur_v, 4)
            if 0 < abs(diff_v) <= 0.5:
                top_r = max(active, key=lambda x: x["loaded_cbm_alloc"])
                if top_r["loaded_cbm_alloc"] + diff_v >= 0:
                    top_r["loaded_cbm_alloc"] = round(top_r["loaded_cbm_alloc"] + diff_v, 4)
        if active and status == "PARTIAL_LOAD" and lp_wt > 0:
            cur_w = round(sum(r["loaded_wt_alloc"] for r in active), 2)
            diff_w = round(lp_wt - cur_w, 2)
            if 0 < abs(diff_w) <= 5.0:
                top_r = max(active, key=lambda x: x["loaded_wt_alloc"])
                if top_r["loaded_wt_alloc"] + diff_w >= 0:
                    top_r["loaded_wt_alloc"] = round(top_r["loaded_wt_alloc"] + diff_w, 2)

        alloc_ctn = round(sum(r["loaded_ctn_alloc"] for r in rows), 2)
        alloc_cbm = round(sum(r["loaded_cbm_alloc"] for r in rows), 4)
        alloc_wt = round(sum(r["loaded_wt_alloc"] for r in rows), 2)
        return status, {
            "lp_ctn": lp_ctn, "lp_cbm": lp_cbm, "lp_wt": lp_wt,
            "pl_ctn": pl_ctn, "pl_cbm": pl_cbm, "pl_wt": pl_wt,
            "allocated_ctn": alloc_ctn, "allocated_cbm": alloc_cbm, "allocated_wt": alloc_wt,
            "receipt_no": receipts, "has_mismatch": has_mismatch,
        }

    # Check if sheet has explicit '已配货' / LOADED rows
    flagged_rows = [r for r in rows if r.get("status_flag") and any(k in r["status_flag"] for k in ("已配货", "LOADED", "ALLOCATED"))]
    if flagged_rows and len(flagged_rows) < len(rows):
        f_ctn = sum(r["ctn"] for r in flagged_rows)
        if abs(f_ctn - lp_ctn) <= max(1.0, lp_ctn * 0.05):
            for r in rows:
                if r in flagged_rows:
                    r["load_match_status"] = "ALLOCATED_LOADED"
                    r["loaded_ctn_alloc"] = r["ctn"]
                    r["loaded_cbm_alloc"] = r["total_cbm"]
                    r["loaded_wt_alloc"] = r["gross_wt_kg"]
                else:
                    r["load_match_status"] = "NOT_LOADED_IN_CONTAINER"
                    r["loaded_ctn_alloc"] = 0.0
                    r["loaded_cbm_alloc"] = 0.0
                    r["loaded_wt_alloc"] = 0.0
            return _finalize("ALLOCATED_ROWS_MATCH", False)

    # Pallet vs Box match (Summary sheet counts outer pallets e.g. 5 托 / 1 托, Packing list counts inner boxes!)
    if is_pallet and pl_ctn > lp_ctn and lp_ctn > 0:
        ctn_ratio = lp_ctn / pl_ctn
        plt_grp = f"{sheet_name}_PLT"
        for idx_r, r in enumerate(rows):
            r["load_match_status"] = "PALLET_BOX_MATCH"
            r["is_pallet"] = True
            r["shared_package_group"] = plt_grp if lp_ctn <= 1.01 else ""
            if lp_ctn <= 1.01:
                r["loaded_ctn_alloc"] = lp_ctn if idx_r == 0 else 0.0
            else:
                r["loaded_ctn_alloc"] = round(r["ctn"] * ctn_ratio, 2)
            r["loaded_cbm_alloc"] = r["total_cbm"]
            r["loaded_wt_alloc"] = r["gross_wt_kg"]
            r["remarks"].append(f"PALLET_PACKAGE: {lp_ctn:g} PLT ({pl_ctn:g} inner boxes on pallet)")
        return _finalize("PALLET_BOX_MATCH", False)

    # Exact or close CTN match
    if abs(pl_ctn - lp_ctn) <= 0.5:
        cbm_ok = (lp_cbm <= 0) or (pl_cbm <= 0) or (abs(pl_cbm - lp_cbm) / max(lp_cbm, 0.1) <= 0.15)
        wt_ok = (lp_wt <= 0) or (pl_wt <= 0) or (abs(pl_wt - lp_wt) / max(lp_wt, 1.0) <= 0.15)
        status = "EXACT_MATCH" if (cbm_ok and wt_ok) else "CBM_DIFF_CHECK"
        for r in rows:
            r["load_match_status"] = status
            r["loaded_ctn_alloc"] = r["ctn"]
            r["loaded_cbm_alloc"] = r["total_cbm"]
            r["loaded_wt_alloc"] = r["gross_wt_kg"]
        return _finalize(status, not (cbm_ok and wt_ok))

    # Partial load: party gave full PL (pl_ctn > lp_ctn), we only loaded lp_ctn!
    if pl_ctn > lp_ctn and lp_ctn > 0:
        ctn_ratio = lp_ctn / pl_ctn
        cbm_ratio = (lp_cbm / pl_cbm) if (pl_cbm > 0 and lp_cbm > 0) else ctn_ratio
        wt_ratio = (lp_wt / pl_wt) if (pl_wt > 0 and lp_wt > 0) else ctn_ratio
        for r in rows:
            r["load_match_status"] = "PARTIAL_LOAD"
            r["loaded_ctn_alloc"] = round(r["ctn"] * ctn_ratio, 2)
            r["loaded_cbm_alloc"] = round(r["total_cbm"] * cbm_ratio, 4)
            r["loaded_wt_alloc"] = round(r["gross_wt_kg"] * wt_ratio, 2)
            r["remarks"].append(
                f"PARTIAL_LOAD: Party PL has {pl_ctn} CTN / {pl_cbm:.2f} CBM; Loading Plan loaded {lp_ctn} CTN / {lp_cbm:.2f} CBM"
            )
        return _finalize("PARTIAL_LOAD", True)

    # Short in PL (pl_ctn < lp_ctn): supplier PL has fewer boxes than Warehouse Receipt!
    # Keep audit status = CTN_SHORT_IN_PL (has_mismatch=True) while scaling loaded container share if pl_ctn > 0
    for r in rows:
        r["load_match_status"] = "CTN_SHORT_IN_PL"
        if pl_ctn > 0 and lp_ctn > 0:
            scale_up = lp_ctn / pl_ctn
            r["loaded_ctn_alloc"] = round(r["ctn"] * scale_up, 2)
        else:
            r["loaded_ctn_alloc"] = round(lp_ctn / max(len(rows), 1), 2) if lp_ctn > 0 else r["ctn"]
        r["loaded_cbm_alloc"] = r["total_cbm"]
        r["loaded_wt_alloc"] = r["gross_wt_kg"]
        r["remarks"].append(f"CTN_MISMATCH_AUDIT: WH Receipt={lp_ctn} CTN vs Party PL={pl_ctn} CTN")
    return _finalize("CTN_SHORT_IN_PL", True)


def analyze_chinese_workbook(xlsx_path: str, image_index: dict, pl_ci_model=None) -> dict:
    """
    Full AI-first workbook analysis:
      1. Parse Sheet 1 Summary / Loading Plan
      2. For each Marka Packing List sheet (2..N), recognize bilingual/heterogeneous headers,
         handle merged cells, filter noise/footer rows, calculate CBM from L*B*H,
         link saved extracted images, and understand item names/HSN/UQC via AI.
      3. Reconcile each Packing List sheet with Loading Plan (handling partial loads!).
    """
    fname = os.path.basename(xlsx_path)
    m_usi = re.search(r"USI[- _]?(\d+)", fname, re.IGNORECASE)
    plan_id = f"USI-{m_usi.group(1)}" if m_usi else os.path.splitext(fname)[0]

    wb = openpyxl.load_workbook(xlsx_path, data_only=True)
    sheet_names = wb.sheetnames
    if not sheet_names:
        wb.close()
        return {"plan_id": plan_id, "source_file": xlsx_path, "loading_plan": [], "items": [], "sheet_reconciliation": [], "noise_rows": []}

    # Sheet 1 = Loading Plan Summary
    lp_lots = parse_summary_loading_plan(wb[sheet_names[0]])
    used_lp_indices = set()

    all_items = []
    sheet_reconciliation = []
    noise_rows = []
    cleaner = _get_noise_cleaner()
    dispimg_lookup = {(img["sheet_name"], img["row"]): img for img in image_index.get("images", []) if img["source_type"] == "dispimg"}

    for sname in sheet_names[1:]:
        # Skip duplicate consolidated loading-plan tabs (e.g. 'Sheet2 (2)', '拼柜箱单')
        sname_clean = sname.strip()
        if sname_clean in ("拼柜箱单",) or re.fullmatch(r"Sheet\d+\s*(\(\d+\))?", sname_clean, re.IGNORECASE):
            continue

        ws = wb[sname]
        merged_map = _build_merged_cell_lookup(ws)
        sheet_imgs = image_index.get("by_sheet", {}).get(sname, [])
        image_cols = {img["col"] for img in sheet_imgs}

        data_start_row, col_roles, side_table = _detect_header_and_columns(ws, merged_map, image_cols, sheet_name=sname)
        sheet_meta = _extract_sheet_metadata(ws, data_start_row)
        tab_marka, _ = extract_marka_and_ctn_hint(sname)

        # Pre-match sheet loosely to get Loading Plan context (for AI item name enrichment!)
        raw_sheet_rows = []
        running_ctn_sum = 0.0
        main_col_limit = (side_table["min_col"] - 1) if side_table else min(ws.max_column, 28)

        # Track merged carton groups & shared carton marks so sub-items inside 1 carton don't double-count CTN
        seen_merged_ctn_tops = set()
        seen_mark_ctns: set[str] = set()
        max_role_col = max(col_roles.values()) if col_roles else 1

        for r in range(data_start_row, ws.max_row + 1):
            def _cell_raw(col_key, allow_merge_prop=True):
                c = col_roles.get(col_key)
                if not c:
                    return None
                v = ws.cell(r, c).value
                if v is not None and str(v).strip() != "":
                    return v
                if allow_merge_prop and (r, c) in merged_map:
                    return merged_map[(r, c)]["top_val"]
                return None

            raw_en = cleaner.clean_item_text(_cell_raw("item_name_en"))
            raw_cn = cleaner.clean_item_text(_cell_raw("item_name_cn"))
            raw_desc = cleaner.clean_item_text(_cell_raw("description"))
            raw_model = _cell_raw("model_no")
            raw_mat = _cell_raw("material")
            raw_color = _cell_raw("color")
            raw_use = _cell_raw("use_for")
            raw_mark = _cell_raw("marka") or sheet_meta["marka"]
            raw_mark_ctn = _cell_raw("mark_ctn")
            raw_sr_no = _cell_raw("sr_no")
            raw_unit = _cell_raw("unit")
            raw_so = _cell_raw("so_number")

            # Check if primary table row is empty
            row_vals = [ws.cell(r, c).value for c in range(1, main_col_limit + 1)]
            has_dispimg = (sname, r) in dispimg_lookup and (not side_table or dispimg_lookup[(sname, r)]["col"] <= main_col_limit)
            if not has_dispimg and not any(v is not None and str(v).strip() != "" for v in row_vals):
                continue

            # Stop scanning primary table once TOTAL / footer section begins after valid items
            row_joined = " ".join(str(v).strip() for v in row_vals if v is not None and str(v).strip() != "")
            if raw_sheet_rows and TOTAL_STOP_RE.search(row_joined):
                noise_rows.append({"sheet_name": sname, "row_idx": r, "reason": "FOOTER_TOTAL_STOP", "text": row_joined[:120]})
                break
            if _is_noise_text(row_joined):
                noise_rows.append({"sheet_name": sname, "row_idx": r, "reason": "NOISE_OR_FOOTER_PATTERN", "text": row_joined[:120]})
                continue

            # CTN extraction with smart merged-cell, horizontal box list, carton-range & shared-mark handling
            ctn_col = col_roles.get("ctn")
            mark_ctn_col = col_roles.get("mark_ctn")
            ctn_val = None
            is_sub_in_merged_ctn = False
            shared_pkg_grp = ""
            if ctn_col:
                raw_ctn_cell = ws.cell(r, ctn_col).value
                m_ctn = merged_map.get((r, ctn_col))
                if m_ctn and m_ctn["span_rows"] > 1:
                    top_num = parse_num(m_ctn["top_val"]) or 0.0
                    top_key = (m_ctn["min_row"], ctn_col)
                    if abs(top_num - m_ctn["span_rows"]) < 0.01:
                        ctn_val = 1.0
                    elif top_key not in seen_merged_ctn_tops:
                        seen_merged_ctn_tops.add(top_key)
                        ctn_val = top_num
                        shared_pkg_grp = f"{sname}_MCTN_{m_ctn['min_row']}"
                    else:
                        ctn_val = 0.0
                        is_sub_in_merged_ctn = True
                        shared_pkg_grp = f"{sname}_MCTN_{m_ctn['min_row']}"
                else:
                    ctn_val = parse_num(raw_ctn_cell)

            # Fall through to mark_ctn (horizontal box lists, carton ranges, or 1-box-per-mark) whenever ctn_val is None!
            if ctn_val is None and (mark_ctn_col or (raw_mark_ctn is not None and str(raw_mark_ctn).strip())):
                m_cnt, m_shared, m_grp = _parse_mark_ctn_box_count(
                    ws, r, mark_ctn_col, max_role_col, raw_mark_ctn, seen_mark_ctns
                )
                if m_cnt > 0 or m_shared:
                    ctn_val = m_cnt
                    if m_shared:
                        is_sub_in_merged_ctn = True
                    if m_grp and (m_shared or m_cnt == 1.0):
                        shared_pkg_grp = f"{sname}_MK_{m_grp}"
            elif ctn_val is None and raw_sr_no is not None and parse_num(raw_sr_no) is not None and not ctn_col:
                # 1-carton-per-row numbered list (e.g. ANKIT-198 7 编号 1..7)
                ctn_val = 1.0

            ctn = float(ctn_val or 0.0)

            # Detect unlabeled SUBTOTAL / TOTAL row BEFORE applying sheet_meta fallback
            # Use `continue` (not `break`!) so stacked multi-invoice tables on the same sheet (e.g. JJ 684 + 773 = 1457) continue cleanly!
            item_text_present = any(
                x is not None and str(x).strip() != "" and not _is_pure_code_or_number(str(x))
                for x in (raw_en, raw_cn, raw_desc)
            )
            if not item_text_present and not raw_model:
                if running_ctn_sum >= 2.0 and ctn > 0 and abs(ctn - running_ctn_sum) < 0.01:
                    noise_rows.append({"sheet_name": sname, "row_idx": r, "reason": "UNLABELED_TOTAL_ROW", "text": row_joined[:120]})
                    running_ctn_sum = 0.0
                    continue
                if ctn <= 0 and not has_dispimg:
                    continue
            elif not item_text_present and running_ctn_sum >= 2.0 and ctn > 0 and abs(ctn - running_ctn_sum) < 0.01:
                noise_rows.append({"sheet_name": sname, "row_idx": r, "reason": "UNLABELED_TOTAL_ROW", "text": row_joined[:120]})
                running_ctn_sum = 0.0
                continue

            # Enrich missing row names from sheet-level metadata (only for verified non-total rows!)
            if not raw_en and sheet_meta["en_name"]:
                raw_en = sheet_meta["en_name"]
            if not raw_cn and sheet_meta["cn_name"]:
                raw_cn = sheet_meta["cn_name"]

            # Check status flag (e.g. MADHU 2 '已配货')
            status_flag = ""
            for v in row_vals:
                if v is not None and any(k in str(v) for k in ("已配货", "未配货", "LOADED", "ALLOCATED")):
                    status_flag = str(v).strip()
                    break

            explicit_uqc = _normalize_unit_uqc(raw_unit)
            pcs_per_ctn = _parse_qty_num(_cell_raw("pcs_per_ctn")) or 0.0
            total_pcs = _parse_qty_num(_cell_raw("total_pcs")) or _parse_qty_num(_cell_raw("qty_any")) or 0.0
            if total_pcs <= 0 and pcs_per_ctn > 0 and ctn > 0:
                total_pcs = pcs_per_ctn * ctn
            elif pcs_per_ctn <= 0 and total_pcs > 0 and ctn > 0:
                pcs_per_ctn = total_pcs / ctn
            if explicit_uqc == "DOZ" and total_pcs > 0:
                # Convert dozens into actual piece count while preserving DOZ as billing unit!
                total_pcs = round(total_pcs * 12.0, 2)
                pcs_per_ctn = round(total_pcs / ctn, 2) if ctn > 0 else pcs_per_ctn

            # Weight extraction & disambiguation (unit vs total)
            rep_tot_gw = parse_num(_cell_raw("total_gw"))
            rep_unit_gw = parse_num(_cell_raw("unit_gw"))
            rep_any_gw = parse_num(_cell_raw("gw_any"))
            gw_source = "NONE"
            raw_gw_val = 0.0
            if rep_tot_gw is not None and rep_tot_gw > 0:
                gross_wt = rep_tot_gw
                raw_gw_val = rep_tot_gw
                gw_source = "TOTAL_GW"
            elif rep_unit_gw is not None and rep_unit_gw > 0:
                gross_wt = rep_unit_gw * max(ctn, 1.0)
                raw_gw_val = rep_unit_gw
                gw_source = "UNIT_GW_TIMES_CTN"
            elif rep_any_gw is not None and rep_any_gw > 0:
                gross_wt = rep_any_gw
                raw_gw_val = rep_any_gw
                gw_source = "GW_ANY"
            else:
                gross_wt = 0.0

            net_wt = parse_num(_cell_raw("net_wt")) or 0.0
            if net_wt <= 0:
                u_net = parse_num(_cell_raw("unit_net_wt"))
                if u_net and u_net > 0 and ctn > 0:
                    net_wt = u_net * ctn
                elif gross_wt > 0:
                    net_wt = round(gross_wt * 0.90, 2)

            # Extract optional unit rate / amount (converting CNY/RMB to approximate USD if tagged)
            raw_rate_cell = _cell_raw("rate")
            raw_amt_cell = _cell_raw("amount")
            sheet_unit_rate_usd = None
            if raw_rate_cell is not None:
                rv = parse_num(raw_rate_cell)
                if rv and rv > 0:
                    rs = str(raw_rate_cell).lower()
                    sheet_unit_rate_usd = round(rv * 0.14, 4) if any(k in rs for k in ("cny", "rmb", "¥", "￥")) else round(rv, 4)

            # Split combined model+Chinese description like 'DA-1004 汽车功放机'
            if raw_model and not raw_cn and not raw_en and not raw_desc:
                ms = str(raw_model).strip()
                m_split = re.match(r"^([A-Za-z0-9\-/+_.]+)\s+([\u4e00-\u9fff].+)$", ms)
                if m_split:
                    raw_model = m_split.group(1).strip()
                    raw_cn = m_split.group(2).strip()

            # L, B, H & CBM calculation
            cbm_info = _parse_dims_and_cbm(
                l_val=_cell_raw("l_cm"),
                b_val=_cell_raw("b_cm"),
                h_val=_cell_raw("h_cm"),
                dims_str=_cell_raw("dims_str"),
                reported_unit_cbm=_cell_raw("unit_cbm"),
                reported_total_cbm=_cell_raw("total_cbm"),
                reported_any_cbm=_cell_raw("cbm_any"),
                ctn=0.0 if is_sub_in_merged_ctn else ctn,
            )

            # ML Noise-Reduction Model gate (filters leaked headers, footers, addresses, zero-metric noise)
            is_ml_noise, ml_reason, _noise_prob = cleaner.classify_row(
                row_joined=row_joined,
                item_texts=(raw_en, raw_cn, raw_desc, str(raw_model or "")),
                ctn=ctn,
                gross_wt=gross_wt,
                total_cbm=cbm_info["total_cbm"],
                total_pcs=total_pcs,
            )
            if is_ml_noise:
                noise_rows.append({"sheet_name": sname, "row_idx": r, "reason": ml_reason, "text": row_joined[:120]})
                continue

            # Image lookup (preferring detected image column; do not steal from side photo table!)
            img_col = col_roles.get("image")
            if side_table and not img_col:
                matched_img = None
            else:
                img_span = None
                if img_col and (r, img_col) in merged_map:
                    mm = merged_map[(r, img_col)]
                    img_span = (mm["min_row"], mm["max_row"])
                matched_img = lookup_row_image(image_index, sname, r, merged_row_span=img_span, preferred_col=img_col)

            running_ctn_sum += ctn
            desc_str = " ".join(
                str(x).strip() for x in (raw_desc, raw_color) if x is not None and str(x).strip() != ""
            )

            raw_sheet_rows.append({
                "row_idx": r,
                "marka": normalize_marka(raw_mark) or tab_marka,
                "receipt_no": norm_text(raw_so),
                "raw_en": str(raw_en or "").strip() or str(raw_desc or "").strip(),
                "cn_name": norm_cn(raw_cn),
                "description": desc_str,
                "model_no": str(raw_model or "").strip(),
                "material": str(raw_mat or "").strip(),
                "use_for": str(raw_use or "").strip(),
                "unit": explicit_uqc or norm_text(raw_unit) or "",
                "shared_package_group": shared_pkg_grp,
                "ctn": round(ctn, 2),
                "pcs_per_ctn": round(pcs_per_ctn, 2),
                "total_pcs": round(total_pcs, 2),
                "net_wt_kg": round(net_wt, 2),
                "gross_wt_kg": round(gross_wt, 2),
                "gw_source": gw_source,
                "raw_gw_val": round(raw_gw_val, 2),
                "sheet_unit_rate_usd": sheet_unit_rate_usd,
                "status_flag": status_flag,
                "matched_img": matched_img,
                **cbm_info,
            })

        # Match this sheet against Sheet 1 Loading Plan
        matched_lp_idxs = _match_sheet_to_loading_plan(sname, raw_sheet_rows, lp_lots, used_lp_indices)
        for idx in matched_lp_idxs:
            used_lp_indices.add(idx)
        matched_lots = [lp_lots[i] for i in matched_lp_idxs]
        lead_lot = matched_lots[0] if matched_lots else None

        # Disambiguate sheet-level CBM/CTN vs Total CBM using matched Loading Plan CBM
        # (Fixes templates like ZEAL 67 where 'CBM/CTN' column actually contains row Total CBM!)
        if matched_lots and raw_sheet_rows:
            lp_cbm_sum = sum(l["cbm"] for l in matched_lots)
            lp_ctn_sum = sum(l["ctn"] for l in matched_lots)
            lp_wt_sum = sum(l["weight_kg"] for l in matched_lots)
            cur_cbm_sum = sum(r["total_cbm"] for r in raw_sheet_rows)
            raw_cbm_sum = sum(r.get("reported_cbm_raw", 0.0) for r in raw_sheet_rows)
            # Detect Swapped CBM <-> Weight columns (e.g. KH 4 where supplier typed 110 KG in CBM/CTN and 0.95 CBM in K.G/CTN!)
            cur_wt_sum_pre = sum(r["gross_wt_kg"] for r in raw_sheet_rows)
            raw_gw_sum_pre = sum(r.get("raw_gw_val", 0.0) for r in raw_sheet_rows)
            if (
                lp_wt_sum >= 10.0
                and lp_cbm_sum > 0
                and lp_cbm_sum < lp_wt_sum * 0.25
                and (
                    abs(raw_cbm_sum - lp_wt_sum) / lp_wt_sum <= 0.10
                    or abs(cur_cbm_sum - lp_wt_sum) / lp_wt_sum <= 0.10
                )
                and (cur_wt_sum_pre < lp_wt_sum * 0.25 or abs(raw_gw_sum_pre - lp_cbm_sum) / max(lp_cbm_sum, 0.05) <= 0.15)
            ):
                for rr in raw_sheet_rows:
                    true_wt = rr.get("reported_cbm_raw", 0.0) or rr["total_cbm"]
                    true_cbm = rr.get("raw_gw_val", 0.0) if abs(raw_gw_sum_pre - lp_cbm_sum) <= abs(cur_wt_sum_pre - lp_cbm_sum) else rr["gross_wt_kg"]
                    rr["gross_wt_kg"] = round(true_wt, 2)
                    rr["net_wt_kg"] = round(true_wt * 0.90, 2)
                    rr["total_cbm"] = round(true_cbm, 4)
                    rr["cbm_source"] = "SWAPPED_WT_AND_CBM_CORRECTED"
                    rr["remarks"].append(f"SWAPPED_WT_CBM_FIXED: wt={rr['gross_wt_kg']}kg, cbm={rr['total_cbm']}m3")
                cur_cbm_sum = sum(r["total_cbm"] for r in raw_sheet_rows)
                raw_cbm_sum = cur_cbm_sum

            if (
                lp_cbm_sum > 0
                and raw_cbm_sum > 0
                and abs(sum(r["ctn"] for r in raw_sheet_rows) - lp_ctn_sum) <= max(1.0, lp_ctn_sum * 0.1)
                and abs(cur_cbm_sum - lp_cbm_sum) > lp_cbm_sum * 0.5
                and abs(raw_cbm_sum - lp_cbm_sum) < abs(cur_cbm_sum - lp_cbm_sum) * 0.35
            ):
                for rr in raw_sheet_rows:
                    if rr.get("cbm_source") == "UNIT_CBM_TIMES_CTN" and rr.get("reported_cbm_raw", 0.0) > 0:
                        rr["total_cbm"] = rr["reported_cbm_raw"]
                        rr["cbm_source"] = "DISAMBIGUATED_TOTAL_CBM_BY_LP"
                        rr["remarks"].append(f"CBM_DISAMBIGUATED_BY_LP: used {rr['total_cbm']} as row total CBM")

            # Disambiguate 'K.G/CTN' holding Total GW (e.g. UN-BAK 30 where K.G/CTN = 943.5 total)
            cur_wt_sum = sum(r["gross_wt_kg"] for r in raw_sheet_rows)
            raw_gw_sum = sum(r.get("raw_gw_val", 0.0) for r in raw_sheet_rows)
            if (
                lp_wt_sum > 0
                and raw_gw_sum > 0
                and cur_wt_sum > lp_wt_sum * 2.0
                and abs(raw_gw_sum - lp_wt_sum) < abs(cur_wt_sum - lp_wt_sum) * 0.40
            ):
                for rr in raw_sheet_rows:
                    if rr.get("gw_source") == "UNIT_GW_TIMES_CTN" and rr.get("raw_gw_val", 0.0) > 0:
                        rr["gross_wt_kg"] = round(rr["raw_gw_val"], 2)
                        rr["net_wt_kg"] = round(rr["gross_wt_kg"] * 0.90, 2)
                        rr["remarks"].append(f"GW_DISAMBIGUATED_BY_LP: used {rr['gross_wt_kg']}kg as row total GW")
            elif (
                lp_wt_sum > 0
                and cur_wt_sum > 0
                and abs(sum(r["ctn"] for r in raw_sheet_rows) - lp_ctn_sum) <= max(1.0, lp_ctn_sum * 0.1)
                and cur_wt_sum < lp_wt_sum * 0.35
            ):
                times_sum = sum(r.get("raw_gw_val", 0.0) * max(r["ctn"], 1.0) for r in raw_sheet_rows)
                if abs(times_sum - lp_wt_sum) < abs(cur_wt_sum - lp_wt_sum) * 0.40:
                    for rr in raw_sheet_rows:
                        if rr.get("gw_source") == "GW_ANY" and rr.get("raw_gw_val", 0.0) > 0:
                            rr["gross_wt_kg"] = round(rr["raw_gw_val"] * max(rr["ctn"], 1.0), 2)
                            rr["net_wt_kg"] = round(rr["gross_wt_kg"] * 0.90, 2)
                            rr["remarks"].append(f"GW_UNIT_TIMES_CTN_BY_LP: {rr['raw_gw_val']} * {rr['ctn']} CTN")

        # Run AI Item Name & HSN understanding on each valid row (using Loading Plan context!)
        understood_rows = []
        for rr in raw_sheet_rows:
            ai = _resolve_ai_item_understanding(
                raw_en=rr["raw_en"],
                cn_name=rr["cn_name"],
                description=rr["description"],
                model_no=rr["model_no"],
                material=rr["material"],
                marka=rr["marka"],
                gross_wt=rr["gross_wt_kg"],
                ctn=rr["ctn"],
                lp_lot=lead_lot,
                pl_ci_model=pl_ci_model,
            )
            img = rr.pop("matched_img")
            remarks = list(rr["remarks"]) + ai["remarks"]

            explicit_row_uqc = rr.get("unit", "")
            resolved_uqc = explicit_row_uqc if explicit_row_uqc in ("DOZ", "SET", "PAIR", "KGS") else ai["uqc"]
            # High-density small parts (e.g. 500,000 blades / 17,660 small screws & switch parts) bill by KGS unless DOZ/PAIR/SET
            if (
                resolved_uqc == "PCS"
                and rr["gross_wt_kg"] > 0
                and rr["total_pcs"] >= max(5000.0, rr["gross_wt_kg"] * 35.0)
            ):
                resolved_uqc = "KGS"

            row_obj = {
                "plan_id": plan_id,
                "source_file": xlsx_path,
                "sheet_name": sname,
                "row_idx": rr["row_idx"],
                "marka": rr["marka"] or (lead_lot["marka"] if lead_lot else tab_marka),
                "receipt_no": rr["receipt_no"] or (lead_lot["receipt_no"] if lead_lot else ""),
                "wh_cn_name": lead_lot.get("cn_name", "") if lead_lot else "",
                "raw_name": ai["raw_name"],
                "cn_name": ai["cn_name"],
                "description": rr["description"],
                "ai_customs_name": ai["ai_customs_name"],
                "hsn_code": ai["hsn_code"],
                "uqc": resolved_uqc,
                "model_no": ai["model_no"],
                "material": rr["material"] or (lead_lot["material"] if lead_lot else ""),
                "use_for": rr["use_for"],
                "shared_package_group": rr.get("shared_package_group", ""),
                "is_pallet": False,
                "ctn": rr["ctn"],
                "pcs_per_ctn": rr["pcs_per_ctn"],
                "total_pcs": rr["total_pcs"],
                "l_cm": rr["l_cm"],
                "b_cm": rr["b_cm"],
                "h_cm": rr["h_cm"],
                "calc_unit_cbm": rr["calc_unit_cbm"],
                "calc_total_cbm": rr["calc_total_cbm"],
                "cbm_calc_formula": rr.get("cbm_calc_formula", ""),
                "total_cbm": rr["total_cbm"],
                "cbm_source": rr["cbm_source"],
                "net_wt_kg": rr["net_wt_kg"],
                "gross_wt_kg": rr["gross_wt_kg"],
                "sheet_unit_rate_usd": rr.get("sheet_unit_rate_usd"),
                "status_flag": rr["status_flag"],
                "ai_confidence": ai["ai_confidence"],
                "saved_image_path": img["saved_path"] if img else "",
                "image_embed_path": img["embed_path"] if img else "",
                "web_image_path": img.get("web_rel_path", "") if img else "",
                "image_sha256": img["sha256"] if img else "",
                "image_vector": img["image_vector"] if img else [],
                "remarks": remarks,
            }
            understood_rows.append(row_obj)

        # Reconcile totals with Loading Plan (handling partial loads, pallets, & missing CBM/WT backfill!)
        sheet_status, recon = _reconcile_sheet_with_loading_plan(
            sname, understood_rows, matched_lots, has_loading_plan=bool(lp_lots)
        )

        # Extract any side-by-side detail photo table (e.g. NK 17 cols 9..12 '产品图片明细')
        # Kept with CTN/CBM/WT = 0 so container totals stay exact while every photo is matched to its true component name!
        side_items = []
        if side_table:
            s_start = int(side_table["data_start_row"])
            s_desc_c = int(side_table["desc_col"])
            s_img_c = int(side_table["img_col"])
            s_note_c = side_table.get("note_col")
            for sr in range(s_start, ws.max_row + 1):
                s_desc = ws.cell(sr, s_desc_c).value
                if s_desc is None or str(s_desc).strip() == "":
                    continue
                s_desc_txt = norm_cn(s_desc)
                if _is_noise_text(s_desc_txt):
                    continue
                s_note = norm_cn(ws.cell(sr, int(s_note_c)).value) if s_note_c else ""
                s_img = lookup_row_image(image_index, sname, sr, preferred_col=s_img_c)
                ai_sub = _resolve_ai_item_understanding(
                    raw_en="",
                    cn_name=s_desc_txt,
                    description=s_note,
                    model_no="",
                    material=s_note,
                    marka=lead_lot["marka"] if lead_lot else tab_marka,
                    gross_wt=0.0,
                    ctn=0.0,
                    lp_lot=lead_lot,
                    pl_ci_model=pl_ci_model,
                )
                side_items.append({
                    "plan_id": plan_id,
                    "source_file": xlsx_path,
                    "sheet_name": sname,
                    "row_idx": 10000 + sr,
                    "marka": lead_lot["marka"] if lead_lot else tab_marka,
                    "receipt_no": recon["receipt_no"],
                    "raw_name": s_desc_txt,
                    "cn_name": s_desc_txt,
                    "description": s_note or s_desc_txt,
                    "ai_customs_name": ai_sub["ai_customs_name"],
                    "hsn_code": ai_sub["hsn_code"],
                    "uqc": ai_sub["uqc"],
                    "model_no": f"PHOTO-{sr - s_start + 1}",
                    "material": s_note,
                    "use_for": sheet_meta["en_name"] or "",
                    "ctn": 0.0,
                    "pcs_per_ctn": 0.0,
                    "total_pcs": 0.0,
                    "l_cm": None,
                    "b_cm": None,
                    "h_cm": None,
                    "calc_unit_cbm": 0.0,
                    "calc_total_cbm": 0.0,
                    "total_cbm": 0.0,
                    "cbm_source": "SIDE_PHOTO_COMPONENT",
                    "net_wt_kg": 0.0,
                    "gross_wt_kg": 0.0,
                    "status_flag": "PHOTO_DETAIL",
                    "load_match_status": "COMPONENT_DETAIL_WITH_IMAGE",
                    "loaded_ctn_alloc": 0.0,
                    "loaded_cbm_alloc": 0.0,
                    "loaded_wt_alloc": 0.0,
                    "ai_confidence": ai_sub["ai_confidence"],
                    "saved_image_path": s_img["saved_path"] if s_img else "",
                    "image_embed_path": s_img["embed_path"] if s_img else "",
                    "web_image_path": s_img.get("web_rel_path", "") if s_img else "",
                    "image_sha256": s_img["sha256"] if s_img else "",
                    "image_vector": s_img["image_vector"] if s_img else [],
                    "remarks": ["SIDE_PHOTO_DETAIL_ROW"] + ai_sub["remarks"],
                })

        # Also attach side-table component photos to the main understood_rows of the same sheet if main rows had no photo!
        if side_items and understood_rows:
            side_web_imgs = [x["web_image_path"] for x in side_items if x.get("web_image_path")]
            side_embed_imgs = [x["image_embed_path"] or x["saved_image_path"] for x in side_items if (x.get("image_embed_path") or x.get("saved_image_path"))]
            if side_embed_imgs and not any(r.get("saved_image_path") for r in understood_rows):
                understood_rows[0]["saved_image_path"] = side_embed_imgs[0]
                understood_rows[0]["image_embed_path"] = side_embed_imgs[0]
                if side_web_imgs:
                    understood_rows[0]["web_image_path"] = side_web_imgs[0]
                    understood_rows[0]["all_image_paths"] = list(dict.fromkeys(side_web_imgs))[:10]

        sheet_reconciliation.append({
            "sheet_name": sname,
            "marka": lead_lot["marka"] if lead_lot else tab_marka,
            "receipt_no": recon["receipt_no"],
            "wh_cn_name": lead_lot.get("cn_name", "") if lead_lot else "",
            "match_status": sheet_status,
            "has_mismatch": bool(recon.get("has_mismatch", False)),
            "item_rows": len(understood_rows) + len(side_items),
            "images_linked": sum(1 for x in (understood_rows + side_items) if x["saved_image_path"]),
            "lp_ctn": recon["lp_ctn"],
            "lp_cbm": recon["lp_cbm"],
            "lp_wt": recon["lp_wt"],
            "pl_ctn": recon["pl_ctn"],
            "pl_cbm": recon["pl_cbm"],
            "pl_wt": recon["pl_wt"],
            "allocated_ctn": recon["allocated_ctn"],
            "allocated_cbm": recon["allocated_cbm"],
            "allocated_wt": recon["allocated_wt"],
            "cbm_delta": round(recon["pl_cbm"] - recon["lp_cbm"], 4) if recon["lp_cbm"] > 0 else 0.0,
            "ctn_delta": round(recon["pl_ctn"] - recon["lp_ctn"], 2) if recon["lp_ctn"] > 0 else 0.0,
            "wt_delta": round(recon["pl_wt"] - recon["lp_wt"], 2) if recon["lp_wt"] > 0 else 0.0,
            "matched_lp_rows": [lp_lots[i]["row_idx"] for i in matched_lp_idxs],
        })
        all_items.extend(understood_rows)
        all_items.extend(side_items)

    # Optional batch LLM translation for any remaining rows with Chinese in ai_customs_name
    need_llm = [i for i, it in enumerate(all_items) if _has_chinese(it.get("ai_customs_name", ""))]
    if need_llm:
        llm_map = llm_translate_items_batch([all_items[i] for i in need_llm])
        for pos, item_idx in enumerate(need_llm):
            if pos in llm_map and llm_map[pos].get("english_name"):
                all_items[item_idx]["ai_customs_name"] = llm_map[pos]["english_name"]
                if llm_map[pos].get("hsn_code"):
                    all_items[item_idx]["hsn_code"] = llm_map[pos]["hsn_code"]
                all_items[item_idx]["remarks"].append("LLM_TRANSLATED")

    wb.close()

    lp_tot_ctn = round(sum(l["ctn"] for l in lp_lots), 2)
    lp_tot_cbm = round(sum(l["cbm"] for l in lp_lots), 4)
    lp_tot_wt = round(sum(l["weight_kg"] for l in lp_lots), 2)

    alloc_tot_ctn = round(sum(r["loaded_ctn_alloc"] for r in all_items), 2)
    alloc_tot_cbm = round(sum(r["loaded_cbm_alloc"] for r in all_items), 4)
    alloc_tot_wt = round(sum(r["loaded_wt_alloc"] for r in all_items), 2)

    return {
        "plan_id": plan_id,
        "source_file": xlsx_path,
        "loading_plan": lp_lots,
        "items": all_items,
        "sheet_reconciliation": sheet_reconciliation,
        "noise_rows": noise_rows,
        "totals": {
            "lp_lots": len(lp_lots),
            "lp_total_ctn": lp_tot_ctn,
            "lp_total_cbm": lp_tot_cbm,
            "lp_total_wt": lp_tot_wt,
            "pl_total_items": len(all_items),
            "pl_matched_ctn": alloc_tot_ctn,
            "pl_matched_cbm": alloc_tot_cbm,
            "pl_matched_wt": alloc_tot_wt,
            "images_saved": image_index.get("total_saved", 0),
            "items_with_images": sum(1 for x in all_items if x["saved_image_path"]),
            "noise_filtered": len(noise_rows),
        },
    }
