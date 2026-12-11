import os
import re
import json
import urllib.request
import urllib.error
from concurrent.futures import ThreadPoolExecutor

from .config import BASE_DIR, _WRITABLE_ROOT
from .parsers import norm_text, norm_cn
from .schemas import LLMItemTranslationBatch, LLMSheetSchemaResponse


def _load_dotenv_if_present():
    env_path = os.path.join(BASE_DIR, ".env")
    if not os.path.exists(env_path):
        return
    try:
        with open(env_path, "r", encoding="utf-8") as f:
            for line in f:
                s = line.strip()
                if not s or s.startswith("#") or "=" not in s:
                    continue
                k, v = s.split("=", 1)
                k = k.strip()
                v = v.strip().strip('"').strip("'")
                if k and v and k not in os.environ:
                    os.environ[k] = v
    except Exception:
        pass


_load_dotenv_if_present()
_LLM_CACHE_PATH = os.path.join(_WRITABLE_ROOT, "llm_translation_cache.json")
_TRANSLATION_CACHE: dict[str, dict] | None = None


def _get_translation_cache() -> dict[str, dict]:
    global _TRANSLATION_CACHE
    if _TRANSLATION_CACHE is not None:
        return _TRANSLATION_CACHE
    if os.path.exists(_LLM_CACHE_PATH):
        try:
            with open(_LLM_CACHE_PATH, "r", encoding="utf-8") as f:
                _TRANSLATION_CACHE = json.load(f)
                return _TRANSLATION_CACHE
        except Exception:
            pass
    _TRANSLATION_CACHE = {}
    return _TRANSLATION_CACHE


def _save_translation_cache():
    if _TRANSLATION_CACHE is None:
        return
    try:
        with open(_LLM_CACHE_PATH, "w", encoding="utf-8") as f:
            json.dump(_TRANSLATION_CACHE, f, ensure_ascii=False, indent=2)
    except Exception:
        pass


# Comprehensive bilingual Chinese->English customs & industrial NLP lexicon
# Ordered longest-first for greedy compositional phrase translation
CN_PHRASE_LEXICON = [
    # Multi-character specific assemblies & products
    ("接近开关配件", "PROXIMITY SWITCH ACCESSORIES"),
    ("接近开关", "PROXIMITY SWITCH"),
    ("摇臂调节螺丝", "ROCKER ARM ADJUSTING SCREW"),
    ("摇臂螺丝", "ROCKER ARM SCREW"),
    ("调节螺丝", "ADJUSTING SCREW"),
    ("十字小螺丝", "SMALL PHILLIPS SCREW"),
    ("十字螺丝", "PHILLIPS SCREW"),
    ("六角螺母", "HEX NUT"),
    ("金属螺纹套管", "METAL THREADED SLEEVE"),
    ("镀镍铜管", "NICKEL PLATED COPPER TUBE"),
    ("电缆防水接头", "WATERPROOF CABLE GLAND"),
    ("格兰头", "CABLE GLAND"),
    ("密封圈", "RUBBER SEAL RING"),
    ("透光镜片", "OPTICAL LIGHT LENS"),
    ("透光片", "TRANSLUCENT PLASTIC SHEET"),
    ("圆形透镜", "ROUND OPTICAL LENS"),
    ("安装支架", "MOUNTING BRACKET"),
    ("接线底座", "TERMINAL MOUNTING BASE"),
    ("塑料底座", "PLASTIC BASE"),
    ("塑料内壳", "PLASTIC INNER HOUSING"),
    ("混合散件包", "MIXED HARDWARE ACCESSORIES KIT"),
    ("混合散件", "MIXED HARDWARE ACCESSORIES"),
    ("金属弹片", "METAL CONTACT SPRING"),
    ("接触片", "METAL CONTACT PLATE"),
    ("隔离柱", "PLASTIC SPACER"),
    ("端盖", "END CAP"),
    ("电路板", "PCB CIRCUIT BOARD"),
    ("线路板", "PCB CIRCUIT BOARD"),
    ("拨叉", "GEAR SHIFT FORK"),
    ("颗粒", "SEMICONDUCTOR TRANSISTOR PACKAGE"),
    ("轮毂轴承", "WHEEL BEARING"),
    ("水烟壶", "HOOKAH"),
    ("汽车尾翼", "CAR REAR SPOILER"),
    ("尾翼", "CAR REAR SPOILER"),
    ("汽车前唇", "CAR FRONT BUMPER LIP"),
    ("前唇", "CAR FRONT BUMPER LIP"),
    ("灯眉", "CAR HEADLIGHT EYEBROW"),
    ("帽钉", "COPPER RIVETS"),
    ("柳钉", "COPPER RIVETS"),
    ("铆钉", "RIVETS"),
    ("保温杯", "THERMOS FLASKS"),
    ("纹身器材", "TATTOO EQUIPMENT"),
    ("猫砂盆", "CAT LITTER BOX"),
    ("切割片", "ABRASIVE CUTTING DISC"),
    ("门锁", "DOOR LOCK"),
    ("电动车配件", "ELECTRIC VEHICLE ACCESSORIES"),
    ("印刷版", "ALUMINUM PRINTING PLATE"),
    ("铝板", "ALUMINUM PLATE"),
    ("铝条", "ALUMINUM STRIP"),
    ("鞋材", "SHOE MATERIAL"),
    ("摩托车装饰灯", "MOTORCYCLE LED LAMP"),
    ("汽车大灯", "LED CAR HEADLIGHT"),
    ("汽车中网", "CAR FRONT GRILLE"),
    ("发动机支架", "ENGINE MOUNTING BRACKET"),
    ("防雨区块", "WATERPROOF POWER SUPPLY"),
    ("连接线", "CONNECTING CABLE"),
    ("数据线", "USB DATA CABLE"),
    ("钢化膜", "TEMPERED GLASS SCREEN GUARD"),
    ("手机壳", "MOBILE PHONE COVER"),
    ("镜头", "CAMERA LENS"),
    ("办公家具", "OFFICE FURNITURE"),
    ("户外沙发", "OUTDOOR SOFA"),
    ("单人沙发", "SINGLE SOFA CHAIR"),
    ("沙发", "SOFA FURNITURE"),
    ("书柜", "BOOKCASE CABINET"),
    ("圆桌", "ROUND TABLE"),
    ("前台", "RECEPTION DESK"),
    ("玄关柜", "CONSOLE TABLE"),
    ("玄关", "CONSOLE TABLE"),
    ("电视柜", "TV STAND CABINET"),
    ("餐边柜", "SIDEBOARD CABINET"),
    ("床头柜", "BEDSIDE TABLE"),
    ("梳妆台", "DRESSER TABLE"),
    ("梳妆凳", "DRESSER STOOL"),
    ("边几", "SIDE TABLE"),
    ("茶几", "CENTER TABLE"),
    ("书桌", "BOOK DESK"),
    ("家具", "FURNITURE"),
    ("羊毛衫", "KNITTED SWEATER"),
    ("男装T恤", "MENS T-SHIRT"),
    ("T恤", "T-SHIRT"),
    ("滤清器", "AUTOMOTIVE FILTER"),
    ("光伏太阳能", "SOLAR PHOTOVOLTAIC PANEL"),
    ("太阳能", "SOLAR PANEL"),
    ("转向器", "STEERING GEAR"),
    ("塑柄刀", "PLASTIC HANDLE SCALPEL"),
    ("刀片", "SURGICAL BLADE"),
    ("摄像机外壳", "CAMERA HOUSING"),
    ("二合一电源板", "TWO-IN-ONE POWER SUPPLY PCB BOARD"),
    ("电源板", "POWER SUPPLY PCB BOARD"),
    ("汽车玻璃升降器", "AUTOMOTIVE WINDOW REGULATOR"),
    ("玻璃升降器", "WINDOW REGULATOR"),
    ("挂车配件", "TRAILER ACCESSORIES"),
    ("塑壳断路器", "MOULDED CASE CIRCUIT BREAKER"),
    ("断路器", "CIRCUIT BREAKER"),
    ("气泵", "AIR PUMP"),
    ("钢丝刷", "WIRE BRUSH"),
    ("包装机", "PACKAGING MACHINE"),
    ("打码色带", "CODING RIBBON"),
    ("水钻抽条", "RHINESTONE TRIM STRIP"),
    ("螺丝刀", "SCREWDRIVER"),
    ("汽车膜", "AUTOMOTIVE TPU FILM"),
    ("不锈钢份数盆", "STAINLESS STEEL GN PAN"),
    ("份数盆", "STAINLESS STEEL GN PAN"),
    ("交换机", "POE NETWORK SWITCH"),
    ("汽车功放机", "CAR AUDIO AMPLIFIER"),
    ("功放机", "AUDIO AMPLIFIER"),
    ("功放", "AUDIO AMPLIFIER"),
    ("音箱", "SPEAKER BOX"),
    ("音响", "AUDIO SPEAKER SYSTEM"),
    ("光学塑料架", "OPTICAL PLASTIC FRAME"),
    ("吊带杯", "INSULATED STRAP TUMBLER CUP"),
    ("杯子", "DRINKING CUP"),
    ("箱包配件", "LUGGAGE BAG ACCESSORIES"),
    ("皮革工具", "LEATHER WORKING TOOLS"),
    ("手机保护膜", "MOBILE PHONE PROTECTIVE FILM"),
    ("手机玻璃膜", "MOBILE TEMPERED GLASS SCREEN GUARD"),
    ("气门嘴", "TYRE VALVE"),
    ("香炉", "INCENSE BURNER"),
    ("混合金属眼镜", "METAL OPTICAL GLASSES FRAME"),
    ("女士手提包", "LADIES HAND BAG"),
    ("女士包", "LADIES HAND BAG"),
    ("女包", "LADIES HAND BAG"),
    ("包包", "HAND BAG"),
    ("背包", "BACKPACK BAG"),
    ("手提包", "HAND BAG"),
    ("LED发光二极管", "SMD LED DIODE"),
    ("发光二极管", "SMD LED DIODE"),
    ("摄像机连接线", "CAMERA CONNECTING CABLE"),
    ("包装机配件", "PACKAGING MACHINE SPARE PARTS"),
    ("树脂镜片", "OPTICAL RESIN LENS"),
    ("猫砂垫", "CAT LITTER MAT"),
    ("转向机", "CAR STEERING RACK ASSEMBLY"),
    ("转向器", "CAR STEERING RACK ASSEMBLY"),
    ("减震器", "AUTOMOTIVE SHOCK ABSORBER"),
    ("铝型材", "ALUMINUM PROFILE"),
    ("型材", "ALUMINUM PROFILE"),
    ("眼镜", "OPTICAL SPECTACLE FRAMES"),
    ("五金", "METAL HARDWARE ACCESSORIES"),
    ("茶壶配件", "TEAPOT ACCESSORIES"),
    ("硬盘盒", "EXTERNAL HARD DRIVE ENCLOSURE"),
    ("电容器", "ELECTRICAL CAPACITOR"),
    ("LED模组", "LED LIGHTING MODULE"),
    ("防水电源", "WATERPROOF LED POWER SUPPLY"),
    ("开关电源", "SWITCHING POWER SUPPLY"),
    ("蜂窝灯", "HONEYCOMB LED GARAGE LIGHT"),
    ("隔音垫", "AUTOMOTIVE SOUNDPROOFING MAT"),
    ("硅胶套管", "SILICONE SLEEVE TUBE"),
    ("接线端子", "ELECTRICAL TERMINAL BLOCK"),
    ("套筒", "SOCKET WRENCH SLEEVE"),
    ("防水帽", "WATERPROOF RUBBER CAP"),
    ("撞钉", "METAL SNAP RIVET"),
    ("拔叉螺丝", "SHIFT FORK SCREW"),
    ("纹身", "TATTOO EQUIPMENT"),
    # Modifiers / materials / colors / shapes for compositional fallback
    ("不锈钢", "STAINLESS STEEL"),
    ("铝合金", "ALUMINUM ALLOY"),
    ("锌合金", "ZINC ALLOY"),
    ("镀镍", "NICKEL PLATED"),
    ("铜", "COPPER"),
    ("铁", "IRON"),
    ("铝", "ALUMINUM"),
    ("橡胶", "RUBBER"),
    ("硅胶", "SILICONE"),
    ("塑料", "PLASTIC"),
    ("金属", "METAL"),
    ("玻璃", "GLASS"),
    ("亚克力", "ACRYLIC"),
    ("透明", "TRANSPARENT"),
    ("黑色", "BLACK"),
    ("白色", "WHITE"),
    ("红色", "RED"),
    ("绿色", "GREEN"),
    ("橙色", "ORANGE"),
    ("黄色", "YELLOW"),
    ("方形", "SQUARE"),
    ("圆形", "ROUND"),
    ("长方形", "RECTANGULAR"),
    ("带插针", "WITH PINS"),
    ("螺丝", "SCREW"),
    ("螺母", "NUT"),
    ("支架", "BRACKET"),
    ("底座", "BASE"),
    ("外壳", "HOUSING"),
    ("镜片", "LENS"),
    ("接头", "CONNECTOR"),
    ("开关", "SWITCH"),
    ("配件", "ACCESSORIES"),
    ("轴承", "BEARING"),
    ("总成", "ASSEMBLY"),
    ("电机", "MOTOR"),
    ("印度", ""),
    ("袋装", ""),
    ("混色", "MIXED COLOR"),
]

CN_TO_HSN_RULES = [
    (("接近开关", "PROXIMITY SWITCH"), ("85365000", "PCS")),
    (("电路板", "线路板", "PCB"), ("85340000", "PCS")),
    (("颗粒", "TO-220", "TO-3", "TRANSISTOR", "SEMICONDUCTOR"), ("85412900", "PCS")),
    (("螺丝", "螺母", "SCREW", "NUT", "BOLT"), ("73181500", "KGS")),
    (("套管", "铜管", "THREADED SLEEVE", "COPPER TUBE"), ("74122019", "KGS")),
    (("密封圈", "O-RING", "SEAL RING"), ("40169320", "PCS")),
    (("电缆防水接头", "格兰头", "CABLE GLAND"), ("39269099", "PCS")),
    (("镜片", "透镜", "LENS"), ("90019090", "PCS")),
    (("摇臂", "拨叉", "MOTORCYCLE", "SHIFT FORK", "ROCKER ARM"), ("87141090", "PCS")),
    (("轮毂轴承", "轴承", "BEARING"), ("84821020", "PCS")),
    (("水烟壶", "HOOKAH"), ("96140000", "PCS")),
    (("尾翼", "前唇", "灯眉", "中网", "SPOILER", "BUMPER LIP", "GRILLE"), ("87089900", "PCS")),
    (("保温杯", "THERMOS"), ("96170019", "PCS")),
    (("纹身", "TATTOO"), ("90189099", "PCS")),
    (("切割片", "CUTTING DISC"), ("68042210", "PCS")),
    (("门锁", "DOOR LOCK"), ("83014090", "PCS")),
    (("铝板", "铝条", "ALUMINUM"), ("76061290", "KGS")),
    (("鞋材", "SHOE"), ("64069090", "PCS")),
    (("大灯", "装饰灯", "HEADLIGHT", "LAMP"), ("85122010", "PCS")),
    (("支架", "底座", "端盖", "外壳", "隔离柱", "塑料"), ("39269099", "PCS")),
    (("弹片", "接触片", "CONTACT SPRING"), ("73209090", "KGS")),
    (("电线", "连接线", "数据线", "CABLE", "WIRE"), ("85444299", "PCS")),
    (("交换机", "POE", "SWITCH"), ("85176290", "PCS")),
    (("功放", "音箱", "音响", "SPEAKER", "AMPLIFIER"), ("85182200", "PCS")),
    (("断路器", "CIRCUIT BREAKER"), ("85362030", "PCS")),
    (("电源板", "POWER SUPPLY"), ("85044099", "PCS")),
    (("家具", "沙发", "柜", "桌", "椅", "床", "TABLE", "SOFA", "CABINET", "BED", "CHAIR"), ("94036090", "PCS")),
    (("羊毛衫", "T恤", "SWEATER", "T-SHIRT"), ("61091000", "PCS")),
    (("滤清器", "FILTER"), ("84212300", "PCS")),
    (("转向器", "转向机", "STEERING"), ("87089400", "PCS")),
    (("减震器", "SHOCK ABSORBER"), ("87088000", "PCS")),
    (("女包", "女士包", "手提包", "包包", "HAND BAG", "LADY BAG"), ("42022290", "PCS")),
    (("背包", "BACKPACK"), ("42029200", "PCS")),
    (("发光二极管", "SMD LED", "LED DIODE"), ("85414100", "KGS")),
    (("眼镜", "光学塑料架", "SPECTACLE", "GLASSES FRAME"), ("90031900", "PCS")),
    (("树脂镜片", "RESIN LENS"), ("90015000", "PCS")),
    (("包装机", "PACKAGING MACHINE"), ("84224000", "PCS")),
    (("电容器", "CAPACITOR"), ("85322990", "PCS")),
    (("铝型材", "FRAME PROFILE", "GOLA PROFILE"), ("76042990", "KGS")),
    (("玻璃升降器", "WINDOW REGULATOR"), ("87082990", "PCS")),
    (("刀片", "塑柄刀", "SCALPEL", "BLADE"), ("90189099", "PCS")),
    (("气门嘴", "TYRE VALVE"), ("84818090", "PCS")),
    (("钢丝刷", "WIRE BRUSH"), ("96039000", "PCS")),
    (("份数盆", "GN PAN"), ("73239390", "PCS")),
    (("汽车膜", "CAR FILM", "TPU"), ("39199090", "PCS")),
    (("手机保护膜", "钢化膜", "SCREEN GUARD", "PROTECTIVE FILM"), ("39269099", "PCS")),
    (("太阳能", "光伏", "SOLAR"), ("85414300", "PCS")),
    (("配件", "ACCESSORIES"), ("85299090", "PCS")),
]


def infer_hsn_from_text(text: str) -> tuple[str, str]:
    up = (text or "").upper()
    for keywords, (hsn, uqc) in CN_TO_HSN_RULES:
        if any(k in up for k in keywords):
            return hsn, uqc
    return "", "PCS"


def translate_chinese_item_nlp(cn_text: str, raw_en: str = "") -> tuple[str, str, str, float]:
    """
    Natural-language compositional Chinese->English cargo translator & HSN classifier.
    Preserves alphanumeric model tokens (e.g. 'JH70', 'C100', 'TO-220', 'PCB', 'O型').
    Returns (english_name, hsn_code, uqc, confidence).
    """
    src = norm_cn(cn_text)
    if not src and raw_en:
        hsn, uqc = infer_hsn_from_text(raw_en)
        return norm_text(raw_en), hsn, uqc, 0.70

    # Keep leading alphanumeric model/code tokens like JH70, C100, TO-220, PCB, O
    tokens = []
    remaining = src
    # Strip parenthetical notes cleanly or translate inside
    remaining = re.sub(r"[（）()]", " ", remaining)

    # Greedy phrase replacement across the Chinese string
    pos = 0
    matched_phrases = 0
    out_parts = []
    while pos < len(remaining):
        # Match ASCII model/code chunk
        m_ascii = re.match(r"[A-Za-z0-9][A-Za-z0-9\-/+.]*", remaining[pos:])
        if m_ascii:
            tok = m_ascii.group(0).upper()
            if tok not in ("L", "W", "H"):
                out_parts.append(tok)
            pos += len(m_ascii.group(0))
            continue

        # Try longest Chinese lexicon phrase at current position
        matched = None
        for cn_p, en_p in CN_PHRASE_LEXICON:
            if remaining.startswith(cn_p, pos):
                matched = (cn_p, en_p)
                break
        if matched:
            cn_p, en_p = matched
            if en_p:
                out_parts.append(en_p)
            matched_phrases += 1
            pos += len(cn_p)
            continue

        pos += 1

    # Deduplicate consecutive identical words while preserving order
    clean_words = []
    for chunk in out_parts:
        for w in chunk.split():
            if not clean_words or clean_words[-1] != w:
                clean_words.append(w)

    en_name = " ".join(clean_words).strip()
    if en_name == "O":
        en_name = "RUBBER O-RING SEAL"

    hsn, uqc = infer_hsn_from_text(f"{src} {en_name} {raw_en}")
    if en_name and not re.fullmatch(r"[A-Z0-9\-/+.]+", en_name):
        conf = 0.88 if matched_phrases >= 1 else 0.72
        return en_name, hsn, uqc, conf

    if raw_en and re.search(r"[A-Za-z]{3,}", raw_en):
        hsn2, uqc2 = infer_hsn_from_text(f"{src} {raw_en}")
        return norm_text(raw_en), hsn2 or hsn, uqc2 or uqc, 0.75

    return en_name or norm_text(src), hsn, uqc, 0.45


_OLLAMA_PROBED = False
_OLLAMA_AUTO_MODEL = ""
_FAILED_PROVIDERS: set[str] = set()


def _is_placeholder_key(val: str | None) -> bool:
    s = (val or "").strip()
    if not s:
        return True
    low = s.lower()
    return low.startswith("your_") or low in ("none", "null", "changeme") or bool(re.fullmatch(r"\*+", s))


def _detect_ollama_model() -> str:
    """Detect configured or locally pulled Ollama model (cached per process)."""
    global _OLLAMA_PROBED, _OLLAMA_AUTO_MODEL
    env_model = os.environ.get("OLLAMA_MODEL", "").strip()
    if env_model:
        return env_model
    if _OLLAMA_PROBED:
        return _OLLAMA_AUTO_MODEL
    _OLLAMA_PROBED = True
    try:
        import ollama
        host = os.environ.get("OLLAMA_HOST", "http://127.0.0.1:11434").rstrip("/")
        client = ollama.Client(host=host, timeout=1.5)
        resp = client.list()
        models = getattr(resp, "models", None) or (resp.get("models", []) if isinstance(resp, dict) else [])
        if models:
            first = models[0]
            _OLLAMA_AUTO_MODEL = getattr(first, "model", None) or first.get("name", "") or first.get("model", "")
    except Exception:
        _OLLAMA_AUTO_MODEL = ""
    return _OLLAMA_AUTO_MODEL


def _call_openai_compat_instructor(
    base_url: str,
    api_key: str,
    model: str,
    prompt: str,
    response_model=None,
    timeout: float = 20.0,
) -> dict | None:
    """
    Shared structured extraction helper for OpenAI-compatible endpoints:
    NVIDIA NIM, Groq, xAI Grok, OpenAI, and local Ollama (/v1).
    Uses `instructor` + `pydantic` first, with raw REST JSON fallback.
    """
    if response_model is not None:
        try:
            import instructor
            from openai import OpenAI

            client = instructor.from_openai(
                OpenAI(base_url=base_url.rstrip("/"), api_key=api_key, timeout=timeout),
                mode=instructor.Mode.JSON,
            )
            res = client.chat.completions.create(
                model=model,
                response_model=response_model,
                messages=[{"role": "user", "content": prompt}],
                temperature=0.1,
            )
            return res.model_dump()
        except Exception:
            pass

    body = json.dumps({
        "model": model,
        "response_format": {"type": "json_object"},
        "temperature": 0.1,
        "messages": [{"role": "user", "content": prompt}],
    }).encode("utf-8")
    try:
        req = urllib.request.Request(
            f"{base_url.rstrip('/')}/chat/completions",
            data=body,
            headers={"Content-Type": "application/json", "Authorization": f"Bearer {api_key}"},
        )
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        parsed = json.loads(data["choices"][0]["message"]["content"])
        if response_model is not None:
            return response_model.model_validate(parsed).model_dump()
        return parsed
    except Exception:
        return None


def _call_ollama_instructor(prompt: str, response_model):
    """
    Use `instructor` + `ollama` + `pydantic` for schema-enforced structured extraction
    when a local Ollama server and model are available. Returns Pydantic instance or None.
    """
    model_name = _detect_ollama_model()
    if not model_name:
        return None
    ollama_host = os.environ.get("OLLAMA_HOST", "http://127.0.0.1:11434").rstrip("/")
    res_dict = _call_openai_compat_instructor(
        base_url=f"{ollama_host}/v1",
        api_key="ollama",
        model=model_name,
        prompt=prompt,
        response_model=response_model,
        timeout=20.0,
    )
    if res_dict is not None and response_model is not None:
        return response_model.model_validate(res_dict)

    # Direct `ollama` client with Pydantic JSON schema fallback
    try:
        import ollama
        client = ollama.Client(host=ollama_host, timeout=20.0)
        resp = client.chat(
            model=model_name,
            messages=[{"role": "user", "content": prompt}],
            format=response_model.model_json_schema(),
            options={"temperature": 0.1},
        )
        content = resp["message"]["content"] if isinstance(resp, dict) else resp.message.content
        return response_model.model_validate_json(content)
    except Exception:
        return None


def get_active_llm_providers() -> list[str]:
    """Return configured/available LLM backends in priority order (excluding circuit-broken providers)."""
    if os.environ.get("DISABLE_EXTERNAL_LLM", "").strip() in ("1", "true", "yes"):
        return []
    active = []
    gem = os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY")
    if not _is_placeholder_key(gem) and "gemini" not in _FAILED_PROVIDERS:
        active.append("gemini")
    nv = os.environ.get("NVIDIA_API_KEY") or os.environ.get("NVAPI_KEY")
    if not _is_placeholder_key(nv) and "nvidia_nim" not in _FAILED_PROVIDERS:
        active.append("nvidia_nim")
    grq = os.environ.get("GROQ_API_KEY")
    if not _is_placeholder_key(grq) and "groq" not in _FAILED_PROVIDERS:
        active.append("groq")
    xai = os.environ.get("XAI_API_KEY") or os.environ.get("GROK_API_KEY")
    if not _is_placeholder_key(xai) and "xai_grok" not in _FAILED_PROVIDERS:
        active.append("xai_grok")
    oai = os.environ.get("OPENAI_API_KEY")
    if not _is_placeholder_key(oai) and "openai" not in _FAILED_PROVIDERS:
        active.append("openai")
    if "ollama" not in _FAILED_PROVIDERS and _detect_ollama_model():
        active.append(f"ollama:{_detect_ollama_model()}")
    return active


def _call_external_llm_json(prompt: str, response_model=None) -> dict | None:
    """
    Multi-provider LLM transformation hook with fast circuit-breaking on 401/403/404/429/timeout
    so dead or rate-limited API keys never stall batch workbook processing.
    """
    if os.environ.get("DISABLE_EXTERNAL_LLM", "").strip() in ("1", "true", "yes"):
        return None

    # 1. Gemini API
    gemini_key = os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY")
    if not _is_placeholder_key(gemini_key) and "gemini" not in _FAILED_PROVIDERS:
        model = os.environ.get("GEMINI_MODEL", "gemini-2.5-flash")
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={gemini_key}"
        body = json.dumps({
            "contents": [{"parts": [{"text": prompt}]}],
            "generationConfig": {"responseMimeType": "application/json", "temperature": 0.1},
        }).encode("utf-8")
        try:
            req = urllib.request.Request(url, data=body, headers={"Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=8) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            txt = data["candidates"][0]["content"]["parts"][0]["text"]
            parsed = json.loads(txt)
            if response_model is not None:
                return response_model.model_validate(parsed).model_dump()
            return parsed
        except Exception:
            _FAILED_PROVIDERS.add("gemini")

    # 2. NVIDIA NIM API
    nvidia_key = os.environ.get("NVIDIA_API_KEY") or os.environ.get("NVAPI_KEY")
    if not _is_placeholder_key(nvidia_key) and "nvidia_nim" not in _FAILED_PROVIDERS:
        res = _call_openai_compat_instructor(
            base_url=os.environ.get("NVIDIA_BASE_URL", "https://integrate.api.nvidia.com/v1"),
            api_key=nvidia_key,
            model=os.environ.get("NVIDIA_MODEL", "meta/llama-3.1-70b-instruct"),
            prompt=prompt,
            response_model=response_model,
            timeout=8.0,
        )
        if res is not None:
            return res
        _FAILED_PROVIDERS.add("nvidia_nim")

    # 3. Groq API
    groq_key = os.environ.get("GROQ_API_KEY")
    if not _is_placeholder_key(groq_key) and "groq" not in _FAILED_PROVIDERS:
        res = _call_openai_compat_instructor(
            base_url=os.environ.get("GROQ_BASE_URL", "https://api.groq.com/openai/v1"),
            api_key=groq_key,
            model=os.environ.get("GROQ_MODEL", "llama-3.3-70b-versatile"),
            prompt=prompt,
            response_model=response_model,
            timeout=8.0,
        )
        if res is not None:
            return res
        _FAILED_PROVIDERS.add("groq")

    # 4. xAI Grok API
    grok_key = os.environ.get("XAI_API_KEY") or os.environ.get("GROK_API_KEY")
    if not _is_placeholder_key(grok_key) and "xai_grok" not in _FAILED_PROVIDERS:
        res = _call_openai_compat_instructor(
            base_url=os.environ.get("XAI_BASE_URL", "https://api.x.ai/v1"),
            api_key=grok_key,
            model=os.environ.get("GROK_MODEL", "grok-3-mini"),
            prompt=prompt,
            response_model=response_model,
            timeout=8.0,
        )
        if res is not None:
            return res
        _FAILED_PROVIDERS.add("xai_grok")

    # 5. OpenAI API
    openai_key = os.environ.get("OPENAI_API_KEY")
    if not _is_placeholder_key(openai_key) and "openai" not in _FAILED_PROVIDERS:
        res = _call_openai_compat_instructor(
            base_url=os.environ.get("OPENAI_BASE_URL", "https://api.openai.com/v1"),
            api_key=openai_key,
            model=os.environ.get("OPENAI_MODEL", "gpt-4o-mini"),
            prompt=prompt,
            response_model=response_model,
            timeout=8.0,
        )
        if res is not None:
            return res
        _FAILED_PROVIDERS.add("openai")

    # 6. Local Ollama via instructor + pydantic
    if "ollama" not in _FAILED_PROVIDERS:
        if response_model is not None:
            inst_res = _call_ollama_instructor(prompt, response_model)
            if inst_res is not None:
                return inst_res.model_dump()

        ollama_host = os.environ.get("OLLAMA_HOST", "http://127.0.0.1:11434").rstrip("/")
        ollama_model = _detect_ollama_model()
        if ollama_model:
            body = json.dumps({
                "model": ollama_model,
                "prompt": prompt,
                "format": "json",
                "stream": False,
            }).encode("utf-8")
            try:
                req = urllib.request.Request(f"{ollama_host}/api/generate", data=body, headers={"Content-Type": "application/json"})
                with urllib.request.urlopen(req, timeout=8) as resp:
                    data = json.loads(resp.read().decode("utf-8"))
                parsed = json.loads(data["response"])
                if response_model is not None:
                    return response_model.model_validate(parsed).model_dump()
                return parsed
            except Exception:
                _FAILED_PROVIDERS.add("ollama")

    return None


def llm_understand_sheet_schema(sheet_name: str, rows_preview: list[list], image_cols: list[int]) -> dict | None:
    """
    Ask configured LLM (Gemini / NVIDIA NIM / Groq / Grok / OpenAI / local Ollama via instructor+pydantic)
    to inspect a sheet's raw preview rows and return verified column roles & metadata.
    """
    if not get_active_llm_providers():
        return None

    prompt = (
        "You are an expert freight & customs Excel parser for Chinese packing lists.\n"
        f"Sheet Name: {sheet_name}\n"
        f"Columns containing images (1-based): {image_cols}\n"
        "Inspect the row preview below (1-based row_idx and non-empty [col_1based, value] pairs) "
        "and return JSON with keys:\n"
        "  header_rows: [int], data_start_row: int,\n"
        "  columns: mapping canonical roles (sr_no, mark_ctn, ctn, pcs_per_ctn, total_pcs, "
        "l_cm, b_cm, h_cm, dims_str, unit_cbm, total_cbm, unit_gw, total_gw, net_wt, "
        "item_name_en, item_name_cn, description, model_no, material, image) -> col_1based int,\n"
        "  cn_name: str, en_name: str, marka: str\n"
        "NEVER map numeric L/W/H or CTN No. columns to item_name.\n\n"
        f"Preview:\n{json.dumps(rows_preview, ensure_ascii=False)}"
    )
    return _call_external_llm_json(prompt, response_model=LLMSheetSchemaResponse)


def llm_translate_items_batch(items: list[dict]) -> dict[int, dict]:
    """
    Fast, cached, parallel batch LLM translation/classification via instructor + pydantic across
    Gemini / NVIDIA NIM / Groq / Grok / OpenAI / Ollama.
    Deduplicates identical items and caches results on disk for speed & reliability.
    Returns {index: {english_name, hsn_code, uqc}} or empty dict if no external LLM is active.
    """
    if not items or not get_active_llm_providers():
        return {}

    cache = _get_translation_cache()
    out: dict[int, dict] = {}
    unique_keys: list[tuple[str, dict]] = []
    key_to_indices: dict[str, list[int]] = {}

    for i, it in enumerate(items):
        cn = str(it.get("cn_name", "") or "").strip()
        raw = str(it.get("raw_name", "") or "").strip()
        desc = str(it.get("description", "") or "").strip()
        mat = str(it.get("material", "") or "").strip()
        ckey = f"{cn}||{raw}||{desc}||{mat}"
        if ckey in cache:
            out[i] = cache[ckey]
            continue
        if ckey not in key_to_indices:
            key_to_indices[ckey] = []
            unique_keys.append((ckey, {"cn": cn, "raw": raw, "desc": desc, "mat": mat}))
        key_to_indices[ckey].append(i)

    if not unique_keys:
        return out

    # Process unique items in parallel chunks of 30
    chunks = [unique_keys[s : s + 30] for s in range(0, len(unique_keys), 30)]

    def _run_chunk(chunk: list[tuple[str, dict]]) -> list[tuple[str, dict]]:
        payload = [{"idx": idx, **item_d} for idx, (_, item_d) in enumerate(chunk)]
        prompt = (
            "Translate each Chinese cargo packing list item to a concise uppercase English Customs Invoice Name, "
            "probable 8-digit Indian Customs HSN/CTH code, and UQC (PCS/KGS/SET).\n"
            "Return JSON: {\"items\": [{\"idx\": int, \"english_name\": str, \"hsn_code\": str, \"uqc\": str}]}.\n"
            f"Input:\n{json.dumps(payload, ensure_ascii=False)}"
        )
        res = _call_external_llm_json(prompt, response_model=LLMItemTranslationBatch)
        resolved = []
        if res and isinstance(res.get("items"), list):
            for row in res["items"]:
                if isinstance(row, dict) and "idx" in row:
                    c_idx = int(row["idx"])
                    if 0 <= c_idx < len(chunk):
                        ckey = chunk[c_idx][0]
                        val = {
                            "english_name": norm_text(row.get("english_name")),
                            "hsn_code": str(row.get("hsn_code") or "").strip(),
                            "uqc": norm_text(row.get("uqc")) or "PCS",
                        }
                        if val["english_name"]:
                            resolved.append((ckey, val))
        return resolved

    with ThreadPoolExecutor(max_workers=min(4, len(chunks))) as pool:
        for chunk_res in pool.map(_run_chunk, chunks):
            for ckey, val in chunk_res:
                cache[ckey] = val
                for orig_i in key_to_indices.get(ckey, []):
                    out[orig_i] = val

    _save_translation_cache()
    return out
