"""
Local-Only WhatsApp Web QR Vector Bot (NEVER deployed/run on Vercel)
--------------------------------------------------------------------
1. Launches a persistent Chromium session (`ml_customs/data/whatsapp_session/`) at
   https://web.whatsapp.com and streams live state + scannable QR image to
   `ml_customs/data/whatsapp_qr_status.json` & `whatsapp_qr.png` for the private `/whatsapp` page.
2. Monitors BOTH unread chats in `#pane-side` AND the currently open chat window
   (extracting BOTH trailing message text bubbles and incoming product/receipt image screenshots).
3. Sends query to local ML Hub (`/api/local/whatsapp-ml` on 127.0.0.1:3099 / :3000):
   - STRICT ZERO-LEAK & CONFIDENCE GATE: Only replies if ML Mode is ON AND confidence >= threshold (0.72)
     and message contains ZERO private data (cost, container actuals, B/L, destination, route, rate).
   - If unclear or private -> stays 100% SILENT (NO REPLY) & pushes Private Employee Assist to `/whatsapp`!
   - ANTI-BAN HUMAN BEHAVIOR: Natural read pause (3.5s–8s) + realistic keystroke-by-keystroke typing cadence.
   - PASSIVE + MANUAL LEARNING: Watches human operator replies OR manual replies queued from `/whatsapp`.
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
import random
import re
import signal
import sys
import time
import urllib.request
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

if hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdout.reconfigure(line_buffering=True)
        sys.stderr.reconfigure(line_buffering=True)
    except Exception:
        pass

from ml_customs.database import DATA_STORE_DIR, DB_PATH, get_conn, init_db
from ml_customs.daemon_24x7 import _load_dotenv_if_present

SESSION_DIR = os.path.join(DATA_STORE_DIR, "whatsapp_session")
BOT_STATE_PATH = os.path.join(DATA_STORE_DIR, "whatsapp_bot_state.json")
QR_STATUS_PATH = os.path.join(DATA_STORE_DIR, "whatsapp_qr_status.json")
QR_IMAGE_PATH = os.path.join(DATA_STORE_DIR, "whatsapp_qr.png")
BOT_CONFIG_PATH = os.path.join(DATA_STORE_DIR, "whatsapp_bot_config.json")
BOT_PID_PATH = os.path.join(DATA_STORE_DIR, "whatsapp_bot.pid")
MANUAL_OUTBOX_PATH = os.path.join(DATA_STORE_DIR, "whatsapp_manual_outbox.json")
NOTIFICATION_QUEUE_PATH = os.path.join(DATA_STORE_DIR, "whatsapp_notification_queue.json")
KNOWN_CHATS_PATH = os.path.join(DATA_STORE_DIR, "whatsapp_known_chats.json")
GROUP_INTEL_PATH = os.path.join(DATA_STORE_DIR, "whatsapp_group_intelligence.json")
BROADCAST_LOG_PATH = os.path.join(DATA_STORE_DIR, "whatsapp_broadcast_log.json")
BROADCAST_CAMPAIGN_PATH = os.path.join(DATA_STORE_DIR, "whatsapp_broadcast_campaign.json")
MEMBER_REACH_HISTORY_PATH = os.path.join(DATA_STORE_DIR, "whatsapp_member_reach_history.json")
DEVELOPER_RULES_CONFIG_PATH = os.path.join(DATA_STORE_DIR, "developer_whatsapp_rules_config.json")
HUMAN_CONVO_COOLDOWN_1ON1_SEC = 180
GROUP_CONVO_COOLDOWN_SEC = 300
ANTI_BAN_HOURLY_CAP = 85
ANTI_BAN_DAILY_CAP = 550
ANTI_BAN_BROADCAST_HOURLY_CAP = 65
ANTI_BAN_BROADCAST_DAILY_CAP = 450


def _load_developer_rules_config() -> Dict[str, Any]:
    cfg = {
        "cooldown1on1Sec": HUMAN_CONVO_COOLDOWN_1ON1_SEC,
        "cooldownGroupSec": GROUP_CONVO_COOLDOWN_SEC,
        "waitWhenHumanConversing": True,
        "onlyReplyWhenCapable": True,
    }
    if os.path.exists(DEVELOPER_RULES_CONFIG_PATH):
        try:
            raw = json.load(open(DEVELOPER_RULES_CONFIG_PATH, "r", encoding="utf-8"))
            if isinstance(raw, dict):
                c1 = int(raw.get("cooldown1on1Sec") or HUMAN_CONVO_COOLDOWN_1ON1_SEC)
                cg = int(raw.get("cooldownGroupSec") or GROUP_CONVO_COOLDOWN_SEC)
                cfg["cooldown1on1Sec"] = max(30, min(3600, c1))
                cfg["cooldownGroupSec"] = max(30, min(3600, cg))
                cfg["waitWhenHumanConversing"] = bool(raw.get("waitWhenHumanConversing", True))
                cfg["onlyReplyWhenCapable"] = bool(raw.get("onlyReplyWhenCapable", True))
        except Exception:
            pass
    return cfg


def _get_latest_bubble_epoch(bubbles: Optional[List[Dict[str, Any]]]) -> Optional[float]:
    for b in reversed(bubbles or []):
        ts = _parse_pre_plain_epoch(str(b.get("prePlain") or ""))
        if ts is not None:
            return ts
    return None


def _detect_active_1on1_human_convo(
    bubbles: Optional[List[Dict[str, Any]]],
    bot_sent_prefixes: Set[str],
    cooldown_sec: int,
    now_ts: Optional[float] = None,
) -> tuple[bool, float, str]:
    """
    Returns (is_active, last_activity_ts, reason) when two humans (operator + client) are
    actively conversing in a 1-on-1 chat and less than `cooldown_sec` (default 180s) has
    elapsed since the latest message.
    """
    if not bubbles:
        return False, 0.0, ""
    now_val = float(now_ts if now_ts is not None else time.time())
    last_ts = _get_latest_bubble_epoch(bubbles)
    if last_ts is None:
        return False, 0.0, ""
    age_since_last = max(0.0, now_val - last_ts)
    if age_since_last >= float(cooldown_sec):
        return False, last_ts, "cooldown_elapsed"

    recent = list(bubbles[-10:])
    last_human_out_ts: Optional[float] = None
    has_non_bot_out = False
    for b in recent:
        if b.get("dir") != "out":
            continue
        txt_norm = re.sub(r"\s+", " ", str(b.get("text") or "").strip().lower())[:72]
        if txt_norm and txt_norm in bot_sent_prefixes:
            continue
        has_non_bot_out = True
        bts = _parse_pre_plain_epoch(str(b.get("prePlain") or ""))
        if bts is not None:
            last_human_out_ts = bts

    if not has_non_bot_out:
        return False, last_ts, ""
    if last_human_out_ts is not None and (now_val - last_human_out_ts) > 900.0:
        return False, last_ts, ""
    return True, last_ts, "active_1on1_human_convo"


def _norm_title_cmp(s: str) -> str:
    cleaned = re.sub(r"[\u200b-\u200f\ufeff\xa0]+", " ", str(s or ""))
    return re.sub(r"\s+", " ", cleaned).strip().lower()


def _norm_alnum_cmp(s: str) -> str:
    return re.sub(r"[^\w\u4e00-\u9fff\u0900-\u097f]+", " ", _norm_title_cmp(s)).strip()


def _ensure_sqlite_wa_table() -> None:
    init_db(DB_PATH)
    conn = get_conn(DB_PATH)
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS whatsapp_qa_vectors (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            chat_key TEXT NOT NULL,
            sender_name TEXT,
            question_text TEXT,
            reply_text TEXT,
            reply_source TEXT,
            confidence REAL,
            learned_from_human INTEGER DEFAULT 0,
            created_at TEXT
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS whatsapp_chat_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            chat_key TEXT NOT NULL,
            direction TEXT,
            message_type TEXT,
            message_text TEXT,
            synced_at TEXT
        )
        """
    )
    clear_marker = os.path.join(DATA_STORE_DIR, ".clear_sqlite_wa_history")
    if os.path.exists(clear_marker):
        try:
            conn.execute("DELETE FROM whatsapp_chat_history")
            conn.execute("DELETE FROM whatsapp_qa_vectors")
            os.remove(clear_marker)
        except Exception:
            pass
    conn.commit()
    conn.close()


def _write_json_atomic(path: str, payload: Any) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp_path = f"{path}.tmp.{os.getpid()}"
    with open(tmp_path, "w", encoding="utf-8") as fp:
        json.dump(payload, fp, ensure_ascii=False, indent=2)
    os.replace(tmp_path, path)


def _load_active_broadcast_campaign() -> Optional[Dict[str, Any]]:
    if not os.path.exists(BROADCAST_CAMPAIGN_PATH):
        return None
    try:
        data = json.load(open(BROADCAST_CAMPAIGN_PATH, "r", encoding="utf-8"))
        if isinstance(data, dict) and data.get("status") == "active" and str(data.get("templateText") or "").strip():
            return data
    except Exception:
        pass
    return None


def _mark_campaign_completed_if_done(queue: List[Dict[str, Any]]) -> None:
    try:
        if not os.path.exists(BROADCAST_CAMPAIGN_PATH):
            return
        camp = json.load(open(BROADCAST_CAMPAIGN_PATH, "r", encoding="utf-8"))
        if not isinstance(camp, dict) or camp.get("status") != "active":
            return
        has_pending = any(str(j.get("kind") or "") == "PUBLIC_BROADCAST" for j in queue)
        if not has_pending:
            camp["status"] = "completed"
            camp["completedAt"] = datetime.now(timezone.utc).isoformat()
            _write_json_atomic(BROADCAST_CAMPAIGN_PATH, camp)
    except Exception:
        pass


def _upsert_broadcast_log(
    job: Dict[str, Any],
    status: str,
    reason: str,
    inbound_prioritized: bool = False,
    covered_by_group: str = "",
    skip_category: str = "",
) -> Optional[int]:
    try:
        logs: List[Dict[str, Any]] = []
        if os.path.exists(BROADCAST_LOG_PATH):
            try:
                loaded = json.load(open(BROADCAST_LOG_PATH, "r", encoding="utf-8"))
                if isinstance(loaded, list):
                    logs = loaded
            except Exception:
                logs = []
        job_id = str(job.get("jobId") or "")
        campaign_id = str(job.get("campaignId") or "")
        is_group = str(job.get("targetType") or "") == "group" or bool(job.get("isGroup"))
        phone = "" if is_group else str(job.get("phone") or "").strip()
        clean_digits = re.sub(r"\D", "", phone)[-10:]
        name = str(job.get("name") or job.get("chatKey") or phone or "Unknown").strip()
        now_iso = datetime.now(timezone.utc).isoformat()

        sent_order: Optional[int] = None
        if status == "sent":
            existing_sent = [
                int(r.get("sentOrder") or 0)
                for r in logs
                if r.get("status") == "sent" and (not campaign_id or str(r.get("campaignId") or "") == campaign_id)
            ]
            # If this exact jobId already got a sentOrder, preserve it; otherwise assign sequential #1, #2, #3...
            cur_row = next((r for r in logs if job_id and str(r.get("jobId") or "") == job_id), None)
            if cur_row and cur_row.get("sentOrder"):
                sent_order = int(cur_row["sentOrder"])
            else:
                sent_order = (max(existing_sent) if existing_sent else 0) + 1

        entry = {
            "jobId": job_id or f"bc_{int(time.time())}_{'grp' if is_group else clean_digits}",
            "campaignId": campaign_id,
            "targetType": "group" if is_group else "contact",
            "name": name,
            "phone": phone,
            "groupJid": str(job.get("groupJid") or ""),
            "chatKey": str(job.get("chatKey") or name),
            "priorityTier": int(job.get("priorityTier") or (1 if is_group else 4)),
            "priorityLabel": str(
                job.get("priorityLabel")
                or ("Group Chat (1st)" if is_group else "Chatted + Active" if int(job.get("priorityTier") or 4) == 2 else "Saved Contact" if int(job.get("priorityTier") or 4) == 3 else "DB / Other")
            ),
            "hasIncomingText": bool(job.get("hasIncomingText")),
            "isSavedContact": bool(job.get("isSavedContact")),
            "languageStyle": str(job.get("languageStyle") or ""),
            "preferredLang": str(job.get("preferredLang") or ""),
            "messagePreview": str(job.get("messageText") or "")[:140],
            "status": status,
            "sentOrder": sent_order,
            "inboundPrioritized": bool(inbound_prioritized or job.get("inboundPrioritized")),
            "coveredByGroup": str(covered_by_group or job.get("coveredByGroup") or ""),
            "skipCategory": str(skip_category or job.get("skipCategory") or ("covered_by_group" if covered_by_group else "")),
            "reason": reason[:160],
            "queuedAt": str(job.get("queuedAt") or now_iso),
            "processedAt": now_iso,
        }
        updated = False
        if job_id:
            for idx, row in enumerate(logs):
                if str(row.get("jobId") or "") == job_id:
                    # Never downgrade an already-sent entry to not_sent
                    if row.get("status") == "sent" and status == "not_sent":
                        return row.get("sentOrder")
                    logs[idx] = {**row, **entry}
                    updated = True
                    break
        if not updated:
            logs.insert(0, entry)
        _write_json_atomic(BROADCAST_LOG_PATH, logs[:5000])
        return sent_order
    except Exception:
        return None


CORE_BROADCAST_STYLES = ("hindi", "hinglish", "casual_english", "proper_english")
BROADCAST_LANGUAGE_STYLES = CORE_BROADCAST_STYLES + ("chinese", "tamil", "punjabi")

_STYLE_LABELS = {
    "hindi": "Hindi (हिंदी)",
    "hinglish": "Hinglish",
    "casual_english": "Casual English",
    "proper_english": "Proper English",
    "chinese": "Chinese (简体中文)",
    "tamil": "Tamil (தமிழ்)",
    "punjabi": "Punjabi (ਪੰਜਾਬੀ)",
}

_STYLE_PROMPTS = {
    "hindi": (
        "Write in natural, polite conversational Hindi using Devanagari script (हिंदी लिपि, e.g. नमस्कार / हलो). "
        "Keep brand names, tracking IDs, codes, all digits (0-9), and URLs strictly in English/digits unchanged."
    ),
    "hinglish": (
        "Write in friendly Indian Hinglish (Hindi words written cleanly in Roman/English letters mixed with simple business English; "
        "do NOT add extra greetings before the client's name). Keep all numbers, codes, and URLs strictly unchanged."
    ),
    "casual_english": (
        "Write in warm, approachable casual English with short natural sentences and everyday phrasing. "
        "Keep all numbers, codes, and URLs strictly unchanged."
    ),
    "proper_english": (
        "Write in polished, formal proper Business English with courteous phrasing, complete grammar, and a respectful sign-off. "
        "Keep all numbers, codes, and URLs strictly unchanged."
    ),
    "chinese": (
        "Translate faithfully into polite Simplified Chinese (简体中文). Keep brand names, tracking IDs, codes, digits (0-9), and URLs verbatim."
    ),
    "tamil": (
        "Translate faithfully and concisely into polite Tamil (தமிழ்). Do NOT invent new words or commentary. Keep tracking IDs, codes, digits (0-9), and URLs verbatim."
    ),
    "punjabi": (
        "Translate faithfully and warmly into polite Punjabi using Gurmukhi script (ਪੰਜਾਬੀ). Do NOT leave the body untranslated or add notes. Keep tracking IDs, codes, digits (0-9), and URLs verbatim."
    ),
}


def _resolve_broadcast_language_style(job: Dict[str, Any], seed_num: int) -> str:
    explicit = str(job.get("languageStyle") or "").strip().lower()
    if explicit in BROADCAST_LANGUAGE_STYLES:
        return explicit
    pref = str(job.get("preferredLang") or "").strip().lower()
    if pref in ("zh", "chinese"):
        return "chinese"
    if pref in ("ta", "tamil"):
        return "tamil"
    if pref in ("pa", "punjabi"):
        return "punjabi"
    if pref in ("hi", "hindi"):
        return "hindi"
    if pref == "hinglish":
        return "hinglish"
    if pref in ("en_formal", "proper_english", "formal", "proper"):
        return "proper_english"
    if pref in ("en", "english", "casual_english", "casual"):
        return "casual_english"
    mode = str(job.get("languageMode") or "").strip().lower()
    if mode in BROADCAST_LANGUAGE_STYLES:
        return mode
    return CORE_BROADCAST_STYLES[seed_num % len(CORE_BROADCAST_STYLES)]


def _preserves_broadcast_facts(source_text: str, candidate_text: str) -> bool:
    for u in re.findall(r"https?://[^\s]+", source_text, flags=re.I):
        if u not in candidate_text:
            return False
    for d in re.findall(r"[0-9]{2,}", source_text):
        if d not in candidate_text:
            return False
    for code in re.findall(r"\b[A-Z]{2,}[0-9]{2,}[A-Z0-9-]*\b", source_text):
        if code not in candidate_text:
            return False
    return True


_OLLAMA_REACHABLE_CACHE: Dict[str, Any] = {"ts": 0.0, "ok": True, "model": ""}


def _is_ollama_reachable(ollama_url: str) -> bool:
    now = time.time()
    if now - float(_OLLAMA_REACHABLE_CACHE.get("ts", 0.0)) < 60.0:
        return bool(_OLLAMA_REACHABLE_CACHE.get("ok", True))
    ok = False
    chosen_model = ""
    try:
        req = urllib.request.Request(f"{ollama_url}/api/tags", method="GET")
        with urllib.request.urlopen(req, timeout=2.0) as resp:
            ok = 200 <= int(getattr(resp, "status", 200)) < 500
            if ok:
                payload = json.loads(resp.read().decode("utf-8", errors="ignore"))
                names = [str(m.get("name") or "").strip() for m in (payload.get("models") or []) if m.get("name")]
                chat_names = [n for n in names if not re.search(r"embed|nomic-embed|bge-|mxbai-embed", n, re.I)]
                env_m = str(os.environ.get("OLLAMA_CHAT_MODEL") or os.environ.get("OLLAMA_MODEL") or "").strip()
                prefs = ([env_m] if env_m else []) + ["gemma4:e4b", "gemma3:4b", "gemma4:e2b", "gemma2:2b"]
                for p in prefs:
                    hit = next((n for n in chat_names if n.lower() == p.lower() or n.lower().startswith(p.lower())), "")
                    if hit:
                        chosen_model = hit
                        break
                if not chosen_model and chat_names:
                    chosen_model = chat_names[0]
    except Exception:
        ok = False
    _OLLAMA_REACHABLE_CACHE["ts"] = now
    _OLLAMA_REACHABLE_CACHE["ok"] = ok
    _OLLAMA_REACHABLE_CACHE["model"] = chosen_model
    return ok


def _format_owner_contact_ref(raw_owner_phone: str, seed_num: int) -> str:
    """Formats connected WhatsApp number with varied +91, 91, +, and spacing so anti-spam filters cannot fingerprint it."""
    digits = re.sub(r"\D", "", str(raw_owner_phone or ""))
    if not digits:
        return ""
    last10 = digits[-10:] if len(digits) >= 10 else digits
    cc_num = digits[:-10] if len(digits) > 10 else "91"
    p5a, p5b = (last10[:5], last10[5:]) if len(last10) == 10 else (last10, "")
    p4a, p3b, p3c = (last10[:4], last10[4:7], last10[7:]) if len(last10) == 10 else (last10, "", "")
    variants = [
        f"+{cc_num} {p5a} {p5b}" if p5b else f"+{digits}",
        f"{cc_num} {p5a} {p5b}" if p5b else digits,
        f"+{p5a} {p5b}" if p5b else f"+{digits}",
        f"+{cc_num}-{p5a}-{p5b}" if p5b else f"+{digits}",
        f"{cc_num}-{p4a} {p3b} {p3c}" if p3c else digits,
        f"+{cc_num} {p4a} {p3b}{p3c}" if p3c else f"+{digits}",
        f"+ {cc_num} {p5a}  {p5b}" if p5b else f"+ {digits}",
        f"{p5a} {p5b}" if p5b else digits,
        f"+{cc_num} {p4a} {p3b} {p3c}" if p3c else f"+{digits}",
        f"{cc_num} {last10}",
    ]
    return variants[abs(seed_num) % len(variants)].strip()


def _personalize_broadcast_before_send(job: Dict[str, Any], seed_num: int, owner_phone: str = "") -> str:
    """Uses Local Ollama + 7-language history-aware rotation + connected WhatsApp Contact Reference with varied spacing while keeping facts 100% intact."""
    base_tpl = str(job.get("templateText") or job.get("messageText") or "").strip()
    pre_msg = str(job.get("messageText") or base_tpl).strip()
    if not base_tpl:
        return pre_msg

    style = _resolve_broadcast_language_style(job, seed_num)
    job["languageStyle"] = style

    is_group = str(job.get("targetType") or "") == "group" or bool(job.get("isGroup"))
    # Contact Reference ALWAYS uses the connected WhatsApp number (never recipient phone or 9266120876)
    owner_digits = re.sub(r"\D", "", str(owner_phone or job.get("contactRefPhone") or ""))
    if owner_digits.endswith("9266120876") and not str(owner_phone or "").strip():
        owner_digits = ""
    spaced_phone = _format_owner_contact_ref(owner_digits, seed_num) if owner_digits else ""
    last10 = owner_digits[-10:] if len(owner_digits) >= 10 else owner_digits
    p1 = last10[:5] if len(last10) == 10 else last10

    name_raw = str(job.get("name") or job.get("chatKey") or "").strip()
    is_named = bool(name_raw) and not re.match(r"^\+?\d[\d\s\-().]{6,}$", name_raw) and "@g.us" not in name_raw.lower()
    unnamed_map = {
        "hindi": "सभी सदस्य" if is_group else "सर",
        "hinglish": "Team" if is_group else "Sir",
        "casual_english": "Everyone" if is_group else "Sir",
        "proper_english": "Team Members" if is_group else "Valued Client",
        "chinese": "各位" if is_group else "先生/女士",
        "tamil": "அனைவருக்கும்" if is_group else "சார்",
        "punjabi": "ਸਭ ਨੂੰ" if is_group else "ਜੀ",
    }
    display_name = name_raw if is_named else unnamed_map.get(style, "Team" if is_group else "Sir")

    # Mix Devanagari Namaskar/हलो and Roman Namaskar/Hello naturally across recipients
    gap = "\n\n" if seed_num % 2 == 0 else "\n"
    greet_map = {
        "hindi": ("नमस्कार", "हलो", "नमस्ते", "हलो जी")[seed_num % 4],
        "hinglish": ("Namaskar", "Hello", "Namaste", "Hello ji")[seed_num % 4],
        "casual_english": ("Hello", "Hi", "Hey", "Namaskar")[seed_num % 4],
        "proper_english": ("Dear", "Hello", "Greetings", "Respected")[seed_num % 4],
        "chinese": ("您好", "你好")[seed_num % 2],
        "tamil": ("வணக்கம்", "ஹலோ")[seed_num % 2],
        "punjabi": ("ਸਤ ਸ੍ਰੀ ਅਕਾਲ", "ਹੈਲੋ ਜੀ")[seed_num % 2],
    }
    greet = greet_map.get(style, "Hello")
    signoff_map = {
        "hindi": "सादर, यूएस इंटरनेशनल लॉजिस्टिक्स",
        "hinglish": "Thanks — US International Logistic",
        "casual_english": "Best, US International Logistic",
        "proper_english": "Warm regards,\nUS International Logistics",
        "chinese": "谢谢 — US International Logistics",
        "tamil": "நன்றி — US International Logistics",
        "punjabi": "ਧੰਨਵਾਦ — US International Logistics",
    }
    ref_line = f"Contact Ref: {spaced_phone}" if spaced_phone else ""
    if job.get("wasPersonalized") and job.get("usesOwnerContactRef") and str(job.get("languageStyle") or "") == style and pre_msg:
        fallback_msg = pre_msg
    elif is_group:
        if seed_num % 3 == 0:
            fallback_msg = f"{greet} टीम ({display_name}),{gap}{base_tpl}{gap}{ref_line + ' • ' if ref_line else ''}{signoff_map[style]}"
        elif seed_num % 3 == 1:
            fallback_msg = f"{greet} everyone — {display_name}:{gap}{base_tpl}{gap}[ {ref_line or signoff_map[style]} ]"
        else:
            fallback_msg = f"{base_tpl}{gap}{greet} {display_name}{' | ' + ref_line if ref_line else ''}\n{signoff_map[style]}"
    elif seed_num % 3 == 0:
        fallback_msg = f"{greet} {display_name},{gap}{base_tpl}{gap}{ref_line + ' • ' if ref_line else ''}{signoff_map[style]}"
    elif seed_num % 3 == 1:
        fallback_msg = f"{greet} {display_name},{gap}{base_tpl}{gap}[ {ref_line or signoff_map[style]} ]"
    else:
        fallback_msg = f"{base_tpl}{gap}{greet} {display_name}{' | ' + ref_line if ref_line else ''}\n{signoff_map[style]}"

    ollama_url = str(os.environ.get("OLLAMA_URL") or "http://127.0.0.1:11434").rstrip("/")
    if not _is_ollama_reachable(ollama_url):
        return fallback_msg
    ollama_model = str(
        _OLLAMA_REACHABLE_CACHE.get("model")
        or os.environ.get("OLLAMA_CHAT_MODEL")
        or os.environ.get("OLLAMA_MODEL")
        or "gemma4:e4b"
    ).strip()
    try:
        ref_instr = (
            f"Include Contact Reference '{spaced_phone}' naturally at the bottom/sign-off (never use any personal recipient phone number). "
            if spaced_phone
            else "Do NOT invent any phone numbers. "
        )
        audience_instr = (
            f"Address WhatsApp group '{display_name}' politely as a group/team."
            if is_group
            else f"Address recipient '{display_name}' politely."
        )
        sys_prompt = (
            f"Target style: {_STYLE_LABELS[style]}. {_STYLE_PROMPTS[style]} "
            f"{audience_instr} {ref_instr}"
            "STRICT RULES: 1) Preserve the EXACT meaning plus EVERY digit sequence (0-9), receipt/tracking code, date, price, and URL 100% verbatim in ASCII digits/characters. "
            "2) Return ONLY the ready-to-send WhatsApp message in the target style, with ZERO preamble, notes, quotes, or markdown fences."
        )
        req_body = json.dumps({
            "model": ollama_model,
            "messages": [
                {"role": "system", "content": sys_prompt},
                {"role": "user", "content": f"Original broadcast message:\n{base_tpl}"},
            ],
            "stream": False,
            "keep_alive": "15m",
            "options": {"temperature": 0.4, "num_predict": 260, "num_ctx": 4096},
        }).encode("utf-8")
        req = urllib.request.Request(
            f"{ollama_url}/api/chat",
            data=req_body,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=12.0) as resp:
            raw_json = json.loads(resp.read().decode("utf-8", errors="ignore"))
            ai_txt = str((raw_json.get("message") or {}).get("content") or "").strip().strip('"').strip("'")
            ai_txt = re.split(r"\n+\s*(?:please note:|note:|this response adheres)", ai_txt, maxsplit=1, flags=re.I)[0].strip()
            ratio = len(ai_txt) / max(1, len(base_tpl))
            script_rx_map = {
                "hindi": r"[\u0900-\u097F]",
                "chinese": r"[\u4E00-\u9FFF]",
                "tamil": r"[\u0B80-\u0BFF]",
                "punjabi": r"[\u0A00-\u0A7F]",
            }
            script_ok = style not in script_rx_map or bool(re.search(script_rx_map[style], ai_txt))
            if (
                ai_txt
                and 0.45 <= ratio <= 2.75
                and script_ok
                and not ai_txt.lower().startswith(("here is", "sure,", "certainly", "note:", "please note"))
                and "this response adheres" not in ai_txt.lower()
                and "```" not in ai_txt
                and "9266120876" not in re.sub(r"\D", "", ai_txt)
                and _preserves_broadcast_facts(base_tpl, ai_txt)
            ):
                if spaced_phone and last10 and not any(seg in re.sub(r"\D", "", ai_txt) for seg in (last10, p1) if seg):
                    ai_txt = f"{ai_txt}\nContact Ref: {spaced_phone}" if seed_num % 2 == 0 else f"Contact: {spaced_phone}\n{ai_txt}"
                if is_named and display_name.lower() not in ai_txt.lower():
                    ai_txt = f"{greet} {display_name},{gap}{ai_txt}"
                return ai_txt
    except Exception:
        pass
    return fallback_msg


def _load_bot_config() -> Dict[str, Any]:
    default_sync = str(os.environ.get("WHATSAPP_DATA_SYNC_MODE", "sync_all") or "sync_all").strip().lower()
    cfg = {
        "mlModeEnabled": True,
        "confidenceThreshold": 0.72,
        "passiveLearnEnabled": True,
        "billingGroupName": "bill",
        "loginMode": os.environ.get("WHATSAPP_LOGIN_MODE", "qr"),
        "pairingPhone": os.environ.get("WHATSAPP_PAIRING_PHONE", ""),
        "dataSyncMode": "no_copy" if default_sync == "no_copy" else "sync_all",
    }
    if os.path.exists(BOT_CONFIG_PATH):
        try:
            loaded = json.load(open(BOT_CONFIG_PATH, "r", encoding="utf-8"))
            if isinstance(loaded, dict):
                cfg["mlModeEnabled"] = bool(loaded.get("mlModeEnabled", True))
                cfg["confidenceThreshold"] = float(loaded.get("confidenceThreshold", 0.72))
                cfg["passiveLearnEnabled"] = bool(loaded.get("passiveLearnEnabled", True))
                cfg["billingGroupName"] = str(loaded.get("billingGroupName", "bill") or "bill").strip()
                cfg["loginMode"] = str(loaded.get("loginMode", cfg["loginMode"]) or "qr").strip().lower()
                cfg["pairingPhone"] = str(loaded.get("pairingPhone", cfg["pairingPhone"]) or "").strip()
                raw_sync = str(loaded.get("dataSyncMode", cfg["dataSyncMode"]) or "sync_all").strip().lower()
                cfg["dataSyncMode"] = "no_copy" if raw_sync == "no_copy" else "sync_all"
        except Exception:
            pass
    return cfg


def _load_qr_status_events() -> List[Dict[str, Any]]:
    if os.path.exists(QR_STATUS_PATH):
        try:
            data = json.load(open(QR_STATUS_PATH, "r", encoding="utf-8"))
            if isinstance(data, dict) and isinstance(data.get("events"), list):
                return data["events"][-50:]
        except Exception:
            pass
    return []


def _write_qr_status(
    status: str,
    detail: str = "",
    qr_png_bytes: Optional[bytes] = None,
    events: Optional[List[Dict[str, Any]]] = None,
    pending_human: Optional[Dict[str, Any]] = None,
    pairing_code: Optional[str] = None,
    login_mode: str = "qr",
    data_sync_mode: str = "sync_all",
    account_owner_phone: str = "",
    account_owner_name: str = "",
    connected_at: str = "",
    sync_progress: str = "",
    page_hint: str = "",
) -> None:
    os.makedirs(DATA_STORE_DIR, exist_ok=True)
    if qr_png_bytes:
        tmp_img = QR_IMAGE_PATH + ".tmp"
        with open(tmp_img, "wb") as img_fp:
            img_fp.write(qr_png_bytes)
        os.replace(tmp_img, QR_IMAGE_PATH)
    elif status in ("connected", "syncing") and os.path.exists(QR_IMAGE_PATH):
        try:
            os.remove(QR_IMAGE_PATH)
        except Exception:
            pass

    existing_events = events if events is not None else _load_qr_status_events()
    pending_list = []
    if pending_human:
        for k, v in list(pending_human.items())[-15:]:
            pending_list.append({
                "chatKey": k,
                "question": v.get("question", ""),
                "ts": v.get("ts", 0),
                "confidence": v.get("confidence", 0),
                "employeeInternalContext": v.get("employeeInternalContext", ""),
                "employeeSuggestedDraft": v.get("employeeSuggestedDraft", ""),
            })

    payload = {
        "status": status,
        "detail": detail,
        "hasQrImage": bool(qr_png_bytes or (status == "qr_ready" and os.path.exists(QR_IMAGE_PATH))),
        "pairingCode": "" if status in ("connected", "syncing") else (pairing_code or ""),
        "loginMode": login_mode or "qr",
        "dataSyncMode": "no_copy" if data_sync_mode == "no_copy" else "sync_all",
        "accountOwnerPhone": account_owner_phone or "",
        "accountOwnerName": account_owner_name or "",
        "connectedAt": connected_at or "",
        "syncProgress": sync_progress or "",
        "pageHint": page_hint or "",
        "pid": os.getpid(),
        "updatedAt": datetime.now(timezone.utc).isoformat(),
        "events": existing_events[-50:],
        "pendingSilentChats": pending_list,
    }
    tmp_json = QR_STATUS_PATH + ".tmp"
    with open(tmp_json, "w", encoding="utf-8") as fp:
        json.dump(payload, fp, ensure_ascii=False)
    os.replace(tmp_json, QR_STATUS_PATH)


def _append_event(events: List[Dict[str, Any]], kind: str, chat: str, question: str, reply: str, conf: float, source: str) -> List[Dict[str, Any]]:
    events.append({
        "ts": datetime.now(timezone.utc).isoformat(),
        "kind": kind,
        "chat": chat,
        "question": question[:300],
        "reply": reply[:500],
        "confidence": round(float(conf or 0), 3),
        "source": source,
    })
    # Mutate in-place so the caller's events list reference never detaches once len > 50
    if len(events) > 50:
        del events[:-50]
    return events


def _save_local_qa_log(chat_key: str, sender: str, q: str, ans: str, src: str, conf: float, human: bool) -> None:
    try:
        _ensure_sqlite_wa_table()
        conn = get_conn(DB_PATH)
        conn.execute(
            """
            INSERT INTO whatsapp_qa_vectors (chat_key, sender_name, question_text, reply_text, reply_source, confidence, learned_from_human, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (chat_key, sender, q, ans, src, conf, 1 if human else 0, datetime.now(timezone.utc).isoformat()),
        )
        conn.commit()
        conn.close()
    except Exception:
        pass


def _call_local_whatsapp_ml(payload: Dict[str, Any]) -> Dict[str, Any]:
    primary = (os.environ.get("LOCAL_APP_URL") or "http://127.0.0.1:3000").strip().rstrip("/")
    candidates = list(dict.fromkeys([primary, "http://127.0.0.1:3000", "http://127.0.0.1:3099"]))
    data = json.dumps(payload).encode("utf-8")
    last_err: Optional[Exception] = None
    for base in candidates:
        url = f"{base}/api/local/whatsapp-ml"
        try:
            req = urllib.request.Request(url, data=data, method="POST", headers={"Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=180) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except Exception as exc:
            last_err = exc
            continue
    raise RuntimeError(f"Local Next.js ML Hub unreachable on 3000/3099 ({last_err})")


def _locate_message_composer(page: Any) -> Any:
    for sel in (
        'footer div[contenteditable="true"][data-tab="10"]',
        'footer div[contenteditable="true"][role="textbox"]',
        'footer div[contenteditable="true"]',
    ):
        loc = page.locator(sel)
        if loc.count() > 0:
            return loc.last
    return None


def _next_human_variable_gap_sec() -> float:
    """Safe-fast 24/7 anti-ban broadcast delay curve (~65/hr, ~450/day without spam bursts)."""
    r = random.random()
    if r < 0.68:
        return random.uniform(16.0, 28.0)
    if r < 0.92:
        return random.uniform(32.0, 48.0)
    return random.uniform(55.0, 85.0)


def _can_send_under_antiban_quota(state: Dict[str, Any]) -> bool:
    now = time.time()
    ts_list = [float(t) for t in state.get("sent_timestamps", []) if now - float(t) < 86400]
    state["sent_timestamps"] = ts_list
    last_hour = [t for t in ts_list if now - t < 3600]
    return len(last_hour) < ANTI_BAN_HOURLY_CAP and len(ts_list) < ANTI_BAN_DAILY_CAP


def _can_send_broadcast_quota(state: Dict[str, Any]) -> bool:
    now = time.time()
    ts_list = [float(t) for t in state.get("broadcast_timestamps", []) if now - float(t) < 86400]
    state["broadcast_timestamps"] = ts_list
    last_hour = [t for t in ts_list if now - t < 3600]
    return len(last_hour) < ANTI_BAN_BROADCAST_HOURLY_CAP and len(ts_list) < ANTI_BAN_BROADCAST_DAILY_CAP


def _record_broadcast_timestamp(state: Dict[str, Any]) -> None:
    ts_list = [float(t) for t in state.get("broadcast_timestamps", []) if time.time() - float(t) < 86400]
    ts_list.append(time.time())
    state["broadcast_timestamps"] = ts_list


def _record_sent_timestamp(state: Dict[str, Any]) -> None:
    ts_list = [float(t) for t in state.get("sent_timestamps", []) if time.time() - float(t) < 86400]
    ts_list.append(time.time())
    state["sent_timestamps"] = ts_list


def _human_mouse_hover(page: Any, box: Any) -> None:
    try:
        bb = box.bounding_box()
        if bb:
            tx = bb["x"] + bb["width"] * random.uniform(0.2, 0.75)
            ty = bb["y"] + bb["height"] * random.uniform(0.25, 0.75)
            page.mouse.move(tx, ty, steps=random.randint(6, 14))
            time.sleep(random.uniform(0.25, 0.65))
    except Exception:
        pass


def _quote_reply_incoming_bubble(page: Any, target_bubble: Optional[Dict[str, Any]]) -> bool:
    """Quotes/tags the exact incoming WhatsApp message bubble so the customer clearly sees which message is being answered."""
    if not target_bubble:
        return False
    try:
        msg_uid = str(target_bubble.get("msg_uid") or target_bubble.get("msgUid") or "").strip()
        loc = None
        if msg_uid and not msg_uid.startswith("idx_") and not msg_uid.startswith("["):
            safe_uid = msg_uid.replace("\\", "\\\\").replace('"', '\\"')
            cand = page.locator(f'#main [data-id="{safe_uid}"]').first
            if cand.count() > 0:
                loc = cand
        if loc is None and target_bubble.get("dom_idx") is not None:
            dom_sel = "#main [data-id]" if target_bubble.get("used_data_id") else "#main div.message-in, #main div.message-out"
            cand = page.locator(dom_sel).nth(int(target_bubble.get("dom_idx", 0)))
            if cand.count() > 0:
                loc = cand
        if loc is None:
            return False

        try:
            loc.scroll_into_view_if_needed(timeout=1800)
        except Exception:
            pass

        def _has_quote_bar() -> bool:
            try:
                return (
                    page.locator(
                        'footer [data-testid="quoted-message"], '
                        'footer button[aria-label*="Cancel reply" i], '
                        'footer span[data-icon="x"], '
                        'footer span[data-icon="close-context"]'
                    ).count()
                    > 0
                )
            except Exception:
                return False

        # Method 1: Hover message bubble -> click context chevron -> click Reply
        try:
            _human_mouse_hover(page, loc)
            time.sleep(0.22)
            chev = loc.locator(
                'span[data-icon="down-context"], '
                'span[data-icon="chevron"], '
                'span[data-icon="ic-chevron-down-menu"], '
                'button[aria-label*="Context menu" i], '
                '[data-testid="icon-down-context"]'
            ).first
            if chev.count() > 0 and chev.is_visible():
                chev.click(timeout=1800)
                time.sleep(0.25)
                reply_item = page.locator(
                    'div[role="application"] li:has-text("Reply"), '
                    'ul li:has-text("Reply"), '
                    'div[role="button"][aria-label="Reply" i], '
                    'li:has-text("जवाब दें"), '
                    '[data-testid="mi-msg-reply"]'
                ).first
                if reply_item.count() > 0 and reply_item.is_visible():
                    reply_item.click(timeout=1800)
                    time.sleep(0.25)
                    if _has_quote_bar():
                        return True
        except Exception:
            pass

        # Method 2: WhatsApp Web native double-click on message container opens quote-reply bar
        try:
            box_rect = loc.bounding_box()
            if box_rect and box_rect.get("width", 0) > 20 and box_rect.get("height", 0) > 12:
                # Click near the right/inner edge of the incoming bubble row (avoids clicking links or media thumbnails)
                click_x = box_rect["x"] + min(box_rect["width"] - 14.0, max(18.0, box_rect["width"] * 0.86))
                click_y = box_rect["y"] + min(22.0, box_rect["height"] * 0.5)
                page.mouse.dblclick(click_x, click_y)
                time.sleep(0.28)
                if _has_quote_bar():
                    return True
        except Exception:
            pass
    except Exception:
        pass
    return False


def _delete_last_outgoing_message_for_everyone(page: Any) -> bool:
    """Deletes the bot's most recent outgoing WhatsApp message ('Delete for everyone') when a customer reports a wrong reply."""
    try:
        out_bubbles = page.locator("#main div.message-out")
        cnt = out_bubbles.count()
        if cnt <= 0:
            return False
        target = out_bubbles.nth(cnt - 1)
        _human_mouse_hover(page, target)
        time.sleep(0.28)
        chev = target.locator(
            'span[data-icon="down-context"], '
            'span[data-icon="chevron"], '
            'span[data-icon="ic-chevron-down-menu"], '
            'button[aria-label*="Context menu" i], '
            '[data-testid="icon-down-context"]'
        ).first
        if chev.count() <= 0 or not chev.is_visible():
            return False
        chev.click(timeout=2000)
        time.sleep(0.3)
        del_item = page.locator(
            'li:has-text("Delete"), '
            'div[role="button"]:has-text("Delete"), '
            'li:has-text("हटाएं"), '
            '[data-testid="mi-msg-delete"]'
        ).first
        if del_item.count() <= 0 or not del_item.is_visible():
            page.keyboard.press("Escape")
            return False
        del_item.click(timeout=2000)
        time.sleep(0.45)
        del_everyone = page.locator(
            'button:has-text("Delete for everyone"), '
            'div[role="button"]:has-text("Delete for everyone"), '
            'button:has-text("सभी के लिए हटाएं"), '
            'div[role="button"]:has-text("सभी के लिए हटाएं")'
        ).first
        if del_everyone.count() > 0 and del_everyone.is_visible():
            del_everyone.click(timeout=2500)
            time.sleep(0.6)
            return True
        page.keyboard.press("Escape")
        return False
    except Exception as exc:
        print(f"[WHATSAPP DELETE LAST MSG ERROR]: {exc}", flush=True)
        try:
            page.keyboard.press("Escape")
        except Exception:
            pass
        return False


def _render_html_to_jpg_file(page: Any, html_content: str, out_path: str) -> bool:
    """Renders a styled VIP report HTML table to a crisp high-res JPG or PNG image via Playwright Chromium."""
    if not html_content or not out_path:
        return False
    tmp_page = None
    try:
        os.makedirs(os.path.dirname(out_path), exist_ok=True)
        tmp_page = page.context.new_page()
        tmp_page.set_viewport_size({"width": 1280, "height": 840})
        tmp_page.set_content(html_content, wait_until="load", timeout=10000)
        if out_path.lower().endswith(".png"):
            tmp_page.screenshot(path=out_path, type="png", full_page=True)
        else:
            tmp_page.screenshot(path=out_path, type="jpeg", quality=92, full_page=True)
        return os.path.exists(out_path) and os.path.getsize(out_path) > 500
    except Exception as exc:
        print(f"[WHATSAPP IMAGE RENDER ERROR]: {exc}", flush=True)
        return False
    finally:
        try:
            if tmp_page is not None:
                tmp_page.close()
        except Exception:
            pass


def _render_html_to_pdf_file(page: Any, html_content: str, out_path: str) -> bool:
    """Upgrades a VIP PDF report into a crisp landscape spreadsheet-table PDF via Playwright Chromium (atomic replace, preserves fallback PDF)."""
    if not html_content or not out_path:
        return False
    tmp_page = None
    tmp_pdf = out_path + ".tmp.pdf"
    try:
        os.makedirs(os.path.dirname(out_path), exist_ok=True)
        tmp_page = page.context.new_page()
        tmp_page.set_viewport_size({"width": 1280, "height": 840})
        tmp_page.set_content(html_content, wait_until="load", timeout=10000)
        tmp_page.pdf(
            path=tmp_pdf,
            format="A4",
            landscape=True,
            print_background=True,
            margin={"top": "8mm", "bottom": "8mm", "left": "8mm", "right": "8mm"},
        )
        if os.path.exists(tmp_pdf) and os.path.getsize(tmp_pdf) > 1000:
            with open(tmp_pdf, "rb") as fp:
                head = fp.read(5)
            if head == b"%PDF-":
                os.replace(tmp_pdf, out_path)
                return True
        return False
    except Exception as exc:
        print(f"[WHATSAPP PDF RENDER NOTE]: {exc}", flush=True)
        return False
    finally:
        try:
            if os.path.exists(tmp_pdf):
                os.remove(tmp_pdf)
        except Exception:
            pass
        try:
            if tmp_page is not None:
                tmp_page.close()
        except Exception:
            pass


def _has_open_attachment_preview(page: Any) -> bool:
    """Returns True ONLY when WhatsApp Web's media/document attachment preview overlay is visibly open (never confuses #side or #main footer)."""
    try:
        return bool(
            page.evaluate(
                """() => {
                    const isVis = (el) => {
                        if (!el) return false;
                        const r = el.getBoundingClientRect();
                        if (r.width < 12 || r.height < 12) return false;
                        const st = window.getComputedStyle(el);
                        return st.visibility !== 'hidden' && st.display !== 'none' && parseFloat(st.opacity || '1') > 0.05;
                    };
                    const sendCandidates = document.querySelectorAll(
                        'div[role="button"][aria-label="Send" i], button[aria-label="Send" i], [data-testid="send"], span[data-icon="wds-ic-send-filled"], span[data-icon="send"]'
                    );
                    for (const el of sendCandidates) {
                        if (el.closest('footer') || el.closest('#side')) continue;
                        if (isVis(el)) return true;
                    }
                    const closeCandidates = document.querySelectorAll(
                        'div[role="button"][aria-label="Close" i], button[aria-label="Close" i], span[data-icon="x-viewer"], [data-wds-dialog-overlay="true"]'
                    );
                    for (const el of closeCandidates) {
                        if (el.closest('footer') || el.closest('#side')) continue;
                        if (isVis(el)) return true;
                    }
                    return false;
                }"""
            )
        )
    except Exception:
        return False


def _close_stray_attachment_preview(page: Any) -> None:
    try:
        for _ in range(2):
            if not _has_open_attachment_preview(page):
                return
            for csel in (
                'div[role="button"][aria-label="Close" i]',
                'button[aria-label="Close" i]',
                'span[data-icon="x-viewer"]',
            ):
                btn = page.locator(csel).first
                if btn.count() > 0 and btn.is_visible():
                    btn.click()
                    time.sleep(0.35)
                    break
            page.keyboard.press("Escape")
            time.sleep(0.35)
    except Exception:
        pass


def _click_attachment_preview_send(page: Any) -> bool:
    """Clicks the green Send button inside WhatsApp Web's attachment preview overlay using real mouse coordinates (explicitly excluding #main footer and #side)."""
    try:
        pt = page.evaluate(
            """() => {
                const isVis = (el) => {
                    if (!el) return false;
                    const r = el.getBoundingClientRect();
                    if (r.width < 12 || r.height < 12) return false;
                    const st = window.getComputedStyle(el);
                    return st.visibility !== 'hidden' && st.display !== 'none' && parseFloat(st.opacity || '1') > 0.05;
                };
                const sels = [
                    'div[role="button"][aria-label="Send" i]',
                    'button[aria-label="Send" i]',
                    'div[role="button"][aria-label="भेजें"]',
                    'button[aria-label="भेजें"]',
                    '[data-testid="send"]',
                    'span[data-icon="wds-ic-send-filled"]',
                    'span[data-icon="send"]',
                ];
                for (const sel of sels) {
                    const nodes = Array.from(document.querySelectorAll(sel));
                    for (let i = nodes.length - 1; i >= 0; i--) {
                        const el = nodes[i];
                        if (el.closest('footer') || el.closest('#side')) continue;
                        if (!isVis(el)) continue;
                        const target = el.closest('button, [role="button"]') || el;
                        const r = target.getBoundingClientRect();
                        if (r.width >= 12 && r.height >= 12) {
                            return { x: r.left + r.width / 2, y: r.top + r.height / 2, sel };
                        }
                    }
                }
                return null;
            }"""
        )
        if pt and isinstance(pt, dict) and pt.get("x") and pt.get("y"):
            page.mouse.move(float(pt["x"]), float(pt["y"]), steps=4)
            time.sleep(0.12)
            page.mouse.click(float(pt["x"]), float(pt["y"]))
            return True
        return False
    except Exception:
        return False


def _send_whatsapp_file_attachment(page: Any, file_path: str, caption: str = "", mime_type: str = "") -> bool:
    """Attaches and sends a generated Excel (.xlsx), PDF (.pdf), JPG (.jpg), or downloaded receipt file directly in the open WhatsApp chat, with real preview + delivery verification."""
    try:
        if not file_path or not os.path.exists(file_path):
            print(f"[WHATSAPP ATTACHMENT SKIP]: missing file {file_path}", flush=True)
            return False
        abs_media_dir = os.path.realpath(os.path.join(os.path.dirname(KNOWN_CHATS_PATH), "whatsapp_media"))
        abs_file = os.path.realpath(file_path)
        if not abs_file.startswith(abs_media_dir):
            print(f"[WHATSAPP ATTACHMENT SKIP]: outside media dir {abs_file}", flush=True)
            return False

        is_img = bool(
            mime_type.startswith("image/")
            or abs_file.lower().endswith((".jpg", ".jpeg", ".png", ".webp"))
        )
        fname = os.path.basename(abs_file)

        try:
            out_before = page.locator("#main div.message-out").count()
        except Exception:
            out_before = 0

        def _open_attach_menu() -> bool:
            for asel in (
                '#main footer button[aria-label*="Attach" i]',
                '#main footer button[title*="Attach" i]',
                '#main footer span[data-icon="plus-rounded"]',
                '#main footer span[data-icon="plus"]',
                '#main footer span[data-icon="clip"]',
                '#main footer [data-testid="clip"]',
                'footer button[aria-label*="Attach" i]',
                'footer span[data-icon="plus-rounded"]',
                'footer span[data-icon="plus"]',
            ):
                try:
                    loc = page.locator(asel).first
                    if loc.count() > 0 and loc.is_visible():
                        loc.click(timeout=2500)
                        time.sleep(0.65)
                        return True
                except Exception:
                    continue
            return False

        def _wait_for_preview(max_sec: float = 5.5) -> bool:
            deadline = time.time() + max_sec
            while time.time() < deadline:
                if _has_open_attachment_preview(page):
                    return True
                time.sleep(0.3)
            return False

        def _attach_via_mode(as_image: bool) -> str:
            if not _open_attach_menu():
                return ""
            # Inspect available file inputs in DOM for diagnostics
            try:
                dom_inputs = page.evaluate(
                    """() => Array.from(document.querySelectorAll('input[type="file"]')).map((el, idx) => ({
                        idx,
                        accept: el.getAttribute('accept') || '',
                        parentText: ((el.closest('li, button, [role="menuitem"]') || el.parentElement || {}).innerText || '').trim().slice(0, 40)
                    }))"""
                )
                print(f"[ATT DOM] file={fname} is_img={as_image} inputs={dom_inputs}", flush=True)
            except Exception:
                pass

            # Strategy 1: Exact menu-scoped input[type="file"] (never grabs Sticker/Profile input!)
            input_sels = (
                (
                    'input[type="file"][accept*="video/mp4" i]',
                    'li:has-text("Photos") input[type="file"]',
                    'li:has-text("फोटो") input[type="file"]',
                    '[role="menuitem"]:has-text("Photos") input[type="file"]',
                )
                if as_image
                else (
                    'li:has-text("Document") input[type="file"]',
                    'li:has-text("दस्तावेज़") input[type="file"]',
                    '[role="menuitem"]:has-text("Document") input[type="file"]',
                    'input[type="file"][accept="*"]',
                )
            )
            for isel in input_sels:
                try:
                    cand = page.locator(isel).first
                    if cand.count() > 0:
                        cand.set_input_files(abs_file)
                        if _wait_for_preview(4.5):
                            return f"input:{isel}"
                except Exception:
                    continue

            # Strategy 2: Native Playwright file_chooser by clicking the visible Attach menu item
            menu_sels = (
                (
                    'li:has-text("Photos & videos")',
                    '[role="menuitem"]:has-text("Photos & videos")',
                    'span:has-text("Photos & videos")',
                    'li:has-text("Photos")',
                )
                if as_image
                else (
                    'li:has-text("Document")',
                    '[role="menuitem"]:has-text("Document")',
                    'span:has-text("Document")',
                    'li:has-text("दस्तावेज़")',
                )
            )
            for msel in menu_sels:
                try:
                    mloc = page.locator(msel).first
                    if mloc.count() > 0 and mloc.is_visible():
                        with page.expect_file_chooser(timeout=4500) as fc_info:
                            mloc.click(timeout=2500)
                        fc_info.value.set_files(abs_file)
                        if _wait_for_preview(5.0):
                            return f"chooser:{msel}"
                except Exception:
                    continue

            try:
                page.keyboard.press("Escape")
                time.sleep(0.35)
            except Exception:
                pass
            return ""

        attach_method = _attach_via_mode(is_img)
        if not attach_method and is_img:
            # Fallback: send image as Document (uncompressed, full resolution!) if Photos & videos menu failed
            attach_method = _attach_via_mode(False)

        if not attach_method:
            print(f"[VIP ATTACHMENT FAILED] file={fname}: preview overlay never opened", flush=True)
            return False

        # Give preview thumbnail / PDF renderer a moment to settle
        time.sleep(0.9)

        # Optional caption ONLY inside the preview overlay (explicitly excluding #side Search bar & #main footer!)
        if caption:
            try:
                typed_cap = bool(
                    page.evaluate(
                        """() => {
                            const isVis = (el) => {
                                if (!el) return false;
                                const r = el.getBoundingClientRect();
                                return r.width > 40 && r.height > 12;
                            };
                            const boxes = Array.from(document.querySelectorAll('div[contenteditable="true"], [role="textbox"]'));
                            for (let i = boxes.length - 1; i >= 0; i--) {
                                const el = boxes[i];
                                if (el.closest('#side') || el.closest('footer')) continue;
                                if (!isVis(el)) continue;
                                el.focus();
                                el.click();
                                return true;
                            }
                            return false;
                        }"""
                    )
                )
                if typed_cap:
                    time.sleep(0.25)
                    page.keyboard.insert_text(caption[:200])
                    time.sleep(0.35)
            except Exception:
                pass

        # Click the preview overlay's Send button (NEVER #main footer's Send button!)
        try:
            out_before = page.locator('#main div.message-out, #main div[data-id^="true_"]').count()
        except Exception:
            out_before = 0
        clicked_send = _click_attachment_preview_send(page)
        if not clicked_send:
            # Preview IS confirmed open — pressing Enter submits the open media preview modal
            page.keyboard.press("Enter")
            clicked_send = True

        # Hard verification: wait up to 9.0s for preview overlay to close OR outgoing message count to rise
        closed_ok = False
        out_after = out_before
        verify_deadline = time.time() + 9.0
        while time.time() < verify_deadline:
            time.sleep(0.45)
            still_open = _has_open_attachment_preview(page)
            try:
                out_after = page.locator('#main div.message-out, #main div[data-id^="true_"]').count()
            except Exception:
                pass
            if not still_open:
                closed_ok = True
                if out_after > out_before:
                    break
            elif time.time() > verify_deadline - 4.0:
                _click_attachment_preview_send(page)

        print(
            f"[ATT RESULT] file={fname} method={attach_method} clicked={clicked_send} closed={closed_ok} out_before={out_before} out_after={out_after}",
            flush=True,
        )
        if not closed_ok and out_after <= out_before:
            _close_stray_attachment_preview(page)
            print(f"[VIP ATTACHMENT FAILED] file={fname}: overlay did not close / send not confirmed", flush=True)
            return False

        time.sleep(0.9)
        return True
    except Exception as exc:
        print(f"[WHATSAPP ATTACHMENT SEND ERROR]: {exc}", flush=True)
        _close_stray_attachment_preview(page)
        return False


def _human_type_and_send(
    page: Any,
    text: str,
    slow_human_typing: bool = False,
    target_bubble: Optional[Dict[str, Any]] = None,
) -> bool:
    """Human-like anti-ban typing using Unicode-safe chunked insert_text, optionally quote-replying (tagging) the exact incoming bubble."""
    if target_bubble:
        _quote_reply_incoming_bubble(page, target_bubble)
    box = _locate_message_composer(page)
    if box is None:
        return False
    _human_mouse_hover(page, box)
    box.click()
    t_start = time.time()
    # Focus pause inside composer so recipient visibly sees 'typing...' before text finishes
    time.sleep(random.uniform(0.6, 1.1) if slow_human_typing else random.uniform(0.4, 0.9))
    lines = str(text or "").split("\n")
    for l_idx, line in enumerate(lines):
        if l_idx > 0:
            page.keyboard.press("Shift+Enter")
            time.sleep(random.uniform(0.10, 0.24) if slow_human_typing else random.uniform(0.06, 0.16))
        words = re.findall(r"\S+\s*", line)
        for w in words:
            try:
                page.keyboard.insert_text(w)
            except Exception:
                page.keyboard.type(w, delay=25)
            time.sleep(random.uniform(0.04, 0.10) if slow_human_typing else random.uniform(0.025, 0.07))
    if slow_human_typing:
        target_min_sec = min(5.5, max(2.2, len(text) * 0.018))
        elapsed_typing = time.time() - t_start
        if elapsed_typing < target_min_sec:
            time.sleep(target_min_sec - elapsed_typing + random.uniform(0.15, 0.45))
    time.sleep(random.uniform(0.45, 0.95))
    page.keyboard.press("Enter")
    time.sleep(0.65)
    # Fallback: if text still sits in composer, click visible Send button
    try:
        remaining = box.inner_text().strip()
        if remaining:
            send_btn = page.locator('footer button[aria-label*="Send" i], footer span[data-icon="send"]').first
            if send_btn.count() > 0:
                _human_mouse_hover(page, send_btn)
                send_btn.click()
                time.sleep(0.55)
    except Exception:
        pass
    return True


def _load_bot_state() -> Dict[str, Any]:
    if os.path.exists(BOT_STATE_PATH):
        try:
            return json.load(open(BOT_STATE_PATH, "r", encoding="utf-8"))
        except Exception:
            pass
    return {"replied_sigs": {}, "pending_human": {}, "last_reply_ts": {}}


def _save_bot_state(st: Dict[str, Any]) -> None:
    os.makedirs(DATA_STORE_DIR, exist_ok=True)
    for k in ("replied_sigs", "pending_human"):
        if len(st.get(k, {})) > 500:
            keys = list(st[k].keys())[-300:]
            st[k] = {x: st[k][x] for x in keys}
    with open(BOT_STATE_PATH, "w", encoding="utf-8") as fp:
        json.dump(st, fp, ensure_ascii=False)


def _dismiss_whatsapp_modals(page: Any) -> bool:
    """Closes any blocking WhatsApp popup modal or WDS dialog overlay."""
    dismissed = False
    try:
        # First handle "WhatsApp is open in another window -> Use here" blocker even outside standard modal roles
        for use_sel in (
            'button:has-text("Use here")',
            '[role="button"]:has-text("Use here")',
            'button:has-text("यहाँ उपयोग करें")',
            'button:has-text("Use Here")',
        ):
            u_btn = page.locator(use_sel).first
            if u_btn.count() > 0 and u_btn.is_visible():
                u_btn.click()
                time.sleep(1.0)
                return True

        modal = page.locator(
            'div[data-wds-dialog-overlay="true"], '
            'div[role="dialog"], div[data-animate-modal-popup="true"], div[data-animate-modal-body="true"]'
        )
        if modal.count() > 0 and modal.first.is_visible():
            for bsel in (
                'button:has-text("Use here")',
                'button:has-text("Continue")',
                'button:has-text("OK")',
                'button:has-text("Ok")',
                '[role="button"]:has-text("OK")',
                'button:has-text("Close")',
                'button:has-text("Cancel")',
                'button:has-text("ठीक है")',
                '[aria-label*="Close" i]',
                'span[data-icon="x"]',
                'span[data-icon="x-viewer"]',
            ):
                btn = modal.first.locator(bsel).first
                if btn.count() > 0 and btn.is_visible():
                    btn.click()
                    time.sleep(0.4)
                    dismissed = True
                    break
            if not dismissed:
                page.keyboard.press("Escape")
                time.sleep(0.3)
                dismissed = True
            try:
                wds = page.locator('div[data-wds-dialog-overlay="true"]')
                if wds.count() > 0 and wds.first.is_visible():
                    page.keyboard.press("Escape")
                    time.sleep(0.25)
                    if wds.count() > 0 and wds.first.is_visible():
                        page.evaluate(
                            """() => {
                              for (const el of document.querySelectorAll('div[data-wds-dialog-overlay="true"]')) {
                                const btn = el.querySelector('button[aria-label*="Close" i], button:not([aria-hidden="true"])');
                                if (btn) btn.click();
                                else el.click();
                              }
                            }"""
                        )
                        time.sleep(0.25)
            except Exception:
                pass
    except Exception:
        pass
    return dismissed


def _normalize_wa_digits(raw_phone: str) -> str:
    """Normalizes 10/11-digit Indian (+91) and 11-digit China (+86) mobile numbers cleanly before /send?phone=."""
    digits = re.sub(r"\D", "", str(raw_phone or ""))
    if len(digits) == 11 and digits.startswith("0"):
        digits = digits[1:]
    if len(digits) == 10 and digits[0] in "6789":
        return "91" + digits
    if len(digits) == 11 and re.match(r"^1[3-9]\d{9}$", digits):
        return "86" + digits
    return digits


def _clear_search_filter(page: Any) -> None:
    """Clears the sidebar chat search filter so ALL unread customer chats remain visible."""
    try:
        for sel in (
            'button[aria-label*="Cancel search" i]',
            'button[aria-label*="Clear" i]',
            'span[data-icon="x-alt"]',
        ):
            btn = page.locator(sel).first
            if btn.count() > 0 and btn.is_visible():
                btn.click()
                time.sleep(0.35)
                return
        search_box = page.locator('div[contenteditable="true"][data-tab="3"], #side input[type="text"], #side input[aria-label*="Search" i]').first
        if search_box.count() > 0:
            try:
                search_box.fill("")
            except Exception:
                if (search_box.inner_text() or "").strip():
                    search_box.click()
                    page.keyboard.press("Control+A")
                    page.keyboard.press("Backspace")
            page.keyboard.press("Escape")
            time.sleep(0.35)
    except Exception:
        pass


def _open_chat_by_name(page: Any, chat_name: str, expect_group: Optional[bool] = None) -> bool:
    last_diag = ""
    try:
        _close_stray_attachment_preview(page)
        # Ensure 'All' filter pill is active so Unread/Favourites filters do not hide searchable groups
        for all_sel in ('#side button:has-text("All")', '#side span[title="All"]'):
            try:
                all_btn = page.locator(all_sel).first
                if all_btn.count() > 0 and all_btn.is_visible():
                    all_btn.click()
                    time.sleep(0.2)
                    break
            except Exception:
                pass
        search_box = None
        search_sel_used = ""
        for s_sel in (
            '#side div[contenteditable="true"][data-tab="3"]',
            'div[contenteditable="true"][data-tab="3"]',
            '#side [role="textbox"][contenteditable="true"]',
            '#side input[type="text"]',
            '#side input[aria-label*="Search" i]',
            '#side input[placeholder*="Search" i]',
            'div[aria-label*="Search input" i]',
            'div[aria-label*="Search" i][contenteditable="true"]',
            '#side input:not([type="file"]):not([type="checkbox"]):not([type="radio"])',
        ):
            loc = page.locator(s_sel).first
            if loc.count() > 0:
                search_box = loc
                search_sel_used = s_sel
                break
        if search_box is None:
            print(f"[SEARCH DIAG] '{chat_name}': NO search_box matched", flush=True)
        if search_box is not None:
            raw_want = str(chat_name or "").strip()
            want_norm = _norm_title_cmp(raw_want)
            want_alnum = _norm_alnum_cmp(raw_want)
            known_group_names_norm: Set[str] = set()
            if expect_group is True and os.path.exists(GROUP_INTEL_PATH):
                try:
                    gi = json.load(open(GROUP_INTEL_PATH, "r", encoding="utf-8"))
                    for gmeta in (gi.get("groups") or {}).values():
                        if isinstance(gmeta, dict):
                            gn = _norm_title_cmp(gmeta.get("groupName") or gmeta.get("name") or "")
                            if gn:
                                known_group_names_norm.add(gn)
                except Exception:
                    pass

            queries_to_try: List[str] = []
            for cand_q in (
                raw_want[:45],
                re.sub(r"\s+", " ", raw_want).strip()[:45],
            ):
                if cand_q and cand_q not in queries_to_try:
                    queries_to_try.append(cand_q)
            clean_core = re.sub(r"[^\w\s\u4e00-\u9fff\u0900-\u097f&/\-]", " ", raw_want)
            clean_core = re.sub(r"\s+", " ", clean_core).strip()
            if clean_core:
                word_tokens = clean_core.split(" ")
                # Word-boundary prefixes prevent mid-word truncation & double-space misses in WhatsApp Web search
                for take_n in (5, 3, 2):
                    if len(word_tokens) >= take_n:
                        pref = " ".join(word_tokens[:take_n]).strip()[:36]
                        if pref and pref not in queries_to_try:
                            queries_to_try.append(pref)
                if clean_core[:36] and clean_core[:36] not in queries_to_try:
                    queries_to_try.append(clean_core[:36])

            for q_str in queries_to_try:
                if not q_str:
                    continue
                try:
                    search_box.fill(q_str)
                except Exception:
                    search_box.click()
                    page.keyboard.press("Control+A")
                    page.keyboard.press("Backspace")
                    try:
                        page.keyboard.insert_text(q_str)
                    except Exception:
                        page.keyboard.type(q_str, delay=30)
                time.sleep(1.5)
                rows = page.locator(
                    '#pane-side div[role="listitem"], #pane-side div[role="row"], '
                    '#side div[aria-label*="Search results" i] div[role="listitem"], '
                    '#side div[aria-label*="Search results" i] div[role="row"], '
                    '#side div[role="grid"] div[role="row"], #side div[role="listitem"]'
                )
                cnt = min(16, rows.count())
                if cnt == 0:
                    try:
                        dom_snap = page.evaluate(
                            """() => {
                              const side = document.querySelector('#side') || document.body;
                              const inputs = Array.from(side.querySelectorAll('input, [contenteditable="true"], [role="textbox"]')).map(el => ({
                                tag: el.tagName, type: el.getAttribute('type') || '', role: el.getAttribute('role') || '',
                                tab: el.getAttribute('data-tab') || '', aria: el.getAttribute('aria-label') || '',
                                ph: el.getAttribute('placeholder') || '', testid: el.getAttribute('data-testid') || '',
                                val: (el.value || el.innerText || '').slice(0, 30)
                              }));
                              const sideSpans = Array.from(side.querySelectorAll('span[title]')).slice(0, 8).map(s => s.getAttribute('title'));
                              return { inputs: inputs.slice(0, 6), sideSpans, sideText: (side.innerText || '').replace(/\\s+/g, ' ').slice(0, 180) };
                            }"""
                        )
                        print(f"[SEARCH DOM] sel={search_sel_used} q={q_str!r} snap={dom_snap}", flush=True)
                    except Exception:
                        pass
                scored_rows: List[Tuple[int, Any]] = []
                for idx in range(cnt):
                    try:
                        row = rows.nth(idx)
                        sp = row.locator("span[title]").first
                        if sp.count() == 0:
                            continue
                        r_title_raw = sp.get_attribute("title") or sp.inner_text() or ""
                        r_title = _norm_title_cmp(r_title_raw)
                        r_alnum = _norm_alnum_cmp(r_title_raw)
                        if not r_title:
                            continue
                        is_grp_row = (
                            row.locator('[data-icon*="group" i], [data-icon*="community" i], svg[aria-label*="group" i]').count() > 0
                            or r_title in known_group_names_norm
                        )
                        score = 0
                        if r_title == want_norm:
                            score += 120
                        elif want_alnum and r_alnum == want_alnum:
                            score += 105
                        elif want_norm and want_norm in r_title:
                            score += 55
                        elif want_alnum and want_alnum in r_alnum:
                            score += 45
                        elif r_title in want_norm or (r_alnum and r_alnum in want_alnum):
                            score += 25
                        else:
                            continue
                        if expect_group is True and is_grp_row:
                            score += 50
                        elif expect_group is False and not is_grp_row:
                            score += 50
                        elif expect_group is False and is_grp_row:
                            score -= 90
                        if score > 0:
                            scored_rows.append((score, row))
                    except Exception:
                        continue
                scored_rows.sort(key=lambda x: x[0], reverse=True)
                seen_row_titles: List[str] = []
                for idx_dbg in range(min(4, cnt)):
                    try:
                        sp_dbg = rows.nth(idx_dbg).locator("span[title]").first
                        if sp_dbg.count() > 0:
                            seen_row_titles.append(str(sp_dbg.get_attribute("title") or "")[:32])
                        else:
                            seen_row_titles.append(re.sub(r"\s+", " ", (rows.nth(idx_dbg).inner_text() or ""))[:32])
                    except Exception:
                        pass
                typed_now = ""
                try:
                    typed_now = re.sub(r"\s+", " ", (search_box.inner_text() or search_box.input_value() or "")).strip()[:40]
                except Exception:
                    try:
                        typed_now = re.sub(r"\s+", " ", (search_box.inner_text() or "")).strip()[:40]
                    except Exception:
                        pass
                last_diag = f"sel={search_sel_used} q={q_str!r} box={typed_now!r} cnt={cnt} scored={len(scored_rows)} sample={seen_row_titles}"
                for _sc, cand_row in scored_rows[:3]:
                    if cand_row.count() == 0:
                        continue
                    cand_row.click()
                    time.sleep(1.1)
                    if expect_group is True:
                        hdr = _extract_open_chat_title(page)
                        is_grp_hdr = _is_open_chat_group(page, header_title=hdr)
                        if is_grp_hdr:
                            return True
                        last_diag += f" | clicked={hdr!r} is_grp=False"
                        continue
                    return True
                if expect_group is None and cnt > 0 and rows.first.count() > 0:
                    rows.first.click()
                    time.sleep(1.1)
                    return True
        if last_diag:
            print(f"[SEARCH DIAG MISS] want={chat_name!r} expect_group={expect_group} -> {last_diag}", flush=True)
    except Exception as exc:
        print(f"[SEARCH DIAG EXC] want={chat_name!r}: {exc}", flush=True)
    finally:
        _clear_search_filter(page)
    return False


def _detect_wa_page_state_and_capture_qr(page: Any) -> tuple[str, Optional[bytes], str]:
    """Detects whether WhatsApp Web is connected, authenticated-and-syncing, showing QR, or still loading."""
    _dismiss_whatsapp_modals(page)

    for conn_sel in (
        "#pane-side",
        "#side",
        'div[data-testid="chat-list"]',
        'div[aria-label*="Chat list" i]',
        'div[contenteditable="true"][data-tab="3"]',
        'button[aria-label*="New chat" i]',
        'span[data-icon="new-chat-outline"]',
        'div[role="grid"]',
        'span[data-icon="unread-count"]',
        'span[aria-label*="unread" i]',
    ):
        try:
            if page.locator(conn_sel).count() > 0:
                return "connected", None, ""
        except Exception:
            pass

    # If WhatsApp shows an expired QR overlay ("Click/Select to reload QR code"), click it automatically
    for reload_sel in (
        'button:has-text("Click to reload QR")',
        'button:has-text("Select to reload QR")',
        '[role="button"]:has-text("reload QR")',
        'span:has-text("Select to reload QR")',
        'span:has-text("Click to reload QR")',
        'div:has-text("Select to reload QR code")',
        '[data-testid="qrcode"] button',
        'span[data-icon="refresh-large"]',
        '[aria-label*="Reload QR" i]',
    ):
        try:
            rloc = page.locator(reload_sel).first
            if rloc.count() > 0 and rloc.is_visible():
                rloc.click(force=True)
                time.sleep(2.2)
                break
        except Exception:
            continue

    qr_selectors = [
        'div[data-testid="qrcode"] canvas',
        'div[data-ref] canvas',
        'canvas[aria-label*="Scan" i]',
        'canvas[aria-label*="QR" i]',
        'div[data-testid="qrcode"] svg',
        'div[data-ref] svg',
        'div[data-testid="qrcode"]',
        'div[data-ref]',
        'img[alt*="Scan" i]',
    ]
    for sel in qr_selectors:
        try:
            loc = page.locator(sel).first
            if loc.count() > 0 and loc.is_visible():
                bb = loc.bounding_box()
                if bb and (bb.get("width", 0) < 90 or bb.get("height", 0) < 90):
                    continue
                png = loc.screenshot()
                if png and len(png) > 500:
                    return "qr_ready", png, ""
        except Exception:
            continue

    # Distinguish post-scan "Authenticated & Syncing Chats" vs pre-login "Loading QR page"
    hint_text = ""
    is_authenticated_syncing = False
    try:
        diag = page.evaluate(
            """() => {
              const bodyTxt = (document.body?.innerText || '').replace(/\\s+/g, ' ').trim();
              let hasAuthKeys = false;
              let widHint = '';
              try {
                for (let i = 0; i < localStorage.length; i++) {
                  const k = localStorage.key(i) || '';
                  const v = localStorage.getItem(k) || '';
                  if (/last-wid|WALid|WANoiseInfo|WABrowserId/i.test(k) && v && v.length > 4) {
                    if (/last-wid|WALid/i.test(k)) hasAuthKeys = true;
                  }
                  const m = v.match(/(\\d{10,15})(?::\\d+)?@(?:s\\.whatsapp\\.net|c\\.us)/);
                  if (m && !widHint) widHint = m[1];
                }
              } catch {}
              const syncingText = /(?:downloading\\s+(?:recent\\s+)?messages|organizing\\s+your\\s+messages|loading\\s+(?:your\\s+)?chats|connecting\\.{0,3}$|trying\\s+to\\s+reach\\s+phone|logging\\s+in|starting\\s+up|chats\\s+are\\s+syncing)/i.test(bodyTxt);
              const loginScreenText = /(?:use\\s+whatsapp\\s+on\\s+your\\s+computer|steps\\s+to\\s+log\\s+in|scan\\s+the\\s+qr|log\\s+in\\s+to\\s+whatsapp\\s+web|link\\s+with\\s+phone\\s+number)/i.test(bodyTxt);
              return {
                snippet: bodyTxt.slice(0, 180),
                hasAuthKeys,
                syncingText,
                loginScreenText,
                widHint,
              };
            }"""
        )
        if isinstance(diag, dict):
            hint_text = str(diag.get("snippet") or "").strip()
            if (diag.get("hasAuthKeys") or diag.get("syncingText")) and not diag.get("loginScreenText"):
                is_authenticated_syncing = True
    except Exception:
        pass

    if is_authenticated_syncing:
        return "syncing", None, hint_text or "Authenticated — downloading messages & chats..."
    return "loading", None, hint_text


def _extract_open_chat_title(page: Any) -> str:
    for hsel in (
        "#main header span[dir='auto']",
        "#main header span[title]",
        "header span[dir='auto']",
        "header span[title]",
    ):
        try:
            hloc = page.locator(hsel).first
            if hloc.count() > 0:
                val = (hloc.get_attribute("title") or hloc.inner_text() or "").strip()
                if val:
                    return val
        except Exception:
            continue
    return "Client"


def _load_vip_full_access_phones_10() -> set[str]:
    """Loads active VIP full-access 10-digit numbers from the mirrored Developer Tab JSON plus core seeds."""
    seeds = {"8383897299", "8882396146", "9266120876", "8168351462"}
    try:
        reg_path = os.path.join(os.path.dirname(KNOWN_CHATS_PATH), "whatsapp_full_access_numbers.json")
        if os.path.exists(reg_path):
            raw = json.load(open(reg_path, "r", encoding="utf-8"))
            entries = raw if isinstance(raw, list) else (raw.get("numbers") if isinstance(raw, dict) else [])
            if isinstance(entries, list):
                for entry in entries:
                    if isinstance(entry, dict):
                        for key in ("phone10", "normalizedPhone", "displayPhone", "phone"):
                            d = re.sub(r"\D", "", str(entry.get(key) or ""))
                            if len(d) >= 10:
                                seeds.add(d[-10:])
                    else:
                        d = re.sub(r"\D", "", str(entry or ""))
                        if len(d) >= 10:
                            seeds.add(d[-10:])
    except Exception:
        pass
    return seeds


def _normalize_sidebar_row_preview(row_txt: str) -> str:
    """Normalizes sidebar row text ignoring trailing unread count badges so preview changes are detected reliably."""
    s = re.sub(r"\b\d+\s+unread\s+messages?\b|\bअपठित\b", "", str(row_txt or ""), flags=re.I)
    s = re.sub(r"\s+", " ", s).strip()
    # Strip trailing isolated unread badge count (e.g. " 1", " 2")
    s = re.sub(r"(?:\s+\d{1,3})+$", "", s).strip()
    return s.lower()[:140]


def _is_row_locked_for_coordinator(
    row_preview_txt: str,
    state: Optional[Dict[str, Any]],
    now_ts: float,
) -> bool:
    """Skips re-opening a chat that was intentionally marked Unread for a coordinator until its preview changes."""
    if not state or not row_preview_txt:
        return False
    locks = state.get("coordinator_unread_locks")
    if not isinstance(locks, dict) or not locks:
        return False
    cur_norm = _normalize_sidebar_row_preview(row_preview_txt)
    if not cur_norm:
        return False
    for chat_title, info in list(locks.items()):
        if not isinstance(info, dict):
            continue
        ts = float(info.get("ts") or 0)
        if now_ts - ts > 86400.0:
            locks.pop(chat_title, None)
            continue
        title_low = str(chat_title or "").strip().lower()
        locked_norm = str(info.get("row_norm") or "").strip().lower()
        locked_preview = str(info.get("preview") or "").strip().lower()
        if locked_norm and cur_norm == locked_norm:
            return True
        if title_low and cur_norm.startswith(title_low) and locked_preview and locked_preview[:40] in cur_norm:
            return True
        # Also detect when our own READ_MANDATORY_ACK is still the top preview
        if title_low and cur_norm.startswith(title_low) and (
            "coordinator is checking" in cur_norm
            or "हमारी टीम डिटेल्स चेक" in cur_norm
            or "coordinator details verify" in cur_norm
        ):
            return True
    return False


def _find_sidebar_row_for_chat(page: Any, chat_title: str) -> tuple[Any, str]:
    """Finds a visible sidebar row matching chat_title (or the currently selected sidebar row)."""
    try:
        sel_row = page.locator('#pane-side [aria-selected="true"]').first
        if sel_row.count() > 0:
            row_wrap = sel_row.locator("xpath=ancestor-or-self::div[@role='listitem' or @role='row'][1]").first
            target = row_wrap if row_wrap.count() > 0 else sel_row
            txt = re.sub(r"\s+", " ", (target.inner_text() or "").strip())
            if not chat_title or chat_title.lower() in txt.lower():
                return target, _normalize_sidebar_row_preview(txt)
    except Exception:
        pass
    if not chat_title:
        return None, ""
    try:
        rows = page.locator('#pane-side div[role="listitem"], #pane-side div[role="row"]')
        cnt = min(20, rows.count())
        t_low = chat_title.strip().lower()
        for i in range(cnt):
            r = rows.nth(i)
            txt = re.sub(r"\s+", " ", (r.inner_text() or "").strip())
            if txt.lower().startswith(t_low) or f" {t_low} " in f" {txt.lower()} ":
                return r, _normalize_sidebar_row_preview(txt)
    except Exception:
        pass
    return None, ""


def _mark_chat_unread_in_sidebar(page: Any, chat_title: str) -> tuple[bool, str]:
    """
    Marks a chat back as Unread in WhatsApp Web #pane-side so human coordinators
    can immediately spot pending chats without getting lost after bot triage.
    """
    target_row, row_norm = _find_sidebar_row_for_chat(page, chat_title)
    if target_row is None:
        return False, row_norm
    try:
        target_row.scroll_into_view_if_needed()
    except Exception:
        pass

    unread_menu_sels = (
        '[role="menuitem"]:has-text("Mark as unread")',
        '[role="menuitem"]:has-text("Mark unread")',
        '[role="menuitem"]:has-text("अपठित")',
        'div[role="button"]:has-text("Mark as unread")',
        'li:has-text("Mark as unread")',
        'li:has-text("अपठित")',
    )
    already_unread_sels = (
        '[role="menuitem"]:has-text("Mark as read")',
        '[role="menuitem"]:has-text("पठित")',
        'li:has-text("Mark as read")',
    )

    try:
        target_row.hover()
        time.sleep(0.25)
        target_row.click(button="right")
        time.sleep(0.45)

        for sel in already_unread_sels:
            loc = page.locator(sel).first
            if loc.count() > 0 and loc.is_visible():
                page.keyboard.press("Escape")
                time.sleep(0.2)
                updated_row, updated_norm = _find_sidebar_row_for_chat(page, chat_title)
                return True, updated_norm or row_norm

        for sel in unread_menu_sels:
            loc = page.locator(sel).first
            if loc.count() > 0 and loc.is_visible():
                loc.click()
                time.sleep(0.45)
                updated_row, updated_norm = _find_sidebar_row_for_chat(page, chat_title)
                return True, updated_norm or row_norm

        page.keyboard.press("Escape")
        time.sleep(0.2)

        # Fallback: hover chevron menu inside sidebar row
        for chev_sel in (
            'span[data-icon="down-context"]',
            'span[data-icon="down"]',
            'button[aria-label*="context menu" i]',
        ):
            chev = target_row.locator(chev_sel).first
            if chev.count() > 0 and chev.is_visible():
                chev.click()
                time.sleep(0.4)
                for sel in unread_menu_sels:
                    loc = page.locator(sel).first
                    if loc.count() > 0 and loc.is_visible():
                        loc.click()
                        time.sleep(0.45)
                        _, updated_norm = _find_sidebar_row_for_chat(page, chat_title)
                        return True, updated_norm or row_norm
                page.keyboard.press("Escape")
                break
    except Exception:
        try:
            page.keyboard.press("Escape")
        except Exception:
            pass

    # Keyboard shortcut fallback (Ctrl+Alt+Shift+U on WhatsApp Web)
    try:
        target_row.click()
        time.sleep(0.25)
        page.keyboard.press("Control+Alt+Shift+U")
        time.sleep(0.45)
        badge_now = target_row.locator('[aria-label*="unread" i], [aria-label*="अपठित"], [data-icon="unread-count"]').count()
        _, updated_norm = _find_sidebar_row_for_chat(page, chat_title)
        return (badge_now > 0), (updated_norm or row_norm)
    except Exception:
        return False, row_norm


_COORDINATOR_DEFER_RE = re.compile(
    r"(?:coordinator|कोऑर्डिनेटर|हमारी\s+टीम\s+डिटेल्स\s+चेक|हमारी\s+टीम.{0,24}(?:वेरिफ|चेक|बता)|team\s+(?:is\s+)?(?:verifying|checking)|details\s+verify\s+karke|will\s+update\s+you\s+shortly|अपडेट\s+शेयर\s+कर\s+रही)",
    re.I,
)


def _extract_sidebar_row_parts(row_el: Any, raw_text: str = "") -> tuple[str, str, bool]:
    """Extracts (chat_title, preview_message, has_media_or_truncated) from a #pane-side row WITHOUT opening the chat."""
    lines = [ln.strip() for ln in str(raw_text or "").splitlines() if ln.strip()]
    title = ""
    preview = ""
    try:
        if row_el is not None and row_el.count() > 0:
            t_loc = row_el.locator('span[dir="auto"][title], span[title]').first
            if t_loc.count() > 0:
                title = str(t_loc.get_attribute("title") or t_loc.inner_text() or "").strip()
    except Exception:
        pass
    if not title and lines:
        title = lines[0]

    # Filter out title, timestamp lines (e.g. "4:12 PM", "Yesterday", "12/20/2026"), and pure numeric unread badges
    time_re = re.compile(r"^(?:\d{1,2}:\d{2}(?:\s*[AP]M)?|yesterday|today|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d{1,2}/\d{1,2}/\d{2,4}|\d{1,3})$", re.I)
    msg_candidates = [ln for ln in lines if ln != title and not time_re.match(ln)]
    if msg_candidates:
        preview = " ".join(msg_candidates).strip()
        preview = re.sub(r"\b\d+\s+unread\s+messages?\b|\bअपठित\b", "", preview, flags=re.I).strip()

    has_media = bool(
        re.search(r"\b(?:photo|image|video|audio|voice\s*message|sticker|gif|document|pdf|contact\s*card|location)\b|📷|📄|🎤|🎥|\.(?:pdf|xlsx?|docx?|jpg|jpeg|png)\b", preview, re.I)
        or preview.endswith("...")
        or preview.endswith("…")
    )
    try:
        if not has_media and row_el is not None and row_el.count() > 0:
            has_media = (
                row_el.locator(
                    '[data-icon*="image" i], [data-icon*="document" i], [data-icon*="audio" i], '
                    '[data-icon*="ptt" i], [data-icon*="video" i], [data-icon*="sticker" i]'
                ).count()
                > 0
            )
    except Exception:
        pass
    return title, preview, has_media


def _mark_existing_coordinator_ack_chats_unread(
    page: Any,
    state: Dict[str, Any],
    events: List[Dict[str, Any]],
) -> int:
    """
    One-time sweep across visible sidebar chats: any already-read chat whose last message says
    'coordinator will reply / हमारी टीम डिटेल्स चेक...' is marked back Unread and locked for coordinators.
    """
    if state.get("retro_coord_unread_done_v1"):
        return 0
    marked_count = 0
    try:
        rows = page.locator('#pane-side div[role="listitem"], #pane-side div[role="row"]')
        cnt = min(30, rows.count())
        targets: List[tuple[str, str]] = []
        for idx in range(cnt):
            try:
                r = rows.nth(idx)
                # Skip rows that are already marked unread
                if r.locator('[aria-label*="unread" i], [aria-label*="अपठित"], [data-icon="unread-count"], [data-testid="icon-unread-count"]').count() > 0:
                    continue
                raw_txt = r.inner_text() or ""
                if not raw_txt or not _COORDINATOR_DEFER_RE.search(raw_txt):
                    continue
                row_title, preview, _ = _extract_sidebar_row_parts(r, raw_txt)
                if row_title:
                    targets.append((row_title, preview or raw_txt[:80]))
            except Exception:
                continue

        for row_title, preview in targets[:15]:
            ok_u, locked_norm = _mark_chat_unread_in_sidebar(page, row_title)
            state.setdefault("coordinator_unread_locks", {})[row_title] = {
                "ts": time.time(),
                "row_norm": locked_norm,
                "msg_sig": "retro_coord_ack",
                "preview": re.sub(r"\s+", " ", preview.strip())[:80],
            }
            if ok_u:
                marked_count += 1
                events = _append_event(
                    events,
                    "COORDINATOR_RETRO_UNREAD",
                    row_title,
                    preview[:80],
                    "Marked prior coordinator-deferred chat back Unread",
                    1.0,
                    "COORDINATOR_HANDOFF",
                )
                print(f"[RETRO MARKED UNREAD] {row_title}", flush=True)
    except Exception as exc:
        print(f"[RETRO UNREAD SWEEP ERROR] {exc}", flush=True)

    state["retro_coord_unread_done_v1"] = True
    _save_bot_state(state)
    return marked_count


def _is_open_chat_group(page: Any, bubbles: Optional[List[Dict[str, Any]]] = None, header_title: str = "") -> bool:
    """Strictly detects whether the active WhatsApp chat is a Group chat (@g.us JID, header participants/avatar, multi-sender bubbles, IndexedDB) so machine replies NEVER go to groups."""
    for b in (bubbles or []):
        if "@g.us" in str(b.get("msgUid") or "").lower():
            return True
    try:
        hdr_info = page.evaluate(
            """async (title) => {
              const hdr = document.querySelector('#main header');
              const hdrText = hdr ? (hdr.innerText || '') : '';
              const hasGroupIcon = !!(hdr && hdr.querySelector('[data-icon="default-group"], [data-icon="group"], [data-icon="community"]'));
              let idbIsGroup = false;
              try {
                const want = String(title || '').trim().toLowerCase();
                if (want && typeof indexedDB !== 'undefined') {
                  for (const dbName of ['model-storage', 'wawc']) {
                    const db = await new Promise((resolve) => {
                      try {
                        const req = indexedDB.open(dbName);
                        req.onsuccess = () => resolve(req.result);
                        req.onerror = () => resolve(null);
                        setTimeout(() => resolve(null), 700);
                      } catch { resolve(null); }
                    });
                    if (!db || !db.objectStoreNames || !db.objectStoreNames.contains('chat')) {
                      try { if (db) db.close(); } catch {}
                      continue;
                    }
                    try {
                      const rows = await new Promise((res) => {
                        try {
                          const tx = db.transaction('chat', 'readonly');
                          const g = tx.objectStore('chat').getAll(undefined, 500);
                          g.onsuccess = () => res(g.result || []);
                          g.onerror = () => res([]);
                        } catch { res([]); }
                      });
                      for (const r of rows) {
                        const nm = String(r?.name || r?.formattedTitle || '').trim().toLowerCase();
                        const jid = String(r?.id || r?.wid || '');
                        if (nm && nm === want && (jid.includes('@g.us') || r?.isGroup)) {
                          idbIsGroup = true;
                          break;
                        }
                      }
                    } finally {
                      try { db.close(); } catch {}
                    }
                    if (idbIsGroup) break;
                  }
                }
              } catch {}
              return { hdrText, hasGroupIcon, idbIsGroup };
            }""",
            header_title,
        )
        if isinstance(hdr_info, dict):
            if hdr_info.get("hasGroupIcon") or hdr_info.get("idbIsGroup"):
                return True
            sub_s = str(hdr_info.get("hdrText") or "")
            if re.search(r"\b(?:participants|members|group\s*info|tap\s+here\s+for\s+group|click\s+here\s+for\s+group)\b|सदस्य|ग्रुप\s*जानकारी", sub_s, re.I):
                return True
            # Group header subtitle lists comma-separated member names (e.g. "Alice, Bob, You" or "Ravi, +91...")
            for line in sub_s.splitlines()[1:]:
                if line.count(",") >= 1 and not re.search(r"last\s+seen|online|typing|tap\s+here|click\s+here", line, re.I):
                    return True
    except Exception:
        pass
    distinct_phones = {str(b.get("senderPhone") or "") for b in (bubbles or []) if b.get("dir") == "in" and b.get("senderPhone")}
    if len(distinct_phones) >= 2:
        return True
    if any(b.get("hasGroupSenderTag") for b in (bubbles or []) if b.get("dir") == "in"):
        return True
    t_low = str(header_title or "").lower()
    if re.search(r"\b(group|team|dispatch|dispach|final\s+loading|cargo\s+system)\b", t_low):
        return True
    return False


def _sync_indexeddb_group_intelligence(page: Any, owner_phone: str = "") -> None:
    """Passively reads IndexedDB group-metadata, chat names, and contact phone mappings so >4-group staff & customer profiles stay synced across new & existing groups."""
    try:
        payload = page.evaluate(
            """async () => {
              const outGroups = [];
              try {
                if (typeof indexedDB === 'undefined') return outGroups;
                for (const dbName of ['model-storage', 'wawc']) {
                  const db = await new Promise((resolve) => {
                    try {
                      const req = indexedDB.open(dbName);
                      req.onsuccess = () => resolve(req.result);
                      req.onerror = () => resolve(null);
                      setTimeout(() => resolve(null), 900);
                    } catch { resolve(null); }
                  });
                  if (!db || !db.objectStoreNames) {
                    try { if (db) db.close(); } catch {}
                    continue;
                  }
                  const readAll = async (storeName, limitN = 2500) => {
                    if (!db.objectStoreNames.contains(storeName)) return [];
                    return await new Promise((res) => {
                      const rows = [];
                      try {
                        const tx = db.transaction(storeName, 'readonly');
                        const cur = tx.objectStore(storeName).openCursor();
                        cur.onsuccess = (ev) => {
                          const c = ev.target.result;
                          if (!c || rows.length >= limitN) return res(rows);
                          rows.push(c.value);
                          c.continue();
                        };
                        cur.onerror = () => res(rows);
                      } catch { res(rows); }
                    });
                  };
                  const [chats, metas, contacts, participantsRows] = await Promise.all([
                    readAll('chat', 1500),
                    readAll('group-metadata', 1000),
                    readAll('contact', 4000),
                    readAll('participant', 1200),
                  ]);
                  try { db.close(); } catch {}

                  const contactMap = new Map();
                  for (const c of contacts) {
                    const idRaw = String(c?.id?._serialized || c?.id || '').trim();
                    if (!idRaw) continue;
                    const pnRaw = String(c?.phoneNumber?._serialized || c?.phoneNumber || (idRaw.endsWith('@c.us') || idRaw.endsWith('@s.whatsapp.net') ? idRaw : '')).replace(/@.*/, '');
                    const nm = String(c?.name || c?.shortName || c?.pushname || '').trim();
                    const prev = contactMap.get(idRaw) || {};
                    contactMap.set(idRaw, { phone: pnRaw || prev.phone || '', name: nm || prev.name || '' });
                  }

                  const chatNameMap = new Map();
                  for (const ch of chats) {
                    const cid = String(ch?.id?._serialized || ch?.id || '').trim();
                    const nm = String(ch?.name || ch?.formattedTitle || ch?.subject || '').trim();
                    if (cid && nm) chatNameMap.set(cid, nm);
                  }
                  for (const gm of metas) {
                    const gid = String(gm?.id?._serialized || gm?.id || '').trim();
                    const subj = String(gm?.subject || gm?.name || '').trim();
                    if (gid && subj) chatNameMap.set(gid, subj);
                  }

                  const groupPartMap = new Map();
                  const addPart = (gid, pRaw) => {
                    if (!gid || !gid.endsWith('@g.us') || !pRaw) return;
                    const pid = String(pRaw?.id?._serialized || pRaw?.id || pRaw?._serialized || pRaw || '').trim();
                    if (!pid) return;
                    if (!groupPartMap.has(gid)) groupPartMap.set(gid, new Set());
                    groupPartMap.get(gid).add(pid);
                  };

                  for (const pr of participantsRows) {
                    const gid = String(pr?.groupId?._serialized || pr?.groupId || pr?.id?._serialized || pr?.id || '').trim();
                    for (const p of (Array.isArray(pr?.participants) ? pr.participants : [])) addPart(gid, p);
                  }
                  for (const gm of metas) {
                    const gid = String(gm?.id?._serialized || gm?.id || '').trim();
                    for (const p of (Array.isArray(gm?.participants) ? gm.participants : [])) addPart(gid, p);
                  }

                  for (const [gid, pSet] of groupPartMap.entries()) {
                    const gName = chatNameMap.get(gid) || gid;
                    const parts = [];
                    for (const pid of pSet) {
                      const cInfo = contactMap.get(pid) || {};
                      parts.push({
                        lid: pid.includes('@lid') ? pid : '',
                        phone: cInfo.phone || (pid.endsWith('@c.us') ? pid.replace(/@.*/, '') : ''),
                        name: cInfo.name || '',
                      });
                    }
                    if (parts.length > 0 || (gName && gName !== gid)) {
                      outGroups.push({ groupJid: gid, groupName: gName, participants: parts });
                    }
                  }
                  // Also include any @g.us group chats from IndexedDB chat/group-metadata even if participants list wasn't cached yet
                  for (const [cid, cname] of chatNameMap.entries()) {
                    if (cid.endsWith('@g.us') && !groupPartMap.has(cid) && cname && cname !== cid) {
                      outGroups.push({ groupJid: cid, groupName: cname, participants: [] });
                    }
                  }
                  if (outGroups.length > 0) break;
                }
              } catch {}
              return outGroups;
            }"""
        )
        if isinstance(payload, list) and len(payload) > 0:
            _call_local_whatsapp_ml({
                "action": "sync_group_intelligence",
                "accountOwnerPhone": owner_phone,
                "groups": payload[:1000],
            })
            print(f"[GROUP INTEL SYNC] Synced {len(payload)} group rosters to >4-group staff approval queue.", flush=True)
    except Exception:
        pass


def _extract_open_chat_phone(
    page: Any,
    bubbles: Optional[List[Dict[str, Any]]] = None,
    header_title: str = "",
    state: Optional[Dict[str, Any]] = None,
) -> str:
    """Resolves sender mobile digits for the active chat (works for both unsaved numbers, saved contacts, and @lid sessions)."""
    # 1. Check bubble data-id JIDs (e.g. false_918383897299@c.us_...)
    for b in reversed(bubbles or []):
        cand = re.sub(r"\D", "", str(b.get("senderPhone") or ""))
        if 10 <= len(cand) <= 15:
            return cand[-10:] if len(cand) >= 10 else cand

    # 2. Check #main header attributes or visible subtitle
    try:
        hdr_info = page.evaluate(
            """() => {
              const main = document.querySelector('#main');
              if (!main) return '';
              const hdr = main.querySelector('header');
              if (!hdr) return '';
              const pieces = [hdr.innerText || ''];
              for (const el of hdr.querySelectorAll('[data-id],[title],[aria-label]')) {
                const a = el.getAttribute('data-id') || el.getAttribute('title') || el.getAttribute('aria-label') || '';
                if (a) pieces.push(a);
              }
              return pieces.join(' ');
            }"""
        )
        m_jid = re.search(r"(\d{10,15})@(?:c\.us|s\.whatsapp\.net)", str(hdr_info or ""))
        if m_jid:
            return m_jid.group(1)[-10:]
        m_tel = re.search(r"\+?\d[\d\s\-]{8,16}\d", str(hdr_info or ""))
        if m_tel:
            d = re.sub(r"\D", "", m_tel.group(0))
            if 10 <= len(d) <= 15:
                return d[-10:]
    except Exception:
        pass

    # 3. Direct digits in header_title
    m_hdr = re.search(r"\+?\d[\d\s\-]{8,16}\d", header_title or "")
    if m_hdr:
        d = re.sub(r"\D", "", m_hdr.group(0))
        if 10 <= len(d) <= 15:
            return d[-10:]

    # 4. Cached resolved phone in bot state
    if state and header_title:
        cached_p = str(state.get("resolved_chat_phones", {}).get(header_title) or "").strip()
        if cached_p:
            return cached_p

    # 5. Sidebar known contacts index
    if header_title and os.path.exists(KNOWN_CHATS_PATH):
        try:
            known = json.load(open(KNOWN_CHATS_PATH, "r", encoding="utf-8"))
            if isinstance(known, list):
                low_t = header_title.strip().lower()
                for item in known:
                    c_name = str(item.get("name") or item.get("chatKey") or "").strip().lower()
                    if c_name == low_t:
                        p = re.sub(r"\D", "", str(item.get("phone") or ""))
                        if len(p) >= 10:
                            if state is not None:
                                state.setdefault("resolved_chat_phones", {})[header_title] = p[-10:]
                            return p[-10:]
        except Exception:
            pass

    # 5b. Fast WhatsApp Web IndexedDB contact lookup (resolves saved contacts in <50ms even with @lid JIDs!)
    if header_title:
        try:
            idb_phone = page.evaluate(
                """async (targetTitle) => {
                  const norm = (s) => String(s || '').trim().toLowerCase().replace(/\\s+/g, ' ');
                  const want = norm(targetTitle);
                  if (!want || typeof indexedDB === 'undefined') return '';
                  for (const dbName of ['model-storage', 'wawc']) {
                    const db = await new Promise((resolve) => {
                      try {
                        const req = indexedDB.open(dbName);
                        req.onsuccess = () => resolve(req.result);
                        req.onerror = () => resolve(null);
                        setTimeout(() => resolve(null), 1200);
                      } catch { resolve(null); }
                    });
                    if (!db || !db.objectStoreNames) continue;
                    try {
                      for (const stName of ['contact', 'chat']) {
                        if (!db.objectStoreNames.contains(stName)) continue;
                        const rows = await new Promise((res) => {
                          try {
                            const tx = db.transaction(stName, 'readonly');
                            const g = tx.objectStore(stName).getAll(undefined, 800);
                            g.onsuccess = () => res(g.result || []);
                            g.onerror = () => res([]);
                          } catch { res([]); }
                        });
                        for (const r of rows) {
                          if (!r || typeof r !== 'object') continue;
                          const cands = [r.name, r.pushname, r.shortName, r.formattedTitle, r.verifiedName].map(norm);
                          if (!cands.includes(want)) continue;
                          const idFields = [r.phoneNumber, r.id, r.pnJid, r.wid, JSON.stringify(r)].filter(Boolean);
                          for (const f of idFields) {
                            const m = String(f).match(/(\\d{10,15})(?::\\d+)?@(?:c\\.us|s\\.whatsapp\\.net)/i);
                            if (m && m[1]) return m[1];
                          }
                        }
                      }
                    } finally {
                      try { db.close(); } catch {}
                    }
                  }
                  return '';
                }""",
                header_title,
            )
            d_idb = re.sub(r"\D", "", str(idb_phone or ""))
            owner_10 = re.sub(r"\D", "", str((state or {}).get("account_owner_phone") or ""))[-10:]
            if 10 <= len(d_idb) <= 15 and d_idb[-10:] != owner_10:
                if state is not None:
                    state.setdefault("resolved_chat_phones", {})[header_title] = d_idb[-10:]
                return d_idb[-10:]
        except Exception:
            pass

    # 6. One-time Contact Info right-drawer inspection (catches saved contacts when WhatsApp Web uses @lid JIDs)
    checked_map = state.setdefault("contact_info_checked", {}) if state is not None else {}
    if header_title and (time.time() - float(checked_map.get(header_title, 0) or 0) > 3600.0):
        checked_map[header_title] = time.time()
        try:
            owner_10 = re.sub(r"\D", "", str((state or {}).get("account_owner_phone") or ""))[-10:]
            before_lines = set(
                ln.strip()
                for ln in str(page.evaluate("() => (document.querySelector('#app') || document.body).innerText || ''") or "").splitlines()
                if ln.strip()
            )
            clicked_hdr = False
            for h_sel in (
                '#main header [data-testid="conversation-info-header-chat-title"]',
                '#main header span[title]',
                '#main header',
            ):
                loc = page.locator(h_sel).first
                if loc.count() > 0 and loc.is_visible():
                    loc.click()
                    clicked_hdr = True
                    break
            if clicked_hdr:
                time.sleep(1.1)
                try:
                    after_txt = str(page.evaluate("() => (document.querySelector('#app') || document.body).innerText || ''") or "")
                    new_lines = [ln.strip() for ln in after_txt.splitlines() if ln.strip() and ln.strip() not in before_lines]
                    txt_s = "\n".join(new_lines)
                    if txt_s and not re.search(r"group\s*info|participants|members|created\s+by", txt_s, re.I):
                        # Match international +CC formatted phone numbers from newly opened Contact Info drawer only!
                        for m_d in re.finditer(r"(\+\d{1,3}[\s\-]?\d[\d\s\-]{7,14}\d)", txt_s):
                            digs = re.sub(r"\D", "", m_d.group(0))
                            if 10 <= len(digs) <= 15:
                                d10 = digs[-10:]
                                if d10 and d10 != owner_10:
                                    if state is not None:
                                        state.setdefault("resolved_chat_phones", {})[header_title] = d10
                                    return d10
                finally:
                    try:
                        page.keyboard.press("Escape")
                        time.sleep(0.25)
                    except Exception:
                        pass
        except Exception:
            pass

    return ""


def _build_localized_read_ack(lang: Optional[str]) -> str:
    l = str(lang or "").strip().lower()
    if l == "hindi":
        return "नमस्ते, आपका मैसेज मिल गया है — हमारी टीम डिटेल्स चेक करके तुरंत अपडेट शेयर कर रही है 🙂"
    if l == "english":
        return "Hi! We received your message — our coordinator is checking the details and will update you shortly 🙂"
    if l == "chinese":
        return "您好，已收到您的消息 — 我们的客服正在核对详情，马上回复您 🙂"
    if l == "tamil":
        return "வணக்கம், உங்கள் செய்தி கிடைத்தது — எங்கள் குழு விவரங்களைச் சரிபார்த்து விரைவில் பதில் அளிக்கும் 🙂"
    if l == "punjabi":
        return "ਸਤ ਸ੍ਰੀ ਅਕਾਲ ਜੀ, ਤੁਹਾਡਾ ਸੁਨੇਹਾ ਮਿਲ ਗਿਆ ਹੈ — ਸਾਡੀ ਟੀਮ ਵੇਰਵੇ ਚੈੱਕ ਕਰਕੇ ਹੁਣੇ ਅਪਡੇਟ ਦਿੰਦੀ ਹੈ 🙂"
    return "Haanji sir, aapka message read kar liya hai — humare coordinator details verify karke abhi update share karte hain 👍"


def _list_chat_bubbles_with_direction(page: Any) -> List[Dict[str, Any]]:
    """
    Universal 2026 WhatsApp Web chat-bubble reader.
    Supports both legacy `.message-in`/`.message-out` classes AND modern `[data-id]` DOM nodes
    using tail icons, check-marks, `You:` sender markers, and horizontal bubble alignment.
    """
    try:
        items = page.evaluate(
            """() => {
              const main = document.querySelector('#main');
              if (!main) return [];
              const mainRect = main.getBoundingClientRect();
              const hdrEl = main.querySelector('header span[dir="auto"], header span[title]');
              const hdrName = ((hdrEl?.getAttribute('title') || hdrEl?.textContent || '')).trim().toLowerCase();

              let nodes = Array.from(main.querySelectorAll('div.message-in, div.message-out'));
              let usedDataId = false;
              if (nodes.length === 0) {
                nodes = Array.from(main.querySelectorAll('[data-testid="msg-container"], [data-id]'));
                usedDataId = true;
              }

              const out = [];
              nodes.forEach((el, domIdx) => {
                const cls = String(el.className || '');
                const hasTextEl = !!el.querySelector('.selectable-text, [data-testid="selectable-text"], [data-pre-plain-text]');
                const hasRealImg = Array.from(el.querySelectorAll('[data-testid="image-thumb"] img, [data-testid="media-url-provider"] img, img[src^="blob:"], img[src^="data:image"]')).some((im) => {
                  if (im.classList && im.classList.contains('emoji')) return false;
                  const src = String(im.getAttribute('src') || '');
                  if (src.startsWith('data:image') && src.length < 300) return false;
                  const rect = im.getBoundingClientRect();
                  return (rect.width >= 60 && rect.height >= 60) || src.startsWith('blob:');
                });
                const hasMedia = !!(hasRealImg || el.querySelector('[data-testid="image-thumb"], [data-testid="media-url-provider"], img[src^="blob:"], [title*=".pdf" i], [title*=".jpg" i], [title*=".jpeg" i], [title*=".png" i], [title*=".webp" i], [title*=".xlsx" i], [title*=".xls" i], [title*=".csv" i], [title*=".docx" i], [title*=".doc" i], [title*=".txt" i], [data-testid="document-thumb"], button[aria-label*="Play voice" i], span[data-icon*="audio" i]'));
                if (usedDataId && !hasTextEl && !hasMedia) return;

                let dir = 'in';
                if (cls.includes('message-out')) {
                  dir = 'out';
                } else if (cls.includes('message-in')) {
                  dir = 'in';
                } else if (
                  el.querySelector('[data-icon="tail-out"], [data-icon*="check"], [aria-label="You:"], [aria-label*=" Read "], [aria-label*=" Delivered "], [aria-label*=" Sent "]')
                ) {
                  dir = 'out';
                } else if (el.querySelector('[data-icon="tail-in"]')) {
                  dir = 'in';
                } else {
                  const pre = el.querySelector('[data-pre-plain-text]')?.getAttribute('data-pre-plain-text') || '';
                  const sender = pre.includes(']') ? pre.split(']').pop().replace(/:\\s*$/, '').trim().toLowerCase() : '';
                  if (sender === 'you') {
                    dir = 'out';
                  } else if (hdrName && sender && sender === hdrName) {
                    dir = 'in';
                  } else {
                    const inner = el.querySelector('[data-pre-plain-text], .copyable-text') || el.firstElementChild || el;
                    const r = inner.getBoundingClientRect();
                    dir = ((r.x - mainRect.x) / Math.max(1, mainRect.width)) > 0.30 ? 'out' : 'in';
                  }
                }

                const selEls = Array.from(el.querySelectorAll('span.selectable-text, .selectable-text, [data-testid="selectable-text"]'))
                  .filter(s => !s.closest('[data-testid="quoted-message"]'));
                const txtParts = [];
                for (const s of selEls) {
                  const t = (s.innerText || '').trim();
                  if (t && !txtParts.includes(t)) txtParts.push(t);
                }
                if (txtParts.length === 0) {
                  const copyEl = el.querySelector('[data-pre-plain-text], .copyable-text');
                  if (copyEl && !copyEl.closest('[data-testid="quoted-message"]')) {
                    const fallbackTxt = (copyEl.innerText || '').trim();
                    if (fallbackTxt) txtParts.push(fallbackTxt);
                  }
                }
                const prePlain = el.querySelector('[data-pre-plain-text]')?.getAttribute('data-pre-plain-text') || '';
                const dataIdAttr = el.getAttribute('data-id') || el.closest('[data-id]')?.getAttribute('data-id') || '';
                const msgUid = String(dataIdAttr || prePlain || ('idx_' + domIdx)).trim();
                const jidM = String(dataIdAttr || '').match(/(?:^|_)(?:true|false)_(\\d{10,15})@(?:c\\.us|s\\.whatsapp\\.net)|(\\d{10,15})@(?:c\\.us|s\\.whatsapp\\.net)/i);
                const senderPhone = (jidM && (jidM[1] || jidM[2])) ? (jidM[1] || jidM[2]) : '';
                const preSender = prePlain.includes(']') ? prePlain.split(']').pop().replace(/:\\s*$/, '').trim().toLowerCase() : '';
                const hasAuthorHeaderEl = !!(
                  dir === 'in' &&
                  (
                    el.querySelector('[data-testid="author"], [data-testid="msg-author"]') ||
                    Array.from(el.querySelectorAll('span[dir="auto"], span[aria-label]')).some((sp) => {
                      if (sp.closest('[data-testid="quoted-message"]') || sp.closest('.selectable-text') || sp.closest('[data-testid="selectable-text"]')) return false;
                      if (sp.closest('[data-testid="msg-meta"]')) return false;
                      const txt = (sp.innerText || '').trim();
                      if (!txt || txt.length > 48 || /^\\d{1,2}:\\d{2}/.test(txt)) return false;
                      const copyEl = el.querySelector('[data-pre-plain-text], .copyable-text');
                      if (!copyEl) return false;
                      return !!(sp.compareDocumentPosition(copyEl) & Node.DOCUMENT_POSITION_FOLLOWING);
                    })
                  )
                );
                const hasGroupSenderTag = !!(
                  dir === 'in' &&
                  (
                    String(dataIdAttr || '').includes('@g.us') ||
                    hasAuthorHeaderEl ||
                    (hdrName && preSender && preSender !== 'you' && preSender !== hdrName)
                  )
                );
                const docEl = el.querySelector('[title*="." i], [data-testid="document-thumb"] [title], [data-icon*="document" i]');
                const docTitleText = docEl ? (docEl.getAttribute('title') || docEl.innerText || '').trim() : '';
                out.push({
                  domIdx,
                  usedDataId,
                  msgUid,
                  senderPhone,
                  hasGroupSenderTag,
                  prePlain,
                  dir,
                  text: txtParts.join(' ').trim(),
                  hasImg: !!(hasRealImg || el.querySelector('[data-testid="image-thumb"], [data-testid="media-url-provider"]')),
                  hasPdf: !!(el.querySelector('[data-testid="document-thumb"], [data-icon*="document" i], [data-icon="audio-download"]') || /\\.(?:pdf|xlsx|xls|csv|ods|docx|doc|txt|rtf|json|xml|html|md|zip|rar|7z|jpg|jpeg|png|webp|mp3|ogg|opus|m4a|wav)$/i.test(docTitleText)),
                  pdfName: docTitleText || 'attachment.bin',
                  hasVoice: !!el.querySelector('button[aria-label*="Play voice" i], button[aria-label*="voice message" i], span[data-icon*="audio" i], span[data-icon="ptt-play"], span[data-icon="ptt-pause"], audio'),
                });
              });
              return out;
            }"""
        )
        return items if isinstance(items, list) else []
    except Exception:
        return []


def _extract_logged_in_owner_info(page: Any, state: Optional[Dict[str, Any]] = None) -> tuple[str, str]:
    """Reads the currently logged-in WhatsApp account mobile digits & display name from localStorage / IndexedDB / Profile drawer."""
    owner_phone = ""
    owner_name = ""
    try:
        info = page.evaluate(
            """async () => {
              let phone = '';
              let name = '';
              const collectPhoneFromStr = (str) => {
                if (!str || phone) return;
                const jid = String(str).match(/(\\d{10,15})(?::\\d+)?@(?:s\\.whatsapp\\.net|c\\.us)/i);
                if (jid && jid[1]) {
                  phone = jid[1];
                }
              };
              try {
                collectPhoneFromStr(localStorage.getItem('last-wid-md') || '');
                collectPhoneFromStr(localStorage.getItem('last-wid') || '');
                for (let i = 0; i < localStorage.length; i++) {
                  const k = localStorage.key(i) || '';
                  const v = localStorage.getItem(k) || '';
                  if (/wid|me|user|phone/i.test(k)) {
                    collectPhoneFromStr(v);
                    if (!name && /pushname|name/i.test(k)) {
                      const clean = String(v).replace(/["']/g, '').trim();
                      if (clean && clean.length <= 45) name = clean;
                    }
                  }
                }
              } catch {}

              if (!phone && typeof indexedDB !== 'undefined') {
                try {
                  const db = await new Promise((resolve) => {
                    const req = indexedDB.open('wawc');
                    req.onsuccess = () => resolve(req.result);
                    req.onerror = () => resolve(null);
                    setTimeout(() => resolve(null), 1200);
                  });
                  if (db && db.objectStoreNames) {
                    for (const storeName of ['user', 'keyval', 'contact']) {
                      if (!db.objectStoreNames.contains(storeName)) continue;
                      const rows = await new Promise((res) => {
                        try {
                          const tx = db.transaction(storeName, 'readonly');
                          const st = tx.objectStore(storeName);
                          const g = st.getAll(undefined, 25);
                          g.onsuccess = () => res(g.result || []);
                          g.onerror = () => res([]);
                        } catch {
                          res([]);
                        }
                      });
                      for (const r of rows) {
                        const s = JSON.stringify(r || '');
                        collectPhoneFromStr(s);
                        if (phone) break;
                      }
                      if (phone) break;
                    }
                    try { db.close(); } catch {}
                  }
                } catch {}
              }
              return { phone, name };
            }"""
        )
        if isinstance(info, dict):
            owner_phone = re.sub(r"\D", "", str(info.get("phone") or ""))
            owner_name = str(info.get("name") or "").strip()
    except Exception:
        pass

    # Fallback: read own phone/name once from WhatsApp Web left profile drawer if localStorage had @lid only
    if not owner_phone and state is not None and not state.get("_checked_profile_drawer"):
        state["_checked_profile_drawer"] = True
        try:
            for psel in (
                'header [data-testid="menu-bar-profile-pic"]',
                '#side header button[aria-label*="Profile" i]',
                '#side header div[role="button"] img',
                '#side header span[data-icon="default-user"]',
                'header [aria-label*="Profile" i]',
            ):
                ploc = page.locator(psel).first
                if ploc.count() > 0 and ploc.is_visible():
                    ploc.click()
                    time.sleep(1.1)
                    drawer_txt = page.evaluate("() => (document.querySelector('#app') || document.body).innerText || ''")
                    m_tel = re.search(r"(\+\d[\d\s\-]{8,16}\d)", str(drawer_txt or ""))
                    if m_tel:
                        d = re.sub(r"\D", "", m_tel.group(1))
                        if 10 <= len(d) <= 15:
                            owner_phone = d
                    for bsel in ('button[aria-label="Back"]', '[data-icon="back"]', '[aria-label*="Back" i]'):
                        bloc = page.locator(bsel).first
                        if bloc.count() > 0 and bloc.is_visible():
                            bloc.click()
                            time.sleep(0.4)
                            break
                    else:
                        page.keyboard.press("Escape")
                        time.sleep(0.4)
                    break
        except Exception:
            try:
                page.keyboard.press("Escape")
            except Exception:
                pass

    if not owner_phone and state is not None:
        owner_phone = str(state.get("account_owner_phone") or "")
    if not owner_name and state is not None:
        owner_name = str(state.get("account_owner_name") or "")
    return owner_phone, owner_name


def _extract_logged_in_owner_phone(page: Any) -> str:
    phone, _ = _extract_logged_in_owner_info(page, None)
    return phone


def _extract_bubble_media(page: Any, b: Dict[str, Any]) -> tuple[Optional[str], Optional[str], Optional[str], Optional[str], Optional[str]]:
    img_b64: Optional[str] = None
    pdf_b64: Optional[str] = None
    pdf_name: Optional[str] = None
    audio_b64: Optional[str] = None
    audio_mime: Optional[str] = None

    loc = None
    msg_uid = str(b.get("msgUid") or "").strip()
    if msg_uid and not msg_uid.startswith("idx_") and ("@" in msg_uid or msg_uid.startswith("true_") or msg_uid.startswith("false_")):
        try:
            esc_uid = msg_uid.replace("\\", "\\\\").replace('"', '\\"')
            uid_loc = page.locator(f'#main [data-id="{esc_uid}"]')
            if uid_loc.count() > 0:
                loc = uid_loc.first
        except Exception:
            loc = None
    if loc is None:
        dom_sel = '#main [data-testid="msg-container"], #main [data-id]' if b.get("usedDataId") else "#main div.message-in, #main div.message-out"
        loc = page.locator(dom_sel).nth(int(b.get("domIdx", 0)))

    if b.get("hasImg"):
        try:
            loc.scroll_into_view_if_needed(timeout=2000)
            dl_img_btn = loc.locator("[data-icon='media-download'], button[aria-label*='Download' i]").first
            if dl_img_btn.count() > 0 and dl_img_btn.is_visible() and loc.locator("img[src^='blob:']").count() == 0:
                try:
                    dl_img_btn.click(timeout=2000)
                    page.wait_for_timeout(1500)
                except Exception:
                    pass
            img_data_url = loc.evaluate(
                """async (root) => {
                  const imgs = Array.from(root.querySelectorAll('[data-testid="media-url-provider"] img, [data-testid="image-thumb"] img, img[src^="blob:"], img[src^="data:image"]'));
                  let best = null;
                  let bestArea = 0;
                  for (const im of imgs) {
                    if (im.classList && im.classList.contains('emoji')) continue;
                    const src = String(im.src || im.getAttribute('src') || '');
                    if (!src) continue;
                    if (src.startsWith('data:image') && src.length < 300) continue;
                    const r = im.getBoundingClientRect();
                    const nw = im.naturalWidth || 0;
                    const nh = im.naturalHeight || 0;
                    const area = Math.max(nw * nh, r.width * r.height);
                    if ((nw > 0 && nw < 60 && nh > 0 && nh < 60) && r.width < 60) continue;
                    if (src.startsWith('blob:') && area >= bestArea) { best = im; bestArea = area + 1; }
                    else if (area > bestArea) { best = im; bestArea = area; }
                  }
                  if (!best) return '';
                  try { best.scrollIntoView({ block: 'center' }); } catch {}
                  const src = String(best.src || '');
                  if (src.startsWith('data:image') && src.length > 400) return src;
                  if (src.startsWith('blob:')) {
                    const r = await fetch(src);
                    const blob = await r.blob();
                    if (blob.size < 300) return '';
                    return await new Promise((res) => {
                      const fr = new FileReader();
                      fr.onloadend = () => res(String(fr.result || ''));
                      fr.readAsDataURL(blob);
                    });
                  }
                  return '';
                }"""
            )
            if isinstance(img_data_url, str) and "base64," in img_data_url:
                cand_b64 = img_data_url.split("base64,", 1)[1].strip()
                if len(cand_b64) >= 400:
                    img_b64 = cand_b64
            if not img_b64:
                thumb = loc.locator('[data-testid="image-thumb"] img, [data-testid="media-url-provider"] img, img[src^="blob:"]').first
                if thumb.count() > 0:
                    try:
                        bb = thumb.bounding_box()
                        if bb and bb.get("width", 0) >= 60 and bb.get("height", 0) >= 60:
                            raw_png = thumb.screenshot()
                            if raw_png and len(raw_png) >= 400:
                                img_b64 = base64.b64encode(raw_png).decode("ascii")
                    except Exception:
                        pass
            if not img_b64:
                print(f"[MEDIA DIAG] hasImg=True but img_b64 empty for uid={msg_uid!r} domIdx={b.get('domIdx')}", flush=True)
        except Exception as img_exc:
            print(f"[MEDIA DIAG] image extract error for uid={msg_uid!r}: {img_exc}", flush=True)
            img_b64 = None

    if b.get("hasVoice"):
        try:
            loc.scroll_into_view_if_needed(timeout=2000)
            audio_count = loc.locator("audio").count()
            if audio_count == 0:
                play_btn = loc.locator("button[aria-label*='Play voice' i], button[aria-label*='voice message' i], span[data-icon='ptt-play'], span[data-icon*='audio' i]")
                if play_btn.count() > 0:
                    play_btn.first.click(timeout=2500)
                    page.wait_for_timeout(1200)
                    loc.evaluate("el => { const a = el.querySelector('audio'); if (a && !a.paused) a.pause(); }")
            audio_data_url = loc.evaluate(
                """async (el) => {
                  const a = el.querySelector('audio');
                  const src = a && (a.currentSrc || a.src || (a.querySelector('source') && a.querySelector('source').src));
                  if (!src) return '';
                  const r = await fetch(src);
                  const blob = await r.blob();
                  return await new Promise((res) => {
                    const fr = new FileReader();
                    fr.onloadend = () => res(String(fr.result || ''));
                    fr.readAsDataURL(blob);
                  });
                }"""
            )
            if isinstance(audio_data_url, str) and "base64," in audio_data_url:
                header_part, b64_part = audio_data_url.split("base64,", 1)
                m_mime = re.search(r"data:([^;]+);", header_part)
                audio_mime = m_mime.group(1) if m_mime else "audio/ogg"
                audio_b64 = b64_part
        except Exception:
            audio_b64 = None

    if b.get("hasPdf"):
        try:
            pdf_name = str(b.get("pdfName") or "attachment.pdf")
            doc_title_el = loc.locator("[title*='.' i]")
            doc_btn = loc.locator("[data-icon='audio-download'], [data-icon='media-download'], [data-testid='document-thumb'], [data-icon*='document' i], div[role='button'][title*='.' i]")
            if doc_title_el.count() > 0 or doc_btn.count() > 0:
                dl_target = doc_btn.first if doc_btn.count() > 0 else doc_title_el.first
                with page.expect_download(timeout=14000) as dl_info:
                    dl_target.click()
                dl = dl_info.value
                suggested = getattr(dl, "suggested_filename", "") or pdf_name
                if suggested:
                    pdf_name = str(suggested)
                dl_path = dl.path()
                if dl_path and os.path.exists(dl_path) and os.path.getsize(dl_path) <= 25 * 1024 * 1024:
                    with open(dl_path, "rb") as pf:
                        raw_bytes = pf.read()
                    low_name = pdf_name.lower()
                    is_img_doc = (
                        low_name.endswith((".jpg", ".jpeg", ".png", ".webp", ".bmp", ".gif", ".heic"))
                        or raw_bytes[:3] == b"\xff\xd8\xff"
                        or raw_bytes[:4] == b"\x89PNG"
                    )
                    is_audio_doc = (
                        low_name.endswith((".ogg", ".opus", ".mp3", ".wav", ".m4a", ".aac", ".amr", ".webm"))
                        or raw_bytes[:4] == b"OggS"
                        or raw_bytes[:4] == b"RIFF"
                        or raw_bytes[:3] == b"ID3"
                    )
                    if is_audio_doc:
                        if not audio_b64:
                            audio_b64 = base64.b64encode(raw_bytes).decode("ascii")
                            audio_mime = "audio/mp3" if low_name.endswith(".mp3") else "audio/wav" if low_name.endswith(".wav") else "audio/mp4" if low_name.endswith(".m4a") else "audio/ogg"
                        pdf_b64 = None
                    elif is_img_doc:
                        if not img_b64:
                            img_b64 = base64.b64encode(raw_bytes).decode("ascii")
                        pdf_b64 = None
                    else:
                        pdf_b64 = base64.b64encode(raw_bytes).decode("ascii")
                try:
                    if dl_path and os.path.exists(dl_path):
                        os.remove(dl_path)
                except Exception:
                    pass
        except Exception:
            pdf_b64 = None

    return img_b64, pdf_b64, pdf_name, audio_b64, audio_mime


def _extract_trailing_incoming_bubbles(
    page: Any,
    max_trailing: int = 10,
    bot_sent_prefixes: Optional[set[str]] = None,
    replied_sigs: Optional[set[str]] = None,
    bubbles: Optional[List[Dict[str, Any]]] = None,
    skip_media_download: bool = False,
) -> tuple[str, List[Dict[str, Any]]]:
    """Extracts contact title and unreplied trailing incoming bubbles (skipping expensive media downloads for already-replied IDs)."""
    header_title = _extract_open_chat_title(page)

    if bubbles is None:
        bubbles = _list_chat_bubbles_with_direction(page)
    if not bubbles:
        return header_title, []

    sent_set = bot_sent_prefixes or set()
    trailing: List[Dict[str, Any]] = []
    # Walk backwards across up to last 18 bubbles; stop at any human/historical 'out' reply,
    # while skipping over replies just sent by our own bot so rapid multi-questions remain visible!
    for b in reversed(bubbles[-18:]):
        if b.get("dir") == "out":
            norm_out = re.sub(r"\s+", " ", str(b.get("text") or "").strip().lower())[:72]
            if norm_out and norm_out in sent_set:
                continue
            break
        trailing.append(b)
    trailing.reverse()
    trailing = trailing[-max(1, max_trailing):]

    out_items: List[Dict[str, Any]] = []
    replied_set = replied_sigs or set()
    for b in trailing:
        q_text = str(b.get("text") or "").strip()
        msg_uid = str(b.get("msgUid") or "")
        pdf_name_hint = str(b.get("pdfName") or "")
        raw_sig = f"{header_title}::{msg_uid}::{q_text[:100]}::{1 if b.get('hasImg') else 0}::{1 if b.get('hasPdf') else 0}::{1 if b.get('hasVoice') else 0}:{pdf_name_hint if b.get('hasPdf') else ''}"
        msg_sig = hashlib.sha256(raw_sig.encode("utf-8")).hexdigest()[:24]
        if raw_sig in replied_set or msg_sig in replied_set:
            continue

        if skip_media_download:
            img_b64, pdf_b64, pdf_name, audio_b64, audio_mime = (None, None, pdf_name_hint or None, None, None)
        else:
            img_b64, pdf_b64, pdf_name, audio_b64, audio_mime = _extract_bubble_media(page, b)

        if q_text or img_b64 or pdf_b64 or audio_b64 or b.get("hasImg") or b.get("hasPdf") or b.get("hasVoice"):
            out_items.append({
                "dom_idx": int(b.get("domIdx", 0)),
                "used_data_id": bool(b.get("usedDataId", False)),
                "msg_uid": msg_uid,
                "raw_sig": raw_sig,
                "msg_sig": msg_sig,
                "sender_phone": str(b.get("senderPhone") or ""),
                "pre_plain": str(b.get("prePlain") or ""),
                "text": q_text,
                "img_b64": img_b64,
                "pdf_b64": pdf_b64,
                "pdf_name": pdf_name,
                "audio_b64": audio_b64,
                "audio_mime": audio_mime,
            })
    return header_title, out_items


def _extract_latest_incoming_from_open_chat(page: Any) -> tuple[str, str, Optional[str], Optional[str], Optional[str]]:
    header_title, items = _extract_trailing_incoming_bubbles(page, max_trailing=1)
    if not items:
        return header_title, "", None, None, None
    last_item = items[-1]
    return header_title, last_item["text"], last_item["img_b64"], last_item["pdf_b64"], last_item["pdf_name"]


def _process_manual_outbox(page: Any, state: Dict[str, Any], events: List[Dict[str, Any]]) -> None:
    if not os.path.exists(MANUAL_OUTBOX_PATH):
        return
    try:
        items = json.load(open(MANUAL_OUTBOX_PATH, "r", encoding="utf-8"))
        if not isinstance(items, list) or len(items) == 0:
            return
        os.remove(MANUAL_OUTBOX_PATH)
    except Exception:
        return

    for item in items:
        chat_key = str(item.get("chatKey") or "").strip()
        reply_text = str(item.get("replyText") or "").strip()
        question_text = str(item.get("questionText") or "").strip()
        if not chat_key or not reply_text:
            continue
        if _open_chat_by_name(page, chat_key):
            if _human_type_and_send(page, reply_text):
                state.setdefault("last_reply_ts", {})[chat_key] = time.time()
                state.get("pending_human", {}).pop(chat_key, None)
                events = _append_event(events, "MANUAL_REPLIED", chat_key, question_text, reply_text, 0.96, "EMPLOYEE_MANUAL")
                try:
                    if question_text:
                        _call_local_whatsapp_ml({
                            "action": "learn_human_reply",
                            "chatKey": chat_key,
                            "senderName": chat_key,
                            "senderPhone": str(state.get("resolved_chat_phones", {}).get(chat_key, "")),
                            "isGroupChat": False,
                            "questionText": question_text,
                            "humanReplyText": reply_text,
                            "imageSummary": "",
                        })
                        _save_local_qa_log(chat_key, chat_key, question_text, reply_text, "EMPLOYEE_MANUAL", 0.96, True)
                except Exception:
                    pass


def _parse_pre_plain_epoch(pre_plain: str) -> Optional[float]:
    """Parses WhatsApp data-pre-plain-text '[HH:MM, DD/MM/YYYY] Sender:' into epoch seconds."""
    m = re.search(r"\[(\d{1,2}:\d{2}(?:\s*[APap][Mm])?),\s*(\d{1,2}/\d{1,2}/\d{2,4})\]", pre_plain or "")
    if not m:
        return None
    time_part = re.sub(r"\s+", " ", m.group(1).strip()).upper()
    date_part = m.group(2).strip()
    now_ts = time.time()
    candidates: List[float] = []
    for fmt in ("%I:%M %p %d/%m/%Y", "%I:%M %p %m/%d/%Y", "%H:%M %d/%m/%Y", "%H:%M %m/%d/%Y", "%H:%M %d/%m/%y", "%H:%M %m/%d/%y"):
        try:
            dt = datetime.strptime(f"{time_part} {date_part}", fmt)
            ts = dt.timestamp()
            if abs(ts - now_ts) <= 86400 * 365:
                candidates.append(ts)
        except Exception:
            continue
    if not candidates:
        return None
    return min(candidates, key=lambda x: abs(x - now_ts))


def _classify_media_kind_and_mime(orig_name: str, raw_bytes: bytes, default_kind: str, default_mime: str, default_ext: str) -> tuple[str, str, str]:
    ext = os.path.splitext(orig_name or "")[1].lower()
    if not ext or len(ext) > 7:
        if raw_bytes[:4] == b"\x89PNG":
            ext = ".png"
        elif raw_bytes[:3] == b"\xff\xd8\xff":
            ext = ".jpg"
        elif raw_bytes[:4] == b"%PDF":
            ext = ".pdf"
        elif raw_bytes[:4] == b"OggS":
            ext = ".ogg"
        elif raw_bytes[:4] == b"RIFF" and raw_bytes[8:12] == b"WEBP":
            ext = ".webp"
        elif raw_bytes[:4] == b"RIFF" and raw_bytes[8:12] == b"WAVE":
            ext = ".wav"
        elif raw_bytes[:3] == b"ID3":
            ext = ".mp3"
        else:
            ext = default_ext

    if ext in (".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".heic"):
        mime = "image/png" if ext == ".png" else "image/webp" if ext == ".webp" else "image/gif" if ext == ".gif" else "image/jpeg"
        return "image", mime, ext
    if ext == ".pdf":
        return "pdf", "application/pdf", ext
    if ext in (".xlsx", ".xls", ".csv", ".ods"):
        mime = (
            "text/csv"
            if ext == ".csv"
            else "application/vnd.ms-excel"
            if ext == ".xls"
            else "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        )
        return "excel", mime, ext
    if ext in (".txt", ".log", ".md", ".json", ".xml", ".rtf"):
        mime = "application/json" if ext == ".json" else "text/plain"
        return "text", mime, ext
    if ext in (".docx", ".doc"):
        mime = "application/vnd.openxmlformats-officedocument.wordprocessingml.document" if ext == ".docx" else "application/msword"
        return "word", mime, ext
    if ext in (".ogg", ".opus", ".mp3", ".wav", ".m4a", ".aac", ".amr", ".webm"):
        mime = "audio/mpeg" if ext == ".mp3" else "audio/wav" if ext == ".wav" else "audio/mp4" if ext == ".m4a" else "audio/ogg"
        return "audio", mime, ext
    if ext in (".mp4", ".mov", ".mkv"):
        return "video", "video/mp4", ext
    return default_kind, default_mime, ext


def _extract_quick_text_preview(raw_bytes: bytes, ext: str) -> str:
    try:
        if ext in (".txt", ".csv", ".json", ".md", ".log", ".xml", ".rtf"):
            return raw_bytes[:4096].decode("utf-8", errors="ignore").replace("\r", " ").strip()[:400]
    except Exception:
        pass
    return ""


def _save_incoming_media_for_preview(
    chat_title: str,
    sender_phone: str,
    img_b64: Optional[str],
    pdf_b64: Optional[str],
    pdf_name: Optional[str],
    audio_b64: Optional[str],
    audio_mime: Optional[str],
    caption: str = "",
    msg_uid: str = "",
    direction: str = "in",
) -> List[Dict[str, Any]]:
    """Persists ALL WhatsApp media files (JPG/PNG, PDF, Excel/CSV, TXT, Word, Voice/Audio, Docs) to ml_customs/data/whatsapp_media/ with SHA-1 deduplication & profiling metadata."""
    saved: List[Dict[str, Any]] = []
    if not (img_b64 or pdf_b64 or audio_b64):
        return saved
    try:
        base_dir = os.path.dirname(KNOWN_CHATS_PATH)
        media_dir = os.path.join(base_dir, "whatsapp_media")
        os.makedirs(media_dir, exist_ok=True)
        index_path = os.path.join(base_dir, "whatsapp_media_index.json")
        ts_ms = int(time.time() * 1000)
        safe_chat = re.sub(r"[^a-zA-Z0-9_-]+", "_", str(chat_title or "chat"))[:28].strip("_") or "chat"

        existing: List[Dict[str, Any]] = []
        if os.path.exists(index_path):
            try:
                raw_idx = json.load(open(index_path, "r", encoding="utf-8"))
                if isinstance(raw_idx, list):
                    existing = raw_idx
            except Exception:
                existing = []

        existing_keys = {
            (str(x.get("chatKey") or "").strip().lower(), str(x.get("fileSha1") or ""))
            for x in existing
            if x.get("fileSha1")
        }

        def _write_item(default_kind: str, raw_b64: str, orig_name: str, default_mime: str, default_ext: str) -> None:
            clean_b64 = raw_b64.split("base64,", 1)[-1].strip()
            raw_bytes = base64.b64decode(clean_b64)
            if not raw_bytes or len(raw_bytes) > 25 * 1024 * 1024:
                return
            sha1_hex = hashlib.sha1(raw_bytes).hexdigest()[:16]
            dedupe_key = (str(chat_title or "Client").strip().lower(), sha1_hex)
            if dedupe_key in existing_keys:
                # Return existing entry so profiling still links it without duplicating disk file
                for ex in existing:
                    if str(ex.get("chatKey") or "").strip().lower() == dedupe_key[0] and str(ex.get("fileSha1") or "") == sha1_hex:
                        saved.append(ex)
                        return
                return

            kind, mime, ext = _classify_media_kind_and_mime(orig_name, raw_bytes, default_kind, default_mime, default_ext)
            safe_orig_stem = re.sub(r"[^a-zA-Z0-9._-]+", "_", os.path.splitext(os.path.basename(orig_name or ""))[0])[:28].strip("_")
            stem_part = f"_{safe_orig_stem}" if safe_orig_stem else ""
            fname = f"{ts_ms}_{safe_chat}_{kind}{stem_part}_{sha1_hex[:6]}{ext}"
            fpath = os.path.join(media_dir, fname)
            with open(fpath, "wb") as mf:
                mf.write(raw_bytes)
            text_prev = _extract_quick_text_preview(raw_bytes, ext)
            rec = {
                "id": f"{ts_ms}_{kind}_{sha1_hex[:8]}",
                "chatKey": str(chat_title or "Client"),
                "senderPhone": str(sender_phone or ""),
                "kind": kind,
                "fileName": fname,
                "originalName": str(orig_name or fname),
                "mimeType": mime,
                "fileSizeBytes": len(raw_bytes),
                "fileSha1": sha1_hex,
                "msgUid": str(msg_uid or ""),
                "direction": "out" if direction == "out" else "in",
                "caption": str(caption or "")[:200],
                "extractedSummary": text_prev,
                "createdAt": datetime.now(timezone.utc).isoformat(),
            }
            existing_keys.add(dedupe_key)
            existing.append(rec)
            saved.append(rec)

        if img_b64:
            _write_item("image", img_b64, f"image_{ts_ms}.jpg", "image/jpeg", ".jpg")
        if pdf_b64:
            _write_item("document", pdf_b64, str(pdf_name or f"document_{ts_ms}.pdf"), "application/octet-stream", ".pdf")
        if audio_b64:
            a_mime = str(audio_mime or "audio/ogg")
            a_ext = ".mp3" if "mp3" in a_mime or "mpeg" in a_mime else ".wav" if "wav" in a_mime else ".m4a" if "mp4" in a_mime else ".ogg"
            _write_item("audio", audio_b64, f"voice_{ts_ms}{a_ext}", a_mime, a_ext)

        if saved:
            existing = existing[-5000:]
            tmp_idx = f"{index_path}.tmp"
            with open(tmp_idx, "w", encoding="utf-8") as idxf:
                json.dump(existing, idxf, ensure_ascii=False, indent=2)
            os.replace(tmp_idx, index_path)
    except Exception:
        pass
    return saved


def _handle_open_chat_if_needed(
    page: Any,
    state: Dict[str, Any],
    events: List[Dict[str, Any]],
    cfg: Dict[str, Any],
    baseline_only: bool = False,
    connected_ts: float = 0.0,
    from_unread: bool = False,
    ignore_human_cooldown: bool = False,
) -> bool:
    bot_sent_map = state.setdefault("bot_sent_out_sigs", {})
    rules_cfg = _load_developer_rules_config()
    no_copy_mode = cfg.get("dataSyncMode") == "no_copy"
    owner_phone = str(state.get("account_owner_phone") or "")
    handled_any = False
    replies_in_burst = 0
    seen_q_in_burst: set[str] = set()
    needs_coordinator_unread = False
    last_defer_q = ""
    last_defer_sig = ""
    last_handled_title = ""

    # Up to 3 rapid passes so any new questions arriving while Q1 was thinking are also answered sequentially 1-by-1!
    for pass_idx in range(3):
        all_bubbles = _list_chat_bubbles_with_direction(page)
        header_title = _extract_open_chat_title(page)
        sent_prefixes = set(str(x) for x in bot_sent_map.get(header_title, []))
        replied_set = set(str(k) for k in state.get("replied_sigs", {}).keys())
        header_title, trailing_items = _extract_trailing_incoming_bubbles(
            page,
            max_trailing=10,
            bot_sent_prefixes=sent_prefixes,
            replied_sigs=replied_set,
            bubbles=all_bubbles,
            skip_media_download=baseline_only,
        )
        if not trailing_items:
            break

        is_group_chat = _is_open_chat_group(page, all_bubbles, header_title)
        if is_group_chat:
            # STRICT POLICY: Never reply in groups, but PASSIVELY read participant messages to enrich customer profiles & >4-group staff list.
            if header_title:
                state.setdefault("known_group_chats", {})[header_title] = time.time()
            observed_group_msgs = []
            group_jid_seen = ""
            for b in all_bubbles:
                mu = str(b.get("msgUid") or "")
                m_gid = re.search(r"([0-9]{10,22}@g\.us)", mu, re.I)
                if m_gid and not group_jid_seen:
                    group_jid_seen = m_gid.group(1)
            for item in trailing_items:
                msg_sig = str(item.get("msg_sig") or "")
                if msg_sig:
                    state.setdefault("replied_sigs", {})[msg_sig] = time.time()
                q_obs = str(item.get("text") or "").strip()
                sp_obs = re.sub(r"\D", "", str(item.get("sender_phone") or ""))
                pre_obs = str(item.get("pre_plain") or "")
                sn_obs = ""
                if "]" in pre_obs:
                    sn_obs = pre_obs.split("]", 1)[1].rstrip(": ").strip()
                if q_obs or sp_obs or sn_obs:
                    observed_group_msgs.append({
                        "chatKey": header_title,
                        "chatJid": group_jid_seen or header_title,
                        "isGroup": True,
                        "senderPhone": sp_obs,
                        "senderName": sn_obs,
                        "text": q_obs[:220],
                    })
            if not no_copy_mode and observed_group_msgs:
                try:
                    _call_local_whatsapp_ml({
                        "action": "sync_group_intelligence",
                        "accountOwnerPhone": owner_phone,
                        "observedMessages": observed_group_msgs[:10],
                        "noCopy": no_copy_mode,
                    })
                except Exception:
                    pass
            sent_group_bc = False
            latest_grp_ts = _get_latest_bubble_epoch(all_bubbles)
            grp_cooldown = float(rules_cfg.get("cooldownGroupSec") or GROUP_CONVO_COOLDOWN_SEC)
            grp_convo_active = bool(
                rules_cfg.get("waitWhenHumanConversing", True)
                and latest_grp_ts is not None
                and (time.time() - latest_grp_ts) < grp_cooldown
            )
            if grp_convo_active and header_title:
                print(
                    f"[GROUP COOLDOWN] Humans active in '{header_title}' ({int(time.time() - (latest_grp_ts or time.time()))}s < {int(grp_cooldown)}s) — skipping interruption.",
                    flush=True,
                )
            elif not baseline_only and trailing_items:
                sent_group_bc = _maybe_send_inbound_priority_broadcast(
                    page, state, events, chat_title=header_title, phone="", is_group=True
                )
            _save_bot_state(state)
            return sent_group_bc

        sender_phone = _extract_open_chat_phone(page, all_bubbles, header_title, state)
        if sender_phone and header_title and not is_group_chat:
            state.setdefault("resolved_chat_phones", {})[header_title] = sender_phone

        vip_phones_now = _load_vip_full_access_phones_10()
        sender_digits_10 = re.sub(r"\D", "", str(sender_phone or ""))[-10:]
        is_vip_sender_chat = bool(len(sender_digits_10) == 10 and sender_digits_10 in vip_phones_now)

        if not baseline_only and not ignore_human_cooldown and not is_vip_sender_chat and rules_cfg.get("waitWhenHumanConversing", True):
            cd_sec = int(rules_cfg.get("cooldown1on1Sec") or HUMAN_CONVO_COOLDOWN_1ON1_SEC)
            last_q_txt = str(trailing_items[-1].get("text") or "").strip()
            is_rule_or_vip_cmd = bool(re.match(r"^(?:rules?|instructions?|problem)\s*[:=\-]", last_q_txt, re.I))
            if not is_rule_or_vip_cmd:
                human_active, last_act_ts, _cd_reason = _detect_active_1on1_human_convo(
                    all_bubbles, sent_prefixes, cd_sec
                )
                if human_active and header_title:
                    watch_map = state.setdefault("human_cooldown_watch", {})
                    prev_entry = watch_map.get(header_title) or {}
                    watch_map[header_title] = {
                        "chatTitle": header_title,
                        "phone": sender_phone,
                        "lastActivityTs": last_act_ts or time.time(),
                        "cooldownSec": cd_sec,
                        "isGroup": False,
                        "queuedAt": float(prev_entry.get("queuedAt") or time.time()),
                    }
                    if not prev_entry:
                        events = _append_event(
                            events,
                            "HUMAN_CONVO_COOLDOWN",
                            header_title,
                            last_q_txt[:120],
                            f"Deferring reply for {cd_sec // 60}m inactivity while humans converse",
                            1.0,
                            "HUMAN_COOLDOWN",
                        )
                    _save_bot_state(state)
                    print(
                        f"[HUMAN COOLDOWN 3M] Deferring '{header_title}' — operator & client conversing (wait {cd_sec}s inactivity).",
                        flush=True,
                    )
                    return False

        if baseline_only:
            # Preserve very fresh incoming bubbles (<300s old) so queries sent during deploy/restart are never swallowed
            now_base = time.time()
            marked_any_old = False
            for item in trailing_items:
                msg_ts = _parse_pre_plain_epoch(str(item.get("pre_plain") or ""))
                if msg_ts is not None and msg_ts >= (now_base - 300.0):
                    continue
                msg_sig = str(item.get("msg_sig") or "")
                if not msg_sig:
                    q_text = item["text"]
                    msg_uid = str(item.get("msg_uid") or "")
                    raw_sig = f"{header_title}::{msg_uid}::{q_text[:100]}::{1 if item['img_b64'] else 0}::{1 if item['pdf_b64'] else 0}::{1 if item.get('audio_b64') else 0}:{item['pdf_name'] or ''}"
                    msg_sig = hashlib.sha256(raw_sig.encode("utf-8")).hexdigest()[:24]
                state.setdefault("replied_sigs", {})[msg_sig] = now_base
                marked_any_old = True
            if marked_any_old:
                _save_bot_state(state)
            return False

        ctx_lines: List[str] = []
        for cb in all_bubbles[:-len(trailing_items)][-6:]:
            c_txt = str(cb.get("text") or "").strip()
            if c_txt:
                ctx_lines.append(f"{'Me' if cb.get('dir') == 'out' else header_title}: {c_txt[:420]}")

        new_items_in_pass = 0
        for idx_b, item in enumerate(trailing_items):
            q_text = item["text"]
            msg_uid = str(item.get("msg_uid") or "")
            pre_plain = str(item.get("pre_plain") or "")
            img_b64 = item["img_b64"]
            pdf_b64 = item["pdf_b64"]
            pdf_name = item["pdf_name"]
            audio_b64 = item.get("audio_b64")
            audio_mime = item.get("audio_mime")
            item_phone = sender_phone or str(item.get("sender_phone") or "")
            prior_burst_ctx = [str(p.get("text") or "").strip()[:180] for p in trailing_items[:idx_b] if str(p.get("text") or "").strip()]
            item_recent_ctx = "\n".join(ctx_lines + [f"{header_title}: {t}" for t in prior_burst_ctx])
            raw_sig = str(item.get("raw_sig") or f"{header_title}::{msg_uid}::{q_text[:100]}::{1 if img_b64 else 0}::{1 if pdf_b64 else 0}::{1 if audio_b64 else 0}:{pdf_name or ''}")
            msg_sig = str(item.get("msg_sig") or hashlib.sha256(raw_sig.encode("utf-8")).hexdigest()[:24])
            if raw_sig in state.get("replied_sigs", {}) or msg_sig in state.get("replied_sigs", {}):
                continue

            msg_ts = _parse_pre_plain_epoch(pre_plain)
            if from_unread:
                fresh_cutoff = time.time() - 259200.0
            else:
                fresh_cutoff = max(connected_ts - 600.0, time.time() - 7200.0) if connected_ts > 0 else (time.time() - 7200.0)
            if msg_ts is not None and msg_ts < fresh_cutoff:
                state.setdefault("replied_sigs", {})[msg_sig] = time.time()
                continue

            norm_q = re.sub(r"\s+", " ", q_text.strip().lower())
            if norm_q and norm_q in seen_q_in_burst and not img_b64 and not pdf_b64 and not audio_b64:
                state.setdefault("replied_sigs", {})[msg_sig] = time.time()
                continue
            if norm_q:
                seen_q_in_burst.add(norm_q)
            new_items_in_pass += 1

            saved_media_recs: List[Dict[str, Any]] = []
            if not no_copy_mode and (img_b64 or pdf_b64 or audio_b64):
                saved_media_recs = _save_incoming_media_for_preview(
                    header_title, item_phone, img_b64, pdf_b64, pdf_name, audio_b64, audio_mime, q_text, msg_uid=msg_uid, direction="in"
                )

            reach_note = _get_member_broadcast_reach_note(item_phone, state=state)
            res_ctx = f"[System Broadcast Provenance: {reach_note}]\n{item_recent_ctx}" if reach_note else item_recent_ctx
            res = _call_local_whatsapp_ml({
                "action": "query",
                "chatKey": header_title,
                "accountOwnerPhone": owner_phone,
                "senderName": header_title,
                "senderPhone": item_phone,
                "messageText": q_text,
                "recentChatContext": res_ctx,
                "imageBase64": img_b64,
                "pdfBase64": pdf_b64,
                "pdfFileName": pdf_name,
                "audioBase64": audio_b64,
                "audioMimeType": audio_mime,
                "savedMediaFiles": saved_media_recs,
                "isGroupChat": is_group_chat,
                "chatWasOpenedOnWhatsapp": False,
                "noCopy": no_copy_mode,
            })
            state.setdefault("replied_sigs", {})[msg_sig] = time.time()
            handled_any = True
            last_handled_title = header_title or last_handled_title
            conf_score = float(res.get("confidenceScore", 0))
            min_conf = float(cfg.get("confidenceThreshold", 0.50))

            # Dispatcher Auto-Bill & E-Way Hook
            billing_kw_list = [k.strip().lower() for k in str(cfg.get("billingGroupName") or "bill").split(",") if k.strip()]
            group_name_matched = any(k in header_title.lower() for k in billing_kw_list)
            looks_like_dispatcher_payload = bool(
                (img_b64 and re.search(r"\b(?:ussi|usi|mm|ctn|carton|pallet|plt|marka)\b", q_text, re.I))
                or (
                    re.search(r"\b[A-Z]{2}[- ]?\d{1,2}[- ]?[A-Z]{1,3}[- ]?\d{3,4}\b", q_text, re.I)
                    and re.search(r"\b(?:ussi|usi|mm)[-_ ]?\d{1,5}|\d{1,5}\s*(?:ctn|carton|pallet|plt)\b", q_text, re.I)
                )
            )
            if (group_name_matched or looks_like_dispatcher_payload) and (q_text or img_b64):
                try:
                    bill_res = _call_local_whatsapp_ml({
                        "action": "dispatcher_bill_parse",
                        "chatKey": header_title,
                        "senderName": header_title,
                        "senderPhone": item_phone,
                        "messageText": q_text,
                        "imageBase64": img_b64,
                    })
                    if bill_res.get("autoBillApproved") and bill_res.get("matched") and bill_res.get("replySummary"):
                        if _can_send_under_antiban_quota(state):
                            time.sleep(random.uniform(2.8, 5.8))
                            if _human_type_and_send(page, bill_res["replySummary"], target_bubble=item):
                                norm_sent = re.sub(r"\s+", " ", bill_res["replySummary"].strip().lower())[:72]
                                if norm_sent:
                                    bot_sent_map.setdefault(header_title, []).append(norm_sent)
                                    bot_sent_map[header_title] = bot_sent_map[header_title][-25:]
                                _record_sent_timestamp(state)
                                state.setdefault("last_reply_ts", {})[header_title] = time.time()
                                conf_pct = float(bill_res.get("billConfidence", 0.95) or 0.95)
                                events = _append_event(events, "DISPATCHER_AUTOBILL", header_title, q_text or "[Vehicle Image]", bill_res["replySummary"], conf_pct, "BILL_GROUP_ML")
                                replies_in_burst += 1
                                if replies_in_burst >= 8:
                                    break
                                continue
                except Exception:
                    pass

            reply_to_send = str(res.get("replyText") or "").strip()
            effective_conf = conf_score
            effective_src = str(res.get("replySource", "ML") or "ML")
            if cfg["mlModeEnabled"] and res.get("deleteLastBotMessage"):
                if _delete_last_outgoing_message_for_everyone(page):
                    print(f"[DELETED WRONG BOT MSG] {header_title}", flush=True)
                    events = _append_event(events, "ML_DELETED_WRONG", header_title, q_text or "", "[Deleted previous bot message]", 1.0, "SELF_CORRECTION")
            # STRICT RULE: Only reply when the bot has a genuine answer; NEVER send "coordinator will reply" filler.
            # Unanswerable chats stay silent and are immediately marked Unread for human coordinators!
            should_send_now = bool(cfg["mlModeEnabled"] and res.get("shouldReply") and reply_to_send and conf_score >= min_conf)

            if should_send_now:
                if not _can_send_under_antiban_quota(state):
                    print("[ANTI-BAN QUOTA] Hourly/Daily reply cap reached; deferring safely.", flush=True)
                    break
                is_vip_fast = bool(res.get("isVipFullAccess"))
                if is_vip_fast:
                    # VIP SLA: fast reply well within 15 seconds
                    delay_s = random.uniform(1.4, 3.0) if (pass_idx == 0 and idx_b == 0) else random.uniform(1.0, 2.0)
                else:
                    # Non-VIP Customer SLA: natural human-like pacing (30s to 5m window; keeps anti-ban & local Gemma 4 super smooth)
                    delay_s = random.uniform(28.0, 44.0) if (pass_idx == 0 and idx_b == 0) else random.uniform(8.0, 16.0)
                time.sleep(delay_s)
                # MANDATORY PRE-SEND CHECK: Re-verify chat is strictly Personal right before sending (never send into any group)
                pre_send_title = _extract_open_chat_title(page)
                pre_send_bubbles = _list_chat_bubbles_with_direction(page)
                if _is_open_chat_group(page, pre_send_bubbles, pre_send_title) or (
                    pre_send_title and pre_send_title in state.get("known_group_chats", {})
                ):
                    if pre_send_title:
                        state.setdefault("known_group_chats", {})[pre_send_title] = time.time()
                    _save_bot_state(state)
                    print(f"[PRE-SEND GROUP BLOCK] Aborted send to group chat '{pre_send_title}'", flush=True)
                    return False
                if _human_type_and_send(page, reply_to_send, target_bubble=item):
                    time.sleep(0.8)
                    norm_sent = re.sub(r"\s+", " ", reply_to_send.strip().lower())[:72]
                    if norm_sent:
                        bot_sent_map.setdefault(header_title, []).append(norm_sent)
                        bot_sent_map[header_title] = bot_sent_map[header_title][-25:]
                    _record_sent_timestamp(state)
                    state.setdefault("last_reply_ts", {})[header_title] = time.time()
                    if not no_copy_mode:
                        _save_local_qa_log(
                            header_title, header_title, q_text, reply_to_send,
                            effective_src, effective_conf, False
                        )
                    events = _append_event(events, "ML_REPLIED", header_title, q_text or "[Image]", reply_to_send, effective_conf, effective_src)
                    print(f"[REPLIED conf={effective_conf}] {header_title}: {reply_to_send[:70]}", flush=True)
                    # VIP File Attachments: send generated Excel / PDF / JPG / PNG reports or retrieved downloaded receipts!
                    vip_attachments = res.get("attachmentsToSend") or []
                    if isinstance(vip_attachments, list) and vip_attachments:
                        for att in vip_attachments[:3]:
                            try:
                                fpath = str(att.get("filePath") or "")
                                render_html = str(att.get("renderJpgHtml") or att.get("renderPngHtml") or "")
                                render_pdf_html = str(att.get("renderPdfHtml") or "")
                                if render_html and fpath:
                                    _render_html_to_jpg_file(page, render_html, fpath)
                                if render_pdf_html and fpath:
                                    _render_html_to_pdf_file(page, render_pdf_html, fpath)
                                if fpath and os.path.exists(fpath):
                                    ok_att = _send_whatsapp_file_attachment(
                                        page,
                                        fpath,
                                        caption=str(att.get("caption") or ""),
                                        mime_type=str(att.get("mimeType") or ""),
                                    )
                                    if ok_att:
                                        print(f"[VIP ATTACHMENT SENT] {header_title}: {os.path.basename(fpath)}", flush=True)
                                    else:
                                        print(f"[VIP ATTACHMENT NOT SENT] {header_title}: {os.path.basename(fpath)}", flush=True)
                            except Exception:
                                pass
                    defers_to_coordinator = (
                        effective_src == "READ_MANDATORY_ACK"
                        or bool(
                            re.search(
                                r"(?:coordinator|हमारी\s+टीम|team).{0,35}(?:checking|check\s+karke|चेक\s+करके|verify\s+karke|will\s+update|अपडेट\s+(?:शेयर|देंगे)|जल्द\s+ही\s+बता)|our\s+coordinator\s+will\s+reply",
                                reply_to_send,
                                re.I,
                            )
                        )
                    )
                    if defers_to_coordinator:
                        needs_coordinator_unread = True
                        last_defer_q = q_text or res.get("imageSummary", "") or "[Image Query]"
                        last_defer_sig = msg_sig
                    replies_in_burst += 1
                    if replies_in_burst >= 8:
                        break
            else:
                out_texts = [str(b.get("text") or "").strip() for b in _list_chat_bubbles_with_direction(page) if b.get("dir") == "out" and b.get("text")]
                last_out_prev = out_texts[-1] if out_texts else ""
                q_disp = q_text or res.get("imageSummary", "") or "[Image Query]"
                emp_ctx = str(res.get("employeeInternalContext") or "").strip()
                if reach_note:
                    emp_ctx = f"{emp_ctx}\n[Broadcast Provenance: {reach_note}]".strip()
                state.setdefault("pending_human", {})[header_title] = {
                    "question": q_disp,
                    "imageSummary": res.get("imageSummary", ""),
                    "last_seen_out": last_out_prev,
                    "confidence": conf_score,
                    "broadcastReachNote": reach_note,
                    "employeeInternalContext": emp_ctx,
                    "employeeSuggestedDraft": res.get("employeeSuggestedDraft", ""),
                    "ts": time.time(),
                }
                needs_coordinator_unread = True
                last_defer_q = q_disp
                last_defer_sig = msg_sig
                events = _append_event(
                    events,
                    "NO_REPLY_SILENT",
                    header_title,
                    q_disp,
                    "",
                    conf_score,
                    "SILENT_UNKNOWN" if cfg["mlModeEnabled"] else "MANUAL_ONLY",
                )
                print(f"[SILENT conf={conf_score}] No auto-reply to '{header_title}' — Employee Assist queued", flush=True)

            if q_text:
                ctx_lines.append(f"{header_title}: {q_text[:180]}")
                recent_ctx_str = "\n".join(ctx_lines[-6:])

        if new_items_in_pass == 0 or replies_in_burst >= 8:
            break

    if handled_any:
        if not baseline_only and trailing_items:
            _maybe_send_inbound_priority_broadcast(
                page,
                state,
                events,
                chat_title=last_handled_title or _extract_open_chat_title(page),
                phone=sender_phone,
                is_group=False,
                target_bubble=trailing_items[-1],
            )
        coord_target = last_handled_title or _extract_open_chat_title(page)
        if needs_coordinator_unread and coord_target and not baseline_only:
            marked_ok, locked_row_norm = _mark_chat_unread_in_sidebar(page, coord_target)
            state.setdefault("coordinator_unread_locks", {})[coord_target] = {
                "ts": time.time(),
                "row_norm": locked_row_norm,
                "msg_sig": last_defer_sig,
                "preview": re.sub(r"\s+", " ", last_defer_q.strip())[:80],
            }
            if marked_ok:
                events = _append_event(
                    events,
                    "COORDINATOR_MARKED_UNREAD",
                    coord_target,
                    last_defer_q or "[Pending Coordinator Reply]",
                    "Marked chat Unread for coordinator follow-up",
                    1.0,
                    "COORDINATOR_HANDOFF",
                )
                print(f"[MARKED UNREAD FOR COORDINATOR] {coord_target}", flush=True)
        elif coord_target and not needs_coordinator_unread:
            state.get("coordinator_unread_locks", {}).pop(coord_target, None)

        _save_bot_state(state)
        _write_qr_status(
            "connected",
            "Connected · No-Copy Privacy Mode" if no_copy_mode else "Connected · Full Sync & Live Reply Active",
            events=events,
            pending_human=state.get("pending_human"),
            login_mode=cfg.get("loginMode", "qr"),
            data_sync_mode=cfg.get("dataSyncMode", "sync_all"),
            account_owner_phone=owner_phone,
        )
    return handled_any


def _sync_next_chat_batch_concurrently(
    page: Any,
    state: Dict[str, Any],
    events: List[Dict[str, Any]],
    cfg: Dict[str, Any],
    batch_size: int = 2,
) -> None:
    """
    Incremental non-blocking post-login chat history sync (`batch_size` chats per tick)
    so live incoming unread chats ALWAYS get instant replies EVEN WHILE loading/syncing chats!
    Runs ONLY when `dataSyncMode == 'sync_all'` (skipped in safe `no_copy` testing mode).
    """
    if cfg.get("dataSyncMode") != "sync_all":
        return
    # Allow manual web trigger OR one-time v2 media-archive backfill to re-scan chats for ALL files (JPG/PDF/Excel/TXT/Voice)
    rescan_flag = os.path.join(os.path.dirname(KNOWN_CHATS_PATH), "whatsapp_media_rescan.flag")
    if os.path.exists(rescan_flag) or state.get("media_archive_version") != "v2":
        try:
            if os.path.exists(rescan_flag):
                os.remove(rescan_flag)
        except Exception:
            pass
        state["media_archive_version"] = "v2"
        state["sync_cursor"] = 0
        state["initial_history_synced"] = False
        _save_bot_state(state)
    if state.get("initial_history_synced"):
        return
    try:
        rows = page.locator('#pane-side div[role="listitem"], #pane-side div[role="row"]')
        total_scan = min(250, rows.count())
        if total_scan <= 0:
            return
        cursor = int(state.get("sync_cursor", 0))
        if cursor >= total_scan:
            state["initial_history_synced"] = True
            _save_bot_state(state)
            return

        _ensure_sqlite_wa_table()
        conn = get_conn(DB_PATH)
        history_batch: List[Dict[str, Any]] = []
        now_iso = datetime.now(timezone.utc).isoformat()
        end_idx = min(total_scan, cursor + max(1, batch_size))

        for idx in range(cursor, end_idx):
            try:
                item = rows.nth(idx)
                try:
                    item.scroll_into_view_if_needed(timeout=1800)
                except Exception:
                    pass
                if item.locator('span[aria-label*="unread" i], span[aria-label*="अपठित"], span[data-icon="unread-count"], [data-testid="icon-unread-count"]').count() > 0:
                    continue
                _human_mouse_hover(page, item)
                item.click()
                time.sleep(random.uniform(0.9, 1.5))
                header_title = _extract_open_chat_title(page)
                if not header_title or header_title == "WhatsApp Client":
                    continue
                bubbles_list = _list_chat_bubbles_with_direction(page)[-20:]
                is_sync_group = _is_open_chat_group(page, bubbles_list, header_title)
                resolved_p = "" if is_sync_group else _extract_open_chat_phone(page, bubbles_list, header_title, state)
                if resolved_p and header_title and not is_sync_group:
                    state.setdefault("resolved_chat_phones", {})[header_title] = resolved_p
                in_buf: List[str] = []
                out_buf: List[str] = []
                chat_media_saved: List[Dict[str, Any]] = []
                archived_uids = state.setdefault("archived_media_uids", {})
                media_downloads_in_chat = 0
                for b in bubbles_list:
                    direction = "out" if b.get("dir") == "out" else "in"
                    txt = str(b.get("text") or "").strip()
                    b_uid = str(b.get("msgUid") or "")
                    has_any_media = bool(b.get("hasImg") or b.get("hasPdf") or b.get("hasVoice"))
                    if has_any_media and media_downloads_in_chat < 8:
                        uid_key = f"{header_title}::{b_uid}"
                        if uid_key not in archived_uids:
                            try:
                                m_img, m_pdf, m_pdf_name, m_audio, m_audio_mime = _extract_bubble_media(page, b)
                                if m_img or m_pdf or m_audio:
                                    recs = _save_incoming_media_for_preview(
                                        header_title,
                                        resolved_p,
                                        m_img,
                                        m_pdf,
                                        m_pdf_name,
                                        m_audio,
                                        m_audio_mime,
                                        txt,
                                        msg_uid=b_uid,
                                        direction=direction,
                                    )
                                    if recs:
                                        chat_media_saved.extend(recs)
                                        media_downloads_in_chat += 1
                                        archived_uids[uid_key] = time.time()
                            except Exception:
                                pass
                    if not txt:
                        if b.get("hasImg"):
                            txt = "[Image Attachment]"
                        elif b.get("hasPdf"):
                            dname = str(b.get("pdfName") or "document.pdf")
                            txt = f"[PDF: {dname}]" if dname.lower().endswith(".pdf") else f"[FILE: {dname}]"
                        elif b.get("hasVoice"):
                            txt = "[Voice Note]"
                    if not txt:
                        continue
                    conn.execute(
                        "INSERT INTO whatsapp_chat_history (chat_key, direction, message_type, message_text, synced_at) VALUES (?, ?, ?, ?, ?)",
                        (header_title, direction, "media" if has_any_media else "text", txt[:600], now_iso),
                    )
                    if direction == "in":
                        in_buf.append(txt)
                    else:
                        out_buf.append(txt)
                if len(archived_uids) > 4000:
                    keep_keys = list(archived_uids.keys())[-2500:]
                    state["archived_media_uids"] = {k: archived_uids[k] for k in keep_keys}
                if in_buf or out_buf or chat_media_saved:
                    history_batch.append({
                        "chatKey": header_title,
                        "senderName": header_title,
                        "phoneNumber": resolved_p,
                        "isGroupChat": is_sync_group,
                        "messageText": " | ".join(in_buf[-6:]) if in_buf else (f"[Saved {len(chat_media_saved)} Media Files]" if chat_media_saved else "[Human Outgoing Arrival/Update]"),
                        "replyText": " | ".join(out_buf[-4:]) if out_buf else "",
                        "outgoingMessages": out_buf[-10:],
                        "messageType": "document" if chat_media_saved else "chat_history_sync",
                        "mediaFiles": chat_media_saved,
                    })
            except Exception:
                continue

        conn.commit()
        conn.close()

        if history_batch:
            best_group = ""
            best_hits = 0
            for item in history_batch:
                txt_b = item.get("messageText", "") + " " + item.get("replyText", "")
                hits = len(re.findall(r"\b(?:[A-Z]{2}[- ]?\d{1,2}[- ]?[A-Z]{1,3}[- ]?\d{3,4}|(?:ussi|usi|mm)[-_ ]?\d{1,5}|\d{1,4}\s*(?:ctn|carton|pallet|plt))\b", txt_b, re.I))
                if hits > best_hits:
                    best_hits = hits
                    best_group = str(item.get("chatKey") or "").strip()
            if best_group and best_hits >= 2:
                try:
                    cur_cfg = _load_bot_config()
                    prev_names = [x.strip() for x in str(cur_cfg.get("billingGroupName") or "bill").split(",") if x.strip()]
                    if best_group not in prev_names:
                        prev_names.append(best_group)
                        cur_cfg["billingGroupName"] = ", ".join(prev_names)
                        with open(BOT_CONFIG_PATH, "w", encoding="utf-8") as cfp:
                            json.dump(cur_cfg, cfp, indent=2, ensure_ascii=False)
                        print(f"[WHATSAPP-ML] Auto-detected Billing Group by Pattern: {best_group} (pattern hits={best_hits})", flush=True)
                except Exception:
                    pass

            owner_phone = str(state.get("account_owner_phone") or "")
            sync_res = _call_local_whatsapp_ml({
                "action": "ingest_chat_history",
                "accountOwnerPhone": owner_phone,
                "items": history_batch,
                "noCopy": False,
            })
            events = _append_event(
                events,
                "HISTORY_SYNCED",
                f"{end_idx}/{total_scan} Chats",
                "Incremental chat history sync (live replies active)",
                f"Stored {sync_res.get('stored', 0)} vectors ({end_idx}/{total_scan})",
                1.0,
                "WHATSAPP_HISTORY_SYNC",
            )
            print(f"[WHATSAPP-ML] Chat History Synced {end_idx}/{total_scan} -> {sync_res}", flush=True)

        state["sync_cursor"] = end_idx
        state["sync_total_scan"] = total_scan
        if end_idx >= total_scan:
            state["initial_history_synced"] = True
            state["last_history_sync_ts"] = time.time()
        _save_bot_state(state)
    except Exception as exc:
        print(f"[WHATSAPP-ML History Sync Note]: {exc}", flush=True)


def _try_pair_with_phone_number(page: Any, raw_phone: str) -> tuple[bool, str]:
    """Switches WhatsApp Web QR screen into Phone-Number Pairing Mode and extracts the 8-char linking code."""
    digits = re.sub(r"\D", "", str(raw_phone or ""))
    if len(digits) < 10:
        return False, "Enter a valid 10+ digit mobile number with country code."
    if len(digits) == 10:
        digits = "91" + digits

    try:
        trigger_selectors = (
            'span:has-text("phone number")',
            'button:has-text("phone number")',
            '[role="button"]:has-text("phone number")',
            'span:has-text("फ़ोन नंबर")',
            '[role="button"]:has-text("फ़ोन नंबर")',
        )
        for sel in trigger_selectors:
            loc = page.locator(sel).first
            if loc.count() > 0 and loc.is_visible():
                loc.click()
                time.sleep(1.5)
                break

        phone_input = None
        for isel in (
            'input[aria-label*="phone" i]',
            'input[type="tel"]',
            'form input[type="text"]',
            'input[aria-label*="Type your phone" i]',
        ):
            loc = page.locator(isel).first
            if loc.count() > 0 and loc.is_visible():
                phone_input = loc
                break

        if phone_input is None:
            return False, "Phone number pairing input box not visible yet on WhatsApp Web."

        existing_val = ""
        try:
            existing_val = (phone_input.input_value() or "").strip()
        except Exception:
            pass

        phone_input.click()
        page.keyboard.press("Control+A")
        page.keyboard.press("Backspace")
        to_type = f"+{digits}" if not existing_val or existing_val.startswith("+") else digits[-10:]
        page.keyboard.type(to_type, delay=45)
        time.sleep(0.5)

        for nsel in (
            'button:has-text("Next")',
            '[role="button"]:has-text("Next")',
            'button:has-text("आगे")',
        ):
            nloc = page.locator(nsel).first
            if nloc.count() > 0 and nloc.is_visible():
                nloc.click()
                break

        deadline = time.time() + 9.0
        while time.time() < deadline:
            try:
                code_attr = page.locator("[data-link-code]").first
                if code_attr.count() > 0:
                    raw_c = re.sub(r"[^A-Z0-9]", "", (code_attr.get_attribute("data-link-code") or "").upper())
                    if len(raw_c) >= 8:
                        return True, f"{raw_c[:4]}-{raw_c[4:8]}"
            except Exception:
                pass
            try:
                tiles = page.locator("[aria-details] span, [data-testid='link-with-phone-number-code'] span")
                if tiles.count() >= 8:
                    chars = "".join([re.sub(r"[^A-Z0-9]", "", t.upper()) for t in tiles.all_inner_texts()])
                    if len(chars) >= 8:
                        return True, f"{chars[:4]}-{chars[4:8]}"
            except Exception:
                pass
            time.sleep(0.5)

        return False, "Timed out waiting for WhatsApp 8-character pairing code (check number format)."
    except Exception as exc:
        return False, f"Pairing error: {str(exc)[:100]}"


def _snapshot_known_chats_from_sidebar(
    page: Any,
    owner_phone: str = "",
    sync_to_db: bool = True,
    state: Optional[Dict[str, Any]] = None,
) -> None:
    """Scrolls WhatsApp sidebar to scrape ALL contact names & mobile numbers, saving them tagged by owner_phone."""
    try:
        seen: Dict[str, Any] = {}
        if os.path.exists(KNOWN_CHATS_PATH):
            try:
                old = json.load(open(KNOWN_CHATS_PATH, "r", encoding="utf-8"))
                if isinstance(old, list):
                    for item in old:
                        k = f"{item.get('accountOwnerPhone','') or ''}:{item.get('chatKey') or item.get('phone') or ''}"
                        if k.strip(":"):
                            seen[k] = item
            except Exception:
                pass

        new_contacts: List[Dict[str, Any]] = []
        intel_group_names_norm: Set[str] = set()
        if os.path.exists(GROUP_INTEL_PATH):
            try:
                gi_snap = json.load(open(GROUP_INTEL_PATH, "r", encoding="utf-8"))
                for gj_snap, gmeta_snap in (gi_snap.get("groups") or {}).items():
                    if not isinstance(gmeta_snap, dict):
                        continue
                    gn_raw = str(gmeta_snap.get("groupName") or gmeta_snap.get("name") or "").strip()
                    gn_norm = _norm_title_cmp(gn_raw)
                    if gn_norm:
                        intel_group_names_norm.add(gn_norm)
                    if gn_raw:
                        ek_g = f"{owner_phone or ''}:{gn_raw}"
                        if ek_g not in seen:
                            seen[ek_g] = {
                                "chatKey": gn_raw,
                                "phone": "",
                                "name": gn_raw,
                                "groupJid": str(gj_snap),
                                "isGroup": True,
                                "isSavedContact": False,
                                "accountOwnerPhone": owner_phone,
                                "source": "whatsapp_indexeddb",
                            }
            except Exception:
                pass
        known_grp_map = (state or {}).get("known_group_chats") or {}
        known_grp_state_norm = {_norm_title_cmp(k) for k in known_grp_map.keys()}

        for step in range(45):
            rows = page.locator('#pane-side div[role="listitem"], #pane-side div[role="row"]')
            cnt = min(60, rows.count())
            for idx in range(cnt):
                try:
                    row_el = rows.nth(idx)
                    sp = row_el.locator("span[title]").first
                    title = (sp.get_attribute("title") or "").strip() if sp.count() > 0 else ""
                    if not title:
                        continue
                    row_txt = (row_el.inner_text() or "").strip()
                    title_norm = _norm_title_cmp(title)
                    is_grp_row = (
                        row_el.locator('[data-icon*="group" i], [data-icon*="community" i], svg[aria-label*="group" i]').count() > 0
                        or title_norm in intel_group_names_norm
                        or title_norm in known_grp_state_norm
                    )
                    if is_grp_row:
                        phone = ""
                    else:
                        m_phone = re.search(r"(\+?\d[\d\s\-]{8,15}\d)", f"{title} {row_txt}")
                        raw_digits = re.sub(r"\D", "", m_phone.group(1) if m_phone else title)
                        phone = _normalize_wa_digits(raw_digits) if len(raw_digits) >= 10 else ""
                    entry_key = f"{owner_phone or ''}:{title}"
                    if entry_key not in seen:
                        new_contacts.append({
                            "chatKey": title,
                            "senderName": title,
                            "phoneNumber": phone,
                            "isGroupChat": is_grp_row,
                            "messageText": re.sub(r"\s+", " ", row_txt)[:220] or f"WhatsApp Contact: {title}",
                            "messageType": "chat_history_sync",
                        })
                    seen[entry_key] = {
                        "chatKey": title,
                        "phone": phone,
                        "name": title,
                        "isGroup": is_grp_row,
                        "isSavedContact": not bool(re.match(r"^\+?\d[\d\s\-().]+$", title)),
                        "accountOwnerPhone": owner_phone,
                        "source": "whatsapp_sidebar",
                    }
                except Exception:
                    continue
            try:
                at_end = page.evaluate(
                    """() => {
                      const p = document.querySelector('#pane-side');
                      if (!p) return true;
                      const prev = p.scrollTop;
                      p.scrollTop += 420;
                      return p.scrollTop === prev || (p.scrollTop + p.clientHeight >= p.scrollHeight - 16);
                    }"""
                )
                time.sleep(0.28)
                if at_end:
                    break
            except Exception:
                break

        try:
            page.evaluate("() => { const p = document.querySelector('#pane-side'); if (p) p.scrollTop = 0; }")
        except Exception:
            pass

        with open(KNOWN_CHATS_PATH, "w", encoding="utf-8") as fp:
            json.dump(list(seen.values())[:3000], fp, ensure_ascii=False, indent=2)

        if sync_to_db and new_contacts:
            for i in range(0, len(new_contacts), 50):
                try:
                    _call_local_whatsapp_ml({
                        "action": "ingest_chat_history",
                        "accountOwnerPhone": owner_phone,
                        "items": new_contacts[i:i + 50],
                        "noCopy": False,
                    })
                except Exception:
                    pass
    except Exception:
        pass


def _normalize_target_match_keys(chat_title: str = "", phone: str = "", is_group: bool = False) -> List[str]:
    keys: List[str] = []
    if not is_group:
        d = re.sub(r"\D", "", str(phone or ""))
        if len(d) >= 10:
            # Strict unique 10-digit mobile number key prevents shared contact names from deduping distinct numbers!
            return [f"num:{d[-10:]}"]
    t = _norm_title_cmp(chat_title)
    if t and not re.match(r"^\+?\d[\d\s\-().]{6,}$", t):
        keys.append(f"{'grp' if is_group else 'chat'}:{t}")
    return keys


def _should_skip_group_members_in_campaign() -> bool:
    camp = _load_active_broadcast_campaign()
    if camp is None:
        return True
    return bool(camp.get("skipGroupMembers", True))


def _collect_group_member_details(
    page: Any,
    group_jid: str = "",
    group_name: str = "",
    bubbles: Optional[List[Dict[str, Any]]] = None,
    owner_10: str = "",
) -> Dict[str, Any]:
    """
    Collects {phone10: displayName} of all non-owner members inside a WhatsApp group
    along with unresolved participant count so we only consider a group '100% covered'
    when every non-owner member's phone number is known and already messaged.
    """
    members: Dict[str, str] = {}
    want_jid = str(group_jid or "").strip().lower()
    want_name = re.sub(r"\s+", " ", str(group_name or "").strip().lower())
    own10 = re.sub(r"\D", "", str(owner_10 or ""))[-10:]
    disk_expected_count = 0
    disk_owner_seen = False

    # 1. Read synced group intelligence roster on disk
    if os.path.exists(GROUP_INTEL_PATH):
        try:
            intel = json.load(open(GROUP_INTEL_PATH, "r", encoding="utf-8"))
            groups_meta = intel.get("groups") or {}
            if isinstance(groups_meta, dict):
                for gj, ginfo in groups_meta.items():
                    if not isinstance(ginfo, dict):
                        continue
                    g_nm = re.sub(r"\s+", " ", str(ginfo.get("groupName") or ginfo.get("name") or "").strip().lower())
                    if (want_jid and str(gj).strip().lower() == want_jid) or (want_name and g_nm == want_name):
                        try:
                            cnt_val = int(ginfo.get("participantCount") or ginfo.get("memberCount") or ginfo.get("size") or 0)
                            if cnt_val > disk_expected_count:
                                disk_expected_count = cnt_val
                        except Exception:
                            pass
            parts = intel.get("participants") or {}
            if isinstance(parts, dict):
                for p in parts.values():
                    p10 = re.sub(r"\D", "", str(p.get("phone10") or ""))[-10:]
                    if len(p10) != 10:
                        continue
                    g_jids = [str(x).strip().lower() for x in (p.get("groupJids") or [])]
                    g_names = [re.sub(r"\s+", " ", str(x).strip().lower()) for x in (p.get("groupNames") or [])]
                    if (want_jid and want_jid in g_jids) or (want_name and want_name in g_names):
                        if own10 and p10 == own10:
                            disk_owner_seen = True
                            continue
                        members[p10] = str(p.get("displayName") or p10)
        except Exception:
            pass

    idb_checked = False
    idb_unresolved_count = 0
    idb_total_raw = 0

    # 2. Live IndexedDB fallback/verification (also resolves @lid participants where phoneNumber is stored)
    if page is not None and (want_jid or want_name):
        try:
            idb_res = page.evaluate(
                """async ({ wantJid, wantName, own10 }) => {
                  const res = { checked: false, found: [], unresolved: 0, totalRaw: 0, ownerSeen: false };
                  try {
                    if (typeof indexedDB === 'undefined') return res;
                    for (const dbName of ['model-storage', 'wawc']) {
                      const db = await new Promise((resolve) => {
                        try {
                          const req = indexedDB.open(dbName);
                          req.onsuccess = () => resolve(req.result);
                          req.onerror = () => resolve(null);
                          setTimeout(() => resolve(null), 700);
                        } catch { resolve(null); }
                      });
                      if (!db || !db.objectStoreNames) {
                        try { if (db) db.close(); } catch {}
                        continue;
                      }
                      const readAll = async (storeName, limitN = 2500) => {
                        if (!db.objectStoreNames.contains(storeName)) return [];
                        return await new Promise((resolve) => {
                          const rows = [];
                          try {
                            const tx = db.transaction(storeName, 'readonly');
                            const cur = tx.objectStore(storeName).openCursor();
                            cur.onsuccess = (ev) => {
                              const c = ev.target.result;
                              if (!c || rows.length >= limitN) return resolve(rows);
                              rows.push(c.value);
                              c.continue();
                            };
                            cur.onerror = () => resolve(rows);
                          } catch { resolve(rows); }
                        });
                      };
                      const [chats, metas, contacts, participantsRows] = await Promise.all([
                        readAll('chat', 1500),
                        readAll('group-metadata', 1000),
                        readAll('contact', 4000),
                        readAll('participant', 1200),
                      ]);
                      try { db.close(); } catch {}

                      const targetJids = new Set();
                      if (wantJid) targetJids.add(wantJid);
                      for (const ch of chats) {
                        const cid = String(ch?.id?._serialized || ch?.id || '').trim().toLowerCase();
                        const nm = String(ch?.name || ch?.formattedTitle || ch?.subject || '').replace(/\\s+/g, ' ').trim().toLowerCase();
                        if (cid.endsWith('@g.us') && wantName && nm === wantName) targetJids.add(cid);
                      }
                      for (const gm of metas) {
                        const gid = String(gm?.id?._serialized || gm?.id || '').trim().toLowerCase();
                        const subj = String(gm?.subject || gm?.name || '').replace(/\\s+/g, ' ').trim().toLowerCase();
                        if (gid.endsWith('@g.us') && wantName && subj === wantName) targetJids.add(gid);
                      }
                      if (targetJids.size === 0) continue;

                      res.checked = true;
                      const contactMap = new Map();
                      for (const c of contacts) {
                        const idRaw = String(c?.id?._serialized || c?.id || '').trim();
                        if (!idRaw) continue;
                        const pnRaw = String(c?.phoneNumber?._serialized || c?.phoneNumber || (idRaw.endsWith('@c.us') || idRaw.endsWith('@s.whatsapp.net') ? idRaw : '')).replace(/@.*/, '');
                        const nm = String(c?.name || c?.shortName || c?.pushname || '').trim();
                        contactMap.set(idRaw, { phone: pnRaw, name: nm, isMe: Boolean(c?.isMe) });
                      }
                      const seenPids = new Set();
                      const resolvedMap = new Map();
                      const unresolvedPids = new Set();
                      const addPart = (pRaw) => {
                        const pid = String(pRaw?.id?._serialized || pRaw?.id || pRaw?._serialized || pRaw || '').trim();
                        if (!pid || seenPids.has(pid)) return;
                        seenPids.add(pid);
                        const info = contactMap.get(pid) || {};
                        const directPn = String(pRaw?.phoneNumber?._serialized || pRaw?.phoneNumber || '').replace(/@.*/, '');
                        const fallbackJid = (pid.endsWith('@c.us') || pid.endsWith('@s.whatsapp.net')) ? pid.replace(/@.*/, '') : '';
                        const digits = String(info.phone || directPn || fallbackJid).replace(/\\D/g, '');
                        const p10 = digits.length >= 10 ? digits.slice(-10) : '';
                        if (info.isMe || (own10 && p10 === own10)) {
                          res.ownerSeen = true;
                          return;
                        }
                        if (p10) {
                          resolvedMap.set(p10, info.name || p10);
                        } else {
                          unresolvedPids.add(pid);
                        }
                      };
                      for (const pr of participantsRows) {
                        const gid = String(pr?.groupId?._serialized || pr?.groupId || pr?.id?._serialized || pr?.id || '').trim().toLowerCase();
                        if (targetJids.has(gid)) {
                          for (const p of (Array.isArray(pr?.participants) ? pr.participants : [])) addPart(p);
                        }
                      }
                      for (const gm of metas) {
                        const gid = String(gm?.id?._serialized || gm?.id || '').trim().toLowerCase();
                        if (targetJids.has(gid)) {
                          for (const p of (Array.isArray(gm?.participants) ? gm.participants : [])) addPart(p);
                        }
                      }
                      for (const [phone10, name] of resolvedMap.entries()) {
                        res.found.push({ phone10, name });
                      }
                      res.unresolved = unresolvedPids.size;
                      res.totalRaw = seenPids.size;
                      if (res.found.length > 0 || res.unresolved > 0) break;
                    }
                  } catch {}
                  return res;
                }""",
                {"wantJid": want_jid, "wantName": want_name, "own10": own10},
            )
            if isinstance(idb_res, dict) and idb_res.get("checked"):
                idb_checked = True
                idb_unresolved_count = int(idb_res.get("unresolved") or 0)
                idb_total_raw = int(idb_res.get("totalRaw") or 0)
                idb_owner_seen = bool(idb_res.get("ownerSeen"))
                for item in (idb_res.get("found") or []):
                    p10 = re.sub(r"\D", "", str(item.get("phone10") or ""))[-10:]
                    if len(p10) == 10 and (not own10 or p10 != own10) and p10 not in members:
                        members[p10] = str(item.get("name") or p10)
            else:
                idb_owner_seen = False
        except Exception:
            idb_owner_seen = False
    else:
        idb_owner_seen = False

    # 3. Also inspect visible chat bubble senders
    for b in (bubbles or []):
        cand = re.sub(r"\D", "", str(b.get("senderPhone") or ""))
        if len(cand) >= 10:
            p10 = cand[-10:]
            if own10 and p10 == own10:
                continue
            if p10 not in members:
                members[p10] = p10

    owner_seen_any = bool(disk_owner_seen or idb_owner_seen)
    disk_unresolved = max(0, disk_expected_count - len(members) - (1 if owner_seen_any else 0))
    if idb_checked and idb_total_raw >= disk_expected_count and idb_total_raw > 0:
        unresolved_count = idb_unresolved_count
    else:
        unresolved_count = max(idb_unresolved_count, disk_unresolved)
    total_participants = max(len(members) + unresolved_count, idb_total_raw, disk_expected_count)
    return {
        "members": members,
        "unresolved_count": unresolved_count,
        "total_participants": total_participants,
        "idb_checked": idb_checked,
    }


def _collect_group_member_phones(
    page: Any,
    group_jid: str = "",
    group_name: str = "",
    bubbles: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, str]:
    """Collects {phone10: displayName} of all members inside a sent WhatsApp group from group intel JSON, IndexedDB, and chat bubbles."""
    return _collect_group_member_details(page, group_jid=group_jid, group_name=group_name, bubbles=bubbles).get("members", {})


def _record_member_reach_provenance(
    entries: List[Tuple[str, str]],
    campaign_id: str,
    channel: str,
    group_name: str = "",
    group_jid: str = "",
    message_preview: str = "",
) -> None:
    """
    Persists per-member broadcast reach provenance in MEMBER_REACH_HISTORY_PATH keyed by
    10-digit phone so operators and bot queries can immediately identify WHICH Group
    (or Direct chat) delivered the broadcast to that member even in future campaigns.
    """
    if not entries:
        return
    try:
        history: Dict[str, Any] = {}
        if os.path.exists(MEMBER_REACH_HISTORY_PATH):
            try:
                loaded = json.load(open(MEMBER_REACH_HISTORY_PATH, "r", encoding="utf-8"))
                if isinstance(loaded, dict):
                    history = loaded
            except Exception:
                history = {}
        now_iso = datetime.now(timezone.utc).isoformat()
        clean_preview = str(message_preview or "").strip()[:160]
        changed = False
        for raw_phone, raw_name in entries:
            p10 = re.sub(r"\D", "", str(raw_phone or ""))[-10:]
            if len(p10) != 10:
                continue
            rec = history.get(p10)
            if not isinstance(rec, dict):
                rec = {
                    "phone10": p10,
                    "memberName": str(raw_name or p10),
                    "allGroupNames": [],
                    "history": [],
                }
            if raw_name and (not rec.get("memberName") or rec.get("memberName") == p10):
                rec["memberName"] = str(raw_name)
            rec["lastReachedAt"] = now_iso
            rec["lastCampaignId"] = str(campaign_id or "")
            rec["lastDeliveryChannel"] = channel
            if group_name:
                rec["lastGroupName"] = group_name
                if group_jid:
                    rec["lastGroupJid"] = group_jid
                all_g = list(rec.get("allGroupNames") or [])
                if group_name not in all_g:
                    all_g.append(group_name)
                rec["allGroupNames"] = all_g[-20:]
            if clean_preview:
                rec["lastMessagePreview"] = clean_preview
            hist_list = list(rec.get("history") or [])
            hist_list.insert(
                0,
                {
                    "ts": now_iso,
                    "campaignId": str(campaign_id or ""),
                    "channel": channel,
                    "groupName": group_name,
                    "groupJid": group_jid,
                    "messagePreview": clean_preview[:120],
                },
            )
            rec["history"] = hist_list[:15]
            history[p10] = rec
            changed = True
        if changed:
            _write_json_atomic(MEMBER_REACH_HISTORY_PATH, history)
    except Exception:
        pass


def _get_member_broadcast_reach_note(phone: str, state: Optional[Dict[str, Any]] = None) -> str:
    """Returns verified human-readable reach provenance (which Group / Direct send) for a 10-digit phone."""
    p10 = re.sub(r"\D", "", str(phone or ""))[-10:]
    if len(p10) != 10:
        return ""
    if isinstance(state, dict):
        all_cov = state.get("broadcast_group_covered_members", {})
        if isinstance(all_cov, dict):
            for cid in reversed(list(all_cov.keys())):
                cmap = all_cov.get(cid)
                if isinstance(cmap, dict) and p10 in cmap:
                    info = cmap[p10]
                    grp = str((info or {}).get("groupName") or "WhatsApp Group")
                    ts_raw = str((info or {}).get("coveredAt") or "")[:19].replace("T", " ")
                    return f"Reached via WhatsApp Group '{grp}'" + (f" ({ts_raw} UTC)" if ts_raw else "")
    if os.path.exists(MEMBER_REACH_HISTORY_PATH):
        try:
            history = json.load(open(MEMBER_REACH_HISTORY_PATH, "r", encoding="utf-8"))
            rec = history.get(p10) if isinstance(history, dict) else None
            if isinstance(rec, dict):
                ch = str(rec.get("lastDeliveryChannel") or "")
                grp = str(rec.get("lastGroupName") or "")
                ts_raw = str(rec.get("lastReachedAt") or "")[:19].replace("T", " ")
                if ch == "group" and grp:
                    return f"Reached via WhatsApp Group '{grp}'" + (f" ({ts_raw} UTC)" if ts_raw else "")
                if ch == "direct":
                    return "Reached via Direct Personal WhatsApp" + (f" ({ts_raw} UTC)" if ts_raw else "")
        except Exception:
            pass
    return ""


def _record_direct_sent_phone_for_campaign(
    campaign_id: str,
    phone: str,
    chat_title: str,
    state: Dict[str, Any],
    message_preview: str = "",
) -> None:
    if not campaign_id:
        return
    p10 = re.sub(r"\D", "", str(phone or ""))[-10:]
    if len(p10) != 10:
        return
    all_sent = state.setdefault("broadcast_campaign_sent_phones", {})
    if len(all_sent) > 3:
        for old_k in list(all_sent.keys())[:-2]:
            all_sent.pop(old_k, None)
    sent_map = all_sent.setdefault(campaign_id, {})
    sent_map[p10] = {
        "name": str(chat_title or p10),
        "sentAt": datetime.now(timezone.utc).isoformat(),
    }
    _record_member_reach_provenance(
        [(p10, str(chat_title or p10))],
        campaign_id=campaign_id,
        channel="direct",
        message_preview=message_preview,
    )


def _get_campaign_covered_or_sent_phones(campaign_id: str, state: Dict[str, Any]) -> Dict[str, str]:
    """
    Returns {phone10: sourceLabel} for EVERY 10-digit number that has already received
    the campaign broadcast — either directly (inbound priority / Stage 2 personal send)
    or inside an earlier sent WhatsApp Group.
    """
    covered: Dict[str, str] = {}
    if not campaign_id:
        return covered

    cov_map = state.get("broadcast_group_covered_members", {}).get(campaign_id, {})
    if isinstance(cov_map, dict):
        for p10, info in cov_map.items():
            d10 = re.sub(r"\D", "", str(p10 or ""))[-10:]
            if len(d10) == 10:
                grp_nm = str((info or {}).get("groupName") or "Earlier Group") if isinstance(info, dict) else "Earlier Group"
                covered[d10] = f"Group: {grp_nm}"

    sent_map = state.get("broadcast_campaign_sent_phones", {}).get(campaign_id, {})
    if isinstance(sent_map, dict):
        for p10, info in sent_map.items():
            d10 = re.sub(r"\D", "", str(p10 or ""))[-10:]
            if len(d10) == 10 and d10 not in covered:
                nm = str((info or {}).get("name") or d10) if isinstance(info, dict) else d10
                covered[d10] = f"Direct: {nm}"

    if os.path.exists(BROADCAST_LOG_PATH):
        try:
            logs = json.load(open(BROADCAST_LOG_PATH, "r", encoding="utf-8"))
            if isinstance(logs, list):
                for r in logs:
                    if str(r.get("campaignId") or "") != campaign_id:
                        continue
                    if r.get("status") != "sent":
                        continue
                    if str(r.get("targetType") or "") == "group" or bool(r.get("isGroup")):
                        continue
                    r_p10 = re.sub(r"\D", "", str(r.get("phone") or ""))[-10:]
                    if len(r_p10) == 10 and r_p10 not in covered:
                        covered[r_p10] = f"Direct: {r.get('name') or r_p10}"
        except Exception:
            pass

    return covered


def _check_group_all_members_covered(
    page: Any,
    state: Dict[str, Any],
    campaign_id: str,
    group_jid: str = "",
    group_name: str = "",
    bubbles: Optional[List[Dict[str, Any]]] = None,
) -> Tuple[bool, int, int, str]:
    """
    Checks whether ALL confirmed non-owner members inside a WhatsApp group have ALREADY received
    this campaign's broadcast (either directly or via earlier sent groups).
    Returns (all_covered, member_count, unresolved_count, source_summary).
    Only returns True when len(members) > 0 AND unresolved_count == 0 AND missing == 0.
    """
    if not campaign_id or not _should_skip_group_members_in_campaign():
        return False, 0, 0, ""
    owner_10 = re.sub(r"\D", "", str(state.get("account_owner_phone") or ""))[-10:]
    details = _collect_group_member_details(
        page,
        group_jid=group_jid,
        group_name=group_name,
        bubbles=bubbles,
        owner_10=owner_10,
    )
    members = details.get("members") or {}
    unresolved_count = int(details.get("unresolved_count") or 0)
    if len(members) == 0 or unresolved_count > 0:
        return False, len(members), unresolved_count, ""

    covered_phones = _get_campaign_covered_or_sent_phones(campaign_id, state)
    uncovered = [p10 for p10 in members if p10 not in covered_phones]
    if uncovered:
        return False, len(members), 0, ""

    # Every resolved non-owner member in the group is already covered!
    seen_sources: List[str] = []
    for p10 in members:
        src = covered_phones.get(p10, "")
        if src and src not in seen_sources:
            seen_sources.append(src)
    src_summary = ", ".join(seen_sources[:3])
    if len(seen_sources) > 3:
        src_summary += f" (+{len(seen_sources) - 3} more)"
    return True, len(members), 0, (src_summary or f"All {len(members)} members already sent")


def _record_skip_all_members_covered_group(
    job: Dict[str, Any],
    state: Dict[str, Any],
    events: List[Dict[str, Any]],
    campaign_id: str,
    group_name: str,
    member_count: int,
    src_summary: str,
    inbound_prioritized: bool = False,
) -> List[Dict[str, Any]]:
    _upsert_broadcast_log(
        job,
        "not_sent",
        f"Skipped — all {member_count} member(s) already received message ({src_summary})",
        inbound_prioritized=inbound_prioritized,
        covered_by_group=src_summary,
        skip_category="all_members_covered",
    )
    _mark_target_handled_in_campaign(campaign_id, group_name, "", True, state)
    events = _append_event(
        events,
        "GROUP_ALL_MEMBERS_COVERED",
        group_name,
        f"Skipped redundant Group '{group_name}' ({member_count} members already covered)",
        src_summary,
        1.0,
        "GROUP_DEDUP_OPTIMIZER",
    )
    print(f"[GROUP ALL-COVERED SKIP] '{group_name}': all {member_count} members already received broadcast ({src_summary})", flush=True)
    return events


def _record_sent_group_coverage_and_dedupe_queue(
    page: Any,
    state: Dict[str, Any],
    events: List[Dict[str, Any]],
    campaign_id: str,
    group_jid: str,
    group_name: str,
    queue: List[Dict[str, Any]],
    bubbles: Optional[List[Dict[str, Any]]] = None,
    message_preview: str = "",
) -> int:
    """
    After a Group receives the bulk message, records all its members (including persistent group provenance
    so future customer queries show WHICH group delivered the message) and skips any pending
    individual personal messages in the campaign queue for those members so no duplicate goes out.
    """
    if not campaign_id or not _should_skip_group_members_in_campaign():
        return 0
    members = _collect_group_member_phones(page, group_jid=group_jid, group_name=group_name, bubbles=bubbles)
    if not members:
        return 0

    all_cov = state.setdefault("broadcast_group_covered_members", {})
    if len(all_cov) > 3:
        for old_k in list(all_cov.keys())[:-2]:
            all_cov.pop(old_k, None)
    cov_map = all_cov.setdefault(campaign_id, {})
    now_iso = datetime.now(timezone.utc).isoformat()
    for p10, m_name in members.items():
        if p10 not in cov_map:
            cov_map[p10] = {
                "groupName": group_name,
                "groupJid": group_jid,
                "memberName": m_name,
                "coveredAt": now_iso,
            }
    _record_member_reach_provenance(
        list(members.items()),
        campaign_id=campaign_id,
        channel="group",
        group_name=group_name,
        group_jid=group_jid,
        message_preview=message_preview,
    )

    # Update campaign coveredMembersCount
    try:
        if os.path.exists(BROADCAST_CAMPAIGN_PATH):
            camp = json.load(open(BROADCAST_CAMPAIGN_PATH, "r", encoding="utf-8"))
            if isinstance(camp, dict) and str(camp.get("campaignId") or "") == campaign_id:
                camp["coveredMembersCount"] = len(cov_map)
                _write_json_atomic(BROADCAST_CAMPAIGN_PATH, camp)
    except Exception:
        pass

    # Sweep pending personal jobs in queue whose 10-digit mobile is covered by this sent group
    skipped_count = 0
    kept_queue: List[Dict[str, Any]] = []
    for jb in queue:
        if (
            str(jb.get("kind") or "") == "PUBLIC_BROADCAST"
            and str(jb.get("campaignId") or "") == campaign_id
            and str(jb.get("targetType") or "") != "group"
            and not jb.get("isGroup")
        ):
            jb_p10 = re.sub(r"\D", "", str(jb.get("phone") or ""))[-10:]
            if jb_p10 and jb_p10 in cov_map:
                if _is_target_handled_in_campaign(campaign_id, str(jb.get("chatKey") or ""), jb_p10, False, state, include_group_cov=False):
                    skipped_count += 1
                    continue
                cov_grp = str(cov_map[jb_p10].get("groupName") or group_name)
                _upsert_broadcast_log(
                    jb,
                    "not_sent",
                    f"Covered in Group '{cov_grp}' — personal send skipped",
                    covered_by_group=cov_grp,
                    skip_category="covered_by_group",
                )
                _mark_target_handled_in_campaign(campaign_id, str(jb.get("chatKey") or ""), jb_p10, False, state)
                skipped_count += 1
                continue
        kept_queue.append(jb)

    if skipped_count > 0:
        queue[:] = kept_queue
        _write_json_atomic(NOTIFICATION_QUEUE_PATH, queue)
        events = _append_event(
            events,
            "GROUP_MEMBERS_DEDUPED",
            group_name or group_jid,
            f"Skipped {skipped_count} personal send(s) — already in Group '{group_name}'",
            f"Covered {len(members)} group members ({len(cov_map)} total in campaign)",
            1.0,
            "GROUP_DEDUP_OPTIMIZER",
        )
        print(f"[GROUP DEDUP] '{group_name}': {len(members)} members tracked, skipped {skipped_count} duplicate personal queue jobs", flush=True)
    return skipped_count


def _is_target_handled_in_campaign(
    campaign_id: str,
    chat_title: str,
    phone: str,
    is_group: bool,
    state: Dict[str, Any],
    include_group_cov: bool = True,
) -> bool:
    keys = _normalize_target_match_keys(chat_title, phone, is_group)
    if not keys:
        return True
    p10 = re.sub(r"\D", "", str(phone or ""))[-10:]
    if include_group_cov and not is_group and len(p10) == 10 and _should_skip_group_members_in_campaign():
        cov_map = state.get("broadcast_group_covered_members", {}).get(campaign_id, {})
        if p10 in cov_map:
            return True
    handled_map = state.get("broadcast_campaign_handled", {}).get(campaign_id, {})
    if any(k in handled_map for k in keys):
        return True
    if os.path.exists(BROADCAST_LOG_PATH):
        try:
            logs = json.load(open(BROADCAST_LOG_PATH, "r", encoding="utf-8"))
            if isinstance(logs, list):
                t_norm = _norm_title_cmp(chat_title)
                for r in logs:
                    if campaign_id and str(r.get("campaignId") or "") != campaign_id:
                        continue
                    r_status = str(r.get("status") or "")
                    if r_status not in ("sent", "not_sent"):
                        continue
                    if r_status == "not_sent":
                        r_skip_cat = str(r.get("skipCategory") or "").strip().lower()
                        r_reason_l = str(r.get("reason") or "").strip().lower()
                        is_permanent_skip = (
                            r_skip_cat in ("all_members_covered", "covered_by_group", "admin_only")
                            or "already received message" in r_reason_l
                            or "admin-only" in r_reason_l
                            or "read-only" in r_reason_l
                            or "not_on_whatsapp" in r_reason_l
                            or "invalid_phone" in r_reason_l
                            or "covered by group" in r_reason_l
                        )
                        if not is_permanent_skip:
                            continue
                    r_is_grp = str(r.get("targetType") or "") == "group" or bool(r.get("isGroup"))
                    r_p10 = re.sub(r"\D", "", str(r.get("phone") or ""))[-10:]
                    r_name = _norm_title_cmp(r.get("name") or r.get("chatKey") or "")
                    if not is_group and not r_is_grp:
                        if p10:
                            if r_p10 and r_p10 == p10:
                                return True
                            continue
                        elif t_norm and r_name == t_norm and not r_p10:
                            return True
                    elif is_group and r_is_grp and t_norm and r_name == t_norm:
                        return True
        except Exception:
            pass
    return False


def _mark_target_handled_in_campaign(
    campaign_id: str,
    chat_title: str,
    phone: str,
    is_group: bool,
    state: Dict[str, Any],
) -> None:
    if not campaign_id:
        return
    all_handled = state.setdefault("broadcast_campaign_handled", {})
    # Keep only last 3 campaigns to keep state compact
    if len(all_handled) > 3:
        for old_k in list(all_handled.keys())[:-2]:
            all_handled.pop(old_k, None)
    camp_map = all_handled.setdefault(campaign_id, {})
    now_t = time.time()
    for k in _normalize_target_match_keys(chat_title, phone, is_group):
        camp_map[k] = now_t


def _unread_row_needs_inbound_broadcast(
    row_title: str,
    pre_phone: str,
    is_group_row: bool,
    state: Dict[str, Any],
) -> bool:
    camp = _load_active_broadcast_campaign()
    if not camp or not camp.get("prioritizeInboundReplies", True):
        return False
    if is_group_row and not camp.get("includeGroups", True):
        return False
    if not is_group_row and not camp.get("includeContacts", True):
        return False
    owner_10 = re.sub(r"\D", "", str(state.get("account_owner_phone") or ""))[-10:]
    p10 = re.sub(r"\D", "", str(pre_phone or ""))[-10:]
    if owner_10 and p10 == owner_10:
        return False
    if not row_title and not p10:
        return False
    return not _is_target_handled_in_campaign(str(camp.get("campaignId") or ""), row_title, pre_phone, is_group_row, state)


def _maybe_send_inbound_priority_broadcast(
    page: Any,
    state: Dict[str, Any],
    events: List[Dict[str, Any]],
    chat_title: str,
    phone: str = "",
    is_group: bool = False,
    target_bubble: Optional[Dict[str, Any]] = None,
) -> bool:
    """
    Anti-Ban Inbound Priority: Whenever a contact or group texts us during an active
    bulk campaign, send their pending campaign message FIRST (as a reply!) and mark them
    sent so we never duplicate-send them later.
    """
    camp = _load_active_broadcast_campaign()
    if not camp or not camp.get("prioritizeInboundReplies", True):
        return False
    if is_group and not camp.get("includeGroups", True):
        return False
    if not is_group and not camp.get("includeContacts", True):
        return False
    campaign_id = str(camp.get("campaignId") or "")
    owner_phone = str(state.get("account_owner_phone") or "")
    owner_10 = re.sub(r"\D", "", owner_phone)[-10:]
    clean_p = re.sub(r"\D", "", str(phone or ""))
    p10 = clean_p[-10:] if len(clean_p) >= 10 else ""
    if owner_10 and p10 == owner_10:
        return False
    if _is_target_handled_in_campaign(campaign_id, chat_title, clean_p, is_group, state):
        return False
    if not _can_send_under_antiban_quota(state):
        return False

    # Match and pop any pending job for this recipient from NOTIFICATION_QUEUE_PATH
    queue: List[Dict[str, Any]] = []
    matched_job: Optional[Dict[str, Any]] = None
    matched_idx = -1
    if os.path.exists(NOTIFICATION_QUEUE_PATH):
        try:
            loaded_q = json.load(open(NOTIFICATION_QUEUE_PATH, "r", encoding="utf-8"))
            if isinstance(loaded_q, list):
                queue = loaded_q
                t_norm = re.sub(r"\s+", " ", str(chat_title or "").strip().lower())
                for idx, jb in enumerate(queue):
                    if str(jb.get("kind") or "") != "PUBLIC_BROADCAST":
                        continue
                    if campaign_id and jb.get("campaignId") and str(jb.get("campaignId")) != campaign_id:
                        continue
                    jb_is_grp = str(jb.get("targetType") or "") == "group" or bool(jb.get("isGroup"))
                    jb_p10 = re.sub(r"\D", "", str(jb.get("phone") or ""))[-10:]
                    jb_name = re.sub(r"\s+", " ", str(jb.get("name") or jb.get("chatKey") or "").strip().lower())
                    if (not is_group and not jb_is_grp and p10 and jb_p10 == p10) or (
                        (is_group and jb_is_grp and t_norm and jb_name == t_norm)
                        or (not is_group and not jb_is_grp and not p10 and not jb_p10 and t_norm and jb_name == t_norm)
                    ):
                        matched_job = jb
                        matched_idx = idx
                        break
        except Exception:
            queue = []

    if matched_job is None:
        now_iso = datetime.now(timezone.utc).isoformat()
        matched_job = {
            "jobId": f"bc_inb_{int(time.time())}_{'grp' if is_group else (p10 or 'chat')}",
            "campaignId": campaign_id,
            "kind": "PUBLIC_BROADCAST",
            "source": "INBOUND_PRIORITY_REPLY",
            "targetType": "group" if is_group else "contact",
            "isGroup": is_group,
            "allowGroupBroadcast": is_group,
            "partyVerified100Pct": True,
            "chatKey": chat_title or clean_p,
            "phone": "" if is_group else (clean_p or ""),
            "contactRefPhone": owner_phone or str(camp.get("contactRefPhone") or ""),
            "usesOwnerContactRef": True,
            "name": chat_title or clean_p,
            "priorityTier": 1 if is_group else 2,
            "priorityLabel": "Group Chat (1st)" if is_group else "Chatted + Active",
            "hasIncomingText": True,
            "isSavedContact": not bool(re.match(r"^\+?\d[\d\s\-().]{6,}$", chat_title or "")),
            "languageMode": str(camp.get("languageMode") or "auto_mix"),
            "templateText": str(camp.get("templateText") or "").strip(),
            "messageText": str(camp.get("templateText") or "").strip(),
            "wasPersonalized": False,
            "inboundPrioritized": True,
            "queuedAt": now_iso,
        }

    # If this is a Group chat, verify whether ALL resolved non-owner members already received this broadcast
    if is_group and campaign_id:
        all_cov, m_cnt, _unres, src_sum = _check_group_all_members_covered(
            page,
            state,
            campaign_id=campaign_id,
            group_jid=str(matched_job.get("groupJid") or ""),
            group_name=chat_title or str(matched_job.get("name") or ""),
        )
        if all_cov:
            if matched_idx >= 0:
                queue.pop(matched_idx)
                _write_json_atomic(NOTIFICATION_QUEUE_PATH, queue)
            events = _record_skip_all_members_covered_group(
                matched_job,
                state,
                events,
                campaign_id=campaign_id,
                group_name=chat_title or str(matched_job.get("name") or ""),
                member_count=m_cnt,
                src_summary=src_sum,
                inbound_prioritized=True,
            )
            _mark_campaign_completed_if_done(queue)
            _save_bot_state(state)
            return False

    # Verify composer is writable (e.g. skip admin-only announcement groups cleanly)
    if _locate_message_composer(page) is None:
        if matched_idx >= 0:
            queue.pop(matched_idx)
            _write_json_atomic(NOTIFICATION_QUEUE_PATH, queue)
        _upsert_broadcast_log(matched_job, "not_sent", "Admin-only / read-only chat (cannot send)", inbound_prioritized=True)
        _mark_target_handled_in_campaign(campaign_id, chat_title, clean_p, is_group, state)
        _mark_campaign_completed_if_done(queue)
        _save_bot_state(state)
        return False

    time.sleep(random.uniform(2.2, 4.8))
    msg_text = _personalize_broadcast_before_send(matched_job, int(time.time()) + len(events), owner_phone=owner_phone)
    matched_job["messageText"] = msg_text
    matched_job["usesOwnerContactRef"] = True
    matched_job["inboundPrioritized"] = True

    type_started = time.time()
    sent_ok = _human_type_and_send(page, msg_text, slow_human_typing=True, target_bubble=None if is_group else target_bubble)
    if not sent_ok:
        return False

    typing_elapsed = max(0.0, time.time() - type_started)
    norm_sent_inb = re.sub(r"\s+", " ", msg_text.strip().lower())[:72]
    if norm_sent_inb and chat_title:
        bmap = state.setdefault("bot_sent_out_sigs", {})
        bmap.setdefault(chat_title, []).append(norm_sent_inb)
        bmap[chat_title] = bmap[chat_title][-25:]
    if matched_idx >= 0:
        queue.pop(matched_idx)
        _write_json_atomic(NOTIFICATION_QUEUE_PATH, queue)

    sent_ord = _upsert_broadcast_log(
        matched_job,
        "sent",
        f"⚡ Inbound Priority — texted first, replied ({typing_elapsed:.1f}s)",
        inbound_prioritized=True,
    )
    _record_sent_timestamp(state)
    _mark_target_handled_in_campaign(campaign_id, chat_title, clean_p, is_group, state)
    if not is_group and campaign_id:
        _record_direct_sent_phone_for_campaign(campaign_id, clean_p, chat_title, state, message_preview=msg_text[:140])
    if is_group and campaign_id:
        open_bubbles = _list_chat_bubbles_with_direction(page)
        _record_sent_group_coverage_and_dedupe_queue(
            page,
            state,
            events,
            campaign_id=campaign_id,
            group_jid=str(matched_job.get("groupJid") or ""),
            group_name=chat_title or str(matched_job.get("name") or ""),
            queue=queue,
            bubbles=open_bubbles,
            message_preview=msg_text[:140],
        )
    _mark_campaign_completed_if_done(queue)

    ord_lbl = f"#{sent_ord} " if sent_ord else ""
    events = _append_event(
        events,
        "PUBLIC_BROADCAST",
        chat_title or clean_p,
        f"⚡ {ord_lbl}Inbound Priority -> {chat_title or clean_p}",
        msg_text,
        1.0,
        "INBOUND_PRIORITY_REPLY",
    )
    _save_bot_state(state)
    _write_qr_status(
        "connected",
        "Connected · Live Reply & Inbound-Priority Bulk Campaign Active",
        events=events,
        pending_human=state.get("pending_human"),
        account_owner_phone=owner_phone,
    )
    print(f"[INBOUND PRIORITY BROADCAST {ord_lbl}SENT] {chat_title or clean_p}", flush=True)
    return True


def _open_chat_by_phone_or_name(page: Any, target_chat: str, target_phone: str, is_group: bool = False) -> tuple[bool, str]:
    """Opens a WhatsApp group by name or personal chat via sidebar search / /send?phone=."""
    _dismiss_whatsapp_modals(page)
    if is_group:
        if target_chat and _open_chat_by_name(page, target_chat, expect_group=True):
            return True, "sidebar_group"
        return False, "not_found"
    if target_chat and not target_chat.isdigit() and _open_chat_by_name(page, target_chat, expect_group=False):
        return True, "sidebar_name"
    clean_digits = re.sub(r"\D", "", str(target_phone or ""))
    if clean_digits and len(clean_digits) < 10:
        return False, "invalid_phone"
    wa_digits = _normalize_wa_digits(clean_digits) if clean_digits else ""
    if clean_digits and len(clean_digits) >= 10:
        if _open_chat_by_name(page, clean_digits[-10:], expect_group=False):
            return True, "sidebar_phone"
        if wa_digits and _open_chat_by_name(page, f"+{wa_digits}", expect_group=False):
            return True, "sidebar_intl_phone"
        try:
            page.goto(f"https://web.whatsapp.com/send?phone={wa_digits}", wait_until="domcontentloaded")
            deadline = time.time() + 24.0
            while time.time() < deadline:
                if _locate_message_composer(page) is not None:
                    return True, "send_url"
                invalid_modal = page.locator(
                    'div[role="dialog"]:has-text("invalid"), '
                    'div[role="dialog"]:has-text("isn\'t on WhatsApp"), '
                    'div[role="dialog"]:has-text("isn\u2019t on WhatsApp"), '
                    'div[role="dialog"]:has-text("not on WhatsApp"), '
                    'div[data-animate-modal-body="true"]:has-text("invalid")'
                )
                if invalid_modal.count() > 0:
                    _dismiss_whatsapp_modals(page)
                    return False, "not_on_whatsapp"
                time.sleep(0.5)
            _dismiss_whatsapp_modals(page)
        except Exception:
            _dismiss_whatsapp_modals(page)
            return False, "send_url_failed"
    return False, "not_found"


def _build_group_intel_phone_index(owner_10: str = "") -> Dict[str, Set[str]]:
    """Builds a fast lookup map from group JID or normalized groupName -> set of non-owner 10-digit phones."""
    index: Dict[str, Set[str]] = {}
    own10 = re.sub(r"\D", "", str(owner_10 or ""))[-10:]
    if not os.path.exists(GROUP_INTEL_PATH):
        return index
    try:
        intel = json.load(open(GROUP_INTEL_PATH, "r", encoding="utf-8"))
        parts = intel.get("participants") or {}
        if isinstance(parts, dict):
            for p in parts.values():
                p10 = re.sub(r"\D", "", str(p.get("phone10") or ""))[-10:]
                if len(p10) != 10 or (own10 and p10 == own10):
                    continue
                for gj in (p.get("groupJids") or []):
                    jk = str(gj).strip().lower()
                    if jk:
                        index.setdefault(jk, set()).add(p10)
                for gn in (p.get("groupNames") or []):
                    nk = f"name:{re.sub(r'\\s+', ' ', str(gn).strip().lower())}"
                    if len(nk) > 5:
                        index.setdefault(nk, set()).add(p10)
    except Exception:
        pass
    return index


def _dynamic_setcover_sort_candidates(
    queue: List[Dict[str, Any]],
    candidate_indices: List[int],
    state: Dict[str, Any],
    owner_10: str = "",
) -> List[int]:
    """
    ML Set-Cover Priority Ranking at dispatch time:
    Re-scores all remaining queued Stage-1 Groups against live covered/sent phones so
    superset groups covering the most UNREACHED members (and unreached Stage-2 contacts)
    always dispatch before subset groups; subset groups with 0 remaining unreached members
    automatically evaluate and skip without redundant messages.
    """
    camp = _load_active_broadcast_campaign()
    active_cid = str((camp or {}).get("campaignId") or "")
    covered_phones = set(_get_campaign_covered_or_sent_phones(active_cid, state).keys()) if active_cid else set()
    grp_index = _build_group_intel_phone_index(owner_10)

    stage2_contacts: Set[str] = set()
    for jb in queue:
        if str(jb.get("kind") or "") == "PUBLIC_BROADCAST" and str(jb.get("targetType") or "") != "group" and not jb.get("isGroup"):
            p10 = re.sub(r"\D", "", str(jb.get("phone") or ""))[-10:]
            if len(p10) == 10:
                stage2_contacts.add(p10)

    def _sort_key(idx: int) -> Tuple[int, int, int, int, float]:
        jb = queue[idx]
        if str(jb.get("kind") or "") != "PUBLIC_BROADCAST":
            return (0, 0, 0, 0, float(jb.get("notBeforeTs", 0)))
        is_grp = str(jb.get("targetType") or "") == "group" or bool(jb.get("isGroup"))
        if not is_grp:
            return (2, max(2, int(jb.get("priorityTier") or 4)), 0, 0, float(jb.get("notBeforeTs", 0)))

        # Compute live unreached members for this group
        gj = str(jb.get("groupJid") or "").strip().lower()
        gn = re.sub(r"\s+", " ", str(jb.get("name") or jb.get("chatKey") or "").strip().lower())
        known_set: Set[str] = set()
        if gj and gj in grp_index:
            known_set.update(grp_index[gj])
        if gn and f"name:{gn}" in grp_index:
            known_set.update(grp_index[f"name:{gn}"])
        for raw_p in (jb.get("memberPhones10") or []):
            p10 = re.sub(r"\D", "", str(raw_p or ""))[-10:]
            if len(p10) == 10 and (not owner_10 or p10 != owner_10):
                known_set.add(p10)

        if not known_set:
            # Unknown roster -> rank after known high-gain supersets, never skip
            return (1, 1, 0, int(jb.get("coverRank") or 999999), float(jb.get("notBeforeTs", 0)))

        unreached = [p for p in known_set if p not in covered_phones]
        unreached_s2 = [p for p in unreached if p in stage2_contacts]
        if len(unreached) > 0:
            # Highest gain (most unreached members + most rescued Stage-2 contacts) runs FIRST!
            return (1, 0, -(len(unreached) * 100 + len(unreached_s2) * 25 + len(known_set)), int(jb.get("coverRank") or 999999), float(jb.get("notBeforeTs", 0)))
        # Known roster shows 0 unreached -> evaluate immediately to verify & retire as ALL MEMBERS COVERED
        return (1, 2, 0, int(jb.get("coverRank") or 999999), float(jb.get("notBeforeTs", 0)))

    return sorted(candidate_indices, key=_sort_key)


def _sync_campaign_resumed_state(state: Dict[str, Any]) -> None:
    """Reloads campaign handled/covered maps from disk whenever Resume Unreached updates resumedAt while the daemon is live."""
    camp = _load_active_broadcast_campaign()
    if not isinstance(camp, dict):
        return
    campaign_id = str(camp.get("campaignId") or "").strip()
    resumed_at = str(camp.get("resumedAt") or "").strip()
    if not campaign_id or not resumed_at:
        return
    synced_map = state.setdefault("campaign_resumed_sync", {})
    if str(synced_map.get(campaign_id) or "") == resumed_at:
        return
    disk_state: Dict[str, Any] = {}
    if os.path.exists(BOT_STATE_PATH):
        try:
            raw = json.load(open(BOT_STATE_PATH, "r", encoding="utf-8"))
            if isinstance(raw, dict):
                disk_state = raw
        except Exception:
            disk_state = {}
    disk_handled = (disk_state.get("broadcast_campaign_handled") or {}).get(campaign_id)
    state.setdefault("broadcast_campaign_handled", {})[campaign_id] = dict(disk_handled) if isinstance(disk_handled, dict) else {}
    disk_sent = (disk_state.get("broadcast_campaign_sent_phones") or {}).get(campaign_id)
    if isinstance(disk_sent, dict):
        state.setdefault("broadcast_campaign_sent_phones", {})[campaign_id] = dict(disk_sent)
    disk_cov = (disk_state.get("broadcast_group_covered_members") or {}).get(campaign_id)
    if isinstance(disk_cov, dict):
        state.setdefault("broadcast_group_covered_members", {})[campaign_id] = dict(disk_cov)
    try:
        disk_next_ts = float(disk_state.get("next_notif_allowed_ts", 0) or 0)
        if disk_next_ts > 0:
            state["next_notif_allowed_ts"] = min(float(state.get("next_notif_allowed_ts", disk_next_ts)), disk_next_ts)
    except Exception:
        pass
    synced_map[campaign_id] = resumed_at
    _save_bot_state(state)
    print(f"[CAMPAIGN RESUME SYNC] Reloaded clean handled state for {campaign_id} (resumedAt={resumed_at})", flush=True)


def _process_notification_queue(page: Any, state: Dict[str, Any], events: List[Dict[str, Any]]) -> None:
    """Drains 100%-Party-Matched Sales Notifications & Public 1-by-1 Broadcasts (Dynamic Set-Cover Groups First, then Non-Group Numbers) with variable human anti-ban delays."""
    if not os.path.exists(NOTIFICATION_QUEUE_PATH):
        return
    _sync_campaign_resumed_state(state)
    now = time.time()
    if now < float(state.get("next_notif_allowed_ts", 0)):
        return
    try:
        queue = json.load(open(NOTIFICATION_QUEUE_PATH, "r", encoding="utf-8"))
        if not isinstance(queue, list) or len(queue) == 0:
            _mark_campaign_completed_if_done([])
            return
    except Exception:
        return

    processed_idx = -1
    queue_mutated = False
    owner_phone = str(state.get("account_owner_phone") or "")
    owner_10 = re.sub(r"\D", "", owner_phone)[-10:]

    # Prioritize ready jobs: transactional first, then Broadcast Stage 1 (Dynamic Set-Cover Groups), Stage 2 (Chatted = 2, Saved = 3, DB/Other = 4)
    candidate_indices = [
        idx for idx, jb in enumerate(queue)
        if jb.get("partyVerified100Pct") and float(jb.get("notBeforeTs", 0)) <= now
    ]
    candidate_indices = _dynamic_setcover_sort_candidates(queue, candidate_indices, state, owner_10=owner_10)

    for i in candidate_indices:
        job = queue[i]
        job_kind = str(job.get("kind") or "PARTY_RATE_NOTIFIED")
        is_broadcast = job_kind == "PUBLIC_BROADCAST"
        if is_broadcast and not _can_send_broadcast_quota(state):
            continue
        if not is_broadcast and not _can_send_under_antiban_quota(state):
            continue

        campaign_id = str(job.get("campaignId") or "")
        target_chat = str(job.get("chatKey") or "").strip()
        target_phone = re.sub(r"\D", "", str(job.get("phone") or job.get("verifiedPhone") or ""))
        msg_text = str(job.get("messageText") or "").strip()
        job_source = str(job.get("source") or "SALES_HEAD_100PCT_PARTY_MATCH")
        is_group_broadcast = is_broadcast and (str(job.get("targetType") or "") == "group" or bool(job.get("isGroup")))

        # Skip owner's own connected phone, already-handled targets, & group-covered members
        if is_broadcast and not is_group_broadcast and owner_10 and target_phone[-10:] == owner_10:
            _upsert_broadcast_log(job, "not_sent", "Skipped (connected WhatsApp owner number)")
            processed_idx = i
            break
        if is_broadcast and campaign_id and _is_target_handled_in_campaign(campaign_id, target_chat, target_phone, is_group_broadcast, state, include_group_cov=False):
            _upsert_broadcast_log(job, "not_sent", "Skipped (duplicate target already processed)")
            processed_idx = i
            break
        if is_broadcast and is_group_broadcast and campaign_id:
            all_cov, m_cnt, _unres, src_sum = _check_group_all_members_covered(
                page,
                state,
                campaign_id=campaign_id,
                group_jid=str(job.get("groupJid") or ""),
                group_name=target_chat or str(job.get("name") or ""),
            )
            if all_cov:
                events = _record_skip_all_members_covered_group(
                    job,
                    state,
                    events,
                    campaign_id=campaign_id,
                    group_name=target_chat or str(job.get("name") or ""),
                    member_count=m_cnt,
                    src_summary=src_sum,
                )
                processed_idx = i
                _save_bot_state(state)
                break
        if is_broadcast and not is_group_broadcast and campaign_id and _should_skip_group_members_in_campaign():
            t_p10 = target_phone[-10:] if len(target_phone) >= 10 else ""
            cov_info = state.get("broadcast_group_covered_members", {}).get(campaign_id, {}).get(t_p10) if t_p10 else None
            if cov_info:
                cov_grp = str(cov_info.get("groupName") or "WhatsApp Group")
                _upsert_broadcast_log(
                    job,
                    "not_sent",
                    f"Covered in Group '{cov_grp}' — personal send skipped",
                    covered_by_group=cov_grp,
                    skip_category="covered_by_group",
                )
                _mark_target_handled_in_campaign(campaign_id, target_chat, target_phone, False, state)
                processed_idx = i
                break

        # STRICT POLICY: Non-broadcast transactional notifications (rates/bills) NEVER go to groups; contact broadcasts require 10+ digit personal phone
        if not is_group_broadcast:
            is_group_target = (
                len(target_phone) < 10
                or "@g.us" in target_chat.lower()
                or target_chat in state.get("known_group_chats", {})
                or target_chat.count("/") >= 2
                or bool(re.search(r"\b(group|team|dispatch|dispach|cargo\s+system)\b", target_chat, re.I))
            )
            if is_group_target:
                if is_broadcast:
                    _upsert_broadcast_log(job, "not_sent", "Skipped (missing 10-digit personal phone)")
                processed_idx = i
                break

        if not msg_text:
            if is_broadcast:
                _upsert_broadcast_log(job, "not_sent", "Skipped (empty message text)")
            processed_idx = i
            break

        chat_opened, open_reason = _open_chat_by_phone_or_name(page, target_chat, target_phone, is_group=is_group_broadcast)
        if not chat_opened and open_reason in ("invalid_phone", "not_on_whatsapp", "not_found"):
            if is_broadcast:
                _upsert_broadcast_log(job, "not_sent", f"Skipped ({open_reason})")
                # Only invalid_phone / not_on_whatsapp are permanent skips; allow not_found to retry on future Resume Unreached
                if campaign_id and open_reason in ("invalid_phone", "not_on_whatsapp"):
                    _mark_target_handled_in_campaign(campaign_id, target_chat, target_phone, is_group_broadcast, state)
            events = _append_event(
                events,
                "BROADCAST_SKIPPED",
                target_chat or target_phone or "Unknown",
                f"Skipped ({open_reason})",
                msg_text[:80],
                1.0,
                job_source,
            )
            processed_idx = i
            state["next_notif_allowed_ts"] = time.time() + random.uniform(1.5, 3.2)
            _save_bot_state(state)
            break

        sent_ok = False
        type_started = time.time()
        if chat_opened:
            pre_send_q_title = _extract_open_chat_title(page)
            opened_is_group = _is_open_chat_group(page, _list_chat_bubbles_with_direction(page), pre_send_q_title)
            if is_group_broadcast:
                if not opened_is_group:
                    _upsert_broadcast_log(job, "not_sent", f"Skipped (opened chat '{pre_send_q_title}' is not a group)")
                    if campaign_id:
                        _mark_target_handled_in_campaign(campaign_id, target_chat, target_phone, True, state)
                    processed_idx = i
                    state["next_notif_allowed_ts"] = time.time() + random.uniform(5.0, 10.0)
                    _save_bot_state(state)
                    break
                if _locate_message_composer(page) is None:
                    _upsert_broadcast_log(job, "not_sent", "Skipped (admin-only / read-only group)")
                    if campaign_id:
                        _mark_target_handled_in_campaign(campaign_id, target_chat, target_phone, True, state)
                    processed_idx = i
                    state["next_notif_allowed_ts"] = time.time() + random.uniform(4.0, 8.0)
                    _save_bot_state(state)
                    break
                if is_broadcast and campaign_id:
                    open_bubbles_pre = _list_chat_bubbles_with_direction(page)
                    rules_cfg_q = _load_developer_rules_config()
                    latest_grp_q_ts = _get_latest_bubble_epoch(open_bubbles_pre)
                    grp_q_cd = float(rules_cfg_q.get("cooldownGroupSec") or GROUP_CONVO_COOLDOWN_SEC)
                    if (
                        rules_cfg_q.get("waitWhenHumanConversing", True)
                        and latest_grp_q_ts is not None
                        and (time.time() - latest_grp_q_ts) < grp_q_cd
                    ):
                        job["notBeforeTs"] = latest_grp_q_ts + grp_q_cd
                        queue_mutated = True
                        state["next_notif_allowed_ts"] = time.time() + 1.5
                        _save_bot_state(state)
                        print(f"[GROUP QUEUE COOLDOWN] Deferring '{pre_send_q_title or target_chat}' — active group chat (<{int(grp_q_cd)}s idle).", flush=True)
                        break
                    all_cov, m_cnt, _unres, src_sum = _check_group_all_members_covered(
                        page,
                        state,
                        campaign_id=campaign_id,
                        group_jid=str(job.get("groupJid") or ""),
                        group_name=pre_send_q_title or target_chat or str(job.get("name") or ""),
                        bubbles=open_bubbles_pre,
                    )
                    if all_cov:
                        events = _record_skip_all_members_covered_group(
                            job,
                            state,
                            events,
                            campaign_id=campaign_id,
                            group_name=pre_send_q_title or target_chat or str(job.get("name") or ""),
                            member_count=m_cnt,
                            src_summary=src_sum,
                        )
                        processed_idx = i
                        _save_bot_state(state)
                        break
            elif opened_is_group:
                if pre_send_q_title:
                    state.setdefault("known_group_chats", {})[pre_send_q_title] = time.time()
                if is_broadcast:
                    _upsert_broadcast_log(job, "not_sent", "Blocked at pre-send check (group chat)")
                processed_idx = i
                _save_bot_state(state)
                print(f"[PRE-SEND QUEUE GROUP BLOCK] Aborted send to '{pre_send_q_title}'", flush=True)
                break

            if is_broadcast:
                msg_text = _personalize_broadcast_before_send(job, int(time.time()) + i, owner_phone=owner_phone)
                job["messageText"] = msg_text
                job["usesOwnerContactRef"] = True
            time.sleep(random.uniform(1.0, 2.2))
            sent_ok = _human_type_and_send(page, msg_text, slow_human_typing=is_broadcast)

        if chat_opened and sent_ok:
            typing_elapsed = max(0.0, time.time() - type_started)
            norm_sent_q = re.sub(r"\s+", " ", msg_text.strip().lower())[:72]
            hdr_q = target_chat or str(job.get("name") or "")
            if norm_sent_q and hdr_q:
                bmap_q = state.setdefault("bot_sent_out_sigs", {})
                bmap_q.setdefault(hdr_q, []).append(norm_sent_q)
                bmap_q[hdr_q] = bmap_q[hdr_q][-25:]
            sent_ord = None
            if is_broadcast:
                _record_broadcast_timestamp(state)
                sent_ord = _upsert_broadcast_log(
                    job,
                    "sent",
                    f"Sent via {open_reason} ({'Group' if is_group_broadcast else 'Number'} • typing {typing_elapsed:.1f}s)",
                )
                if campaign_id:
                    _mark_target_handled_in_campaign(campaign_id, target_chat, target_phone, is_group_broadcast, state)
                    if not is_group_broadcast:
                        _record_direct_sent_phone_for_campaign(campaign_id, target_phone, target_chat or str(job.get("name") or ""), state, message_preview=msg_text[:140])
            _record_sent_timestamp(state)
            state["next_notif_allowed_ts"] = time.time() + _next_human_variable_gap_sec()
            event_kind = (
                "PUBLIC_BROADCAST"
                if is_broadcast
                else f"ACCOUNTING_{job_kind}"
                if job_source == "ACCOUNTING_AUTOMATION"
                else "PARTY_RATE_NOTIFIED"
            )
            ord_lbl = f"#{sent_ord} " if sent_ord else ""
            event_label = (
                f"{ord_lbl}Bulk {'Group' if is_group_broadcast else 'Number'} -> {target_chat or target_phone}"
                if is_broadcast
                else f"Accounting ({job_kind}) -> {target_phone or target_chat}"
                if job_source == "ACCOUNTING_AUTOMATION"
                else f"Receipt #{job.get('receipt', '')} Rate Update"
            )
            events = _append_event(
                events,
                event_kind,
                target_chat or target_phone,
                event_label,
                msg_text,
                1.0,
                job_source,
            )
            processed_idx = i
            if is_broadcast and is_group_broadcast and campaign_id:
                queue.pop(processed_idx)
                processed_idx = -1
                open_bubbles = _list_chat_bubbles_with_direction(page)
                _record_sent_group_coverage_and_dedupe_queue(
                    page,
                    state,
                    events,
                    campaign_id=campaign_id,
                    group_jid=str(job.get("groupJid") or ""),
                    group_name=target_chat or str(job.get("name") or ""),
                    queue=queue,
                    bubbles=open_bubbles,
                    message_preview=msg_text[:140],
                )
                _write_json_atomic(NOTIFICATION_QUEUE_PATH, queue)
                _mark_campaign_completed_if_done(queue)
            _save_bot_state(state)
            _write_qr_status(
                "connected",
                "Connected · Live Reply & 1-by-1 Anti-Ban Broadcast Active",
                events=events,
                pending_human=state.get("pending_human"),
                account_owner_phone=owner_phone,
            )
            break
        else:
            retries = int(job.get("retries") or 0) + 1
            if retries >= 2:
                if is_broadcast:
                    _upsert_broadcast_log(job, "not_sent", f"Failed after {retries} attempts ({open_reason or 'send_failed'})")
                events = _append_event(
                    events,
                    "BROADCAST_SKIPPED",
                    target_chat or target_phone or "Unknown",
                    f"Failed ({open_reason or 'send_failed'})",
                    msg_text[:80],
                    1.0,
                    job_source,
                )
                processed_idx = i
                state["next_notif_allowed_ts"] = time.time() + random.uniform(8.0, 15.0)
                _save_bot_state(state)
                break
            job["retries"] = retries
            job["notBeforeTs"] = time.time() + 45.0
            queue_mutated = True
            state["next_notif_allowed_ts"] = time.time() + 12.0
            _save_bot_state(state)
            break

    if processed_idx >= 0:
        queue.pop(processed_idx)
        _write_json_atomic(NOTIFICATION_QUEUE_PATH, queue)
        _mark_campaign_completed_if_done(queue)
    elif queue_mutated:
        _write_json_atomic(NOTIFICATION_QUEUE_PATH, queue)


def run_whatsapp_qr_bot() -> None:
    _load_dotenv_if_present()
    if os.environ.get("VERCEL") == "1":
        print("[ABORT] WhatsApp bot is strictly forbidden on Vercel.", flush=True)
        return

    from playwright.sync_api import sync_playwright

    os.makedirs(SESSION_DIR, exist_ok=True)
    _ensure_sqlite_wa_table()
    state = _load_bot_state()
    events = _load_qr_status_events()
    last_passive_check_ts = 0.0
    last_top_row_sig = ""
    baseline_done = False
    connected_session_ts = 0.0

    with open(BOT_PID_PATH, "w", encoding="utf-8") as pid_fp:
        pid_fp.write(str(os.getpid()))

    def _cleanup(signum: Optional[int] = None, *_args: Any) -> None:
        _write_qr_status("stopped", "WhatsApp QR bot stopped.", events=events, pending_human=state.get("pending_human"))
        try:
            if os.path.exists(BOT_PID_PATH):
                os.remove(BOT_PID_PATH)
        except Exception:
            pass
        if signum is not None:
            raise SystemExit(0)

    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            signal.signal(sig, _cleanup)
        except Exception:
            pass

    _write_qr_status("loading", "Launching local Chromium browser for WhatsApp Web...", events=events, pending_human=state.get("pending_human"))
    print("[WHATSAPP-ML] Launching Chromium with persistent profile for QR Login...", flush=True)

    try:
        with sync_playwright() as p:
            headless_mode = os.environ.get("WHATSAPP_HEADLESS", "1") != "0"
            launch_args = ["--disable-blink-features=AutomationControlled", "--window-size=1280,860"]
            if os.name != "nt":
                launch_args.extend(["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"])
            if headless_mode:
                launch_args.append("--headless=new")
            else:
                launch_args.append("--start-maximized")
            context = p.chromium.launch_persistent_context(
                user_data_dir=SESSION_DIR,
                headless=headless_mode,
                accept_downloads=True,
                user_agent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36",
                args=launch_args,
                viewport={"width": 1280, "height": 860} if headless_mode else None,
            )
            context.add_init_script("Object.defineProperty(navigator, 'webdriver', {get: () => undefined});")
            page = context.pages[0] if context.pages else context.new_page()
            _write_qr_status("loading", "Loading https://web.whatsapp.com ...", events=events, pending_human=state.get("pending_human"))
            page.goto("https://web.whatsapp.com", wait_until="domcontentloaded", timeout=45000)
            print("[WHATSAPP-ML] WhatsApp Web opened. Waiting for QR scan or existing session...", flush=True)

            last_pairing_attempt_ts = 0.0
            active_pairing_code = ""
            last_sidebar_snapshot_ts = 0.0
            loading_since_ts = time.time()
            last_reload_ts = loading_since_ts

            while True:
                try:
                    cfg = _load_bot_config()
                    wa_status, qr_png, page_hint = _detect_wa_page_state_and_capture_qr(page)

                    if wa_status != "connected":
                        if cfg.get("loginMode") == "pairing" and cfg.get("pairingPhone") and wa_status in ("qr_ready", "loading"):
                            if (not active_pairing_code) or (time.time() - last_pairing_attempt_ts >= 90):
                                ok_pair, pair_res = _try_pair_with_phone_number(page, cfg["pairingPhone"])
                                last_pairing_attempt_ts = time.time()
                                if ok_pair:
                                    active_pairing_code = pair_res
                                    _write_qr_status(
                                        "pairing_ready",
                                        f"Enter pairing code {active_pairing_code} in WhatsApp > Linked Devices > Link with phone number",
                                        events=events,
                                        pending_human=state.get("pending_human"),
                                        pairing_code=active_pairing_code,
                                        login_mode="pairing",
                                        data_sync_mode=cfg.get("dataSyncMode", "sync_all"),
                                    )
                                    time.sleep(2.5)
                                    continue
                                else:
                                    active_pairing_code = ""
                                    _write_qr_status(
                                        "qr_ready" if qr_png else "loading",
                                        f"{pair_res} (QR fallback active)",
                                        qr_png_bytes=qr_png,
                                        events=events,
                                        pending_human=state.get("pending_human"),
                                        login_mode="pairing",
                                        data_sync_mode=cfg.get("dataSyncMode", "sync_all"),
                                        page_hint=page_hint,
                                    )
                                    time.sleep(3.0)
                                    continue
                            elif active_pairing_code:
                                _write_qr_status(
                                    "pairing_ready",
                                    f"Enter pairing code {active_pairing_code} in WhatsApp > Linked Devices > Link with phone number",
                                    events=events,
                                    pending_human=state.get("pending_human"),
                                    pairing_code=active_pairing_code,
                                    login_mode="pairing",
                                    data_sync_mode=cfg.get("dataSyncMode", "sync_all"),
                                )
                                time.sleep(2.5)
                                continue

                        active_pairing_code = ""
                        sync_owner_phone, sync_owner_name = ("", "")
                        if wa_status == "syncing":
                            sync_owner_phone, sync_owner_name = _extract_logged_in_owner_info(page, state)
                        if wa_status == "loading" and (time.time() - loading_since_ts >= 40) and (time.time() - last_reload_ts >= 40):
                            print(f"[WHATSAPP-ML] WhatsApp Web still loading after 40s (hint={page_hint[:80]}). Reloading...", flush=True)
                            try:
                                page.reload(wait_until="domcontentloaded", timeout=35000)
                            except Exception:
                                pass
                            last_reload_ts = time.time()

                        if wa_status == "qr_ready":
                            loading_since_ts = time.time()
                            detail = "Scan this WhatsApp QR from Linked Devices on your phone."
                        elif wa_status == "syncing":
                            detail = f"Login Verified{f' (+{sync_owner_phone})' if sync_owner_phone else ''} — WhatsApp Web is downloading chats & syncing..."
                        else:
                            detail = f"Waiting for WhatsApp Web QR or active session{f' ({page_hint[:90]})' if page_hint else '...'}"

                        _write_qr_status(
                            wa_status,
                            detail,
                            qr_png_bytes=qr_png,
                            events=events,
                            pending_human=state.get("pending_human"),
                            login_mode=cfg.get("loginMode", "qr"),
                            data_sync_mode=cfg.get("dataSyncMode", "sync_all"),
                            account_owner_phone=sync_owner_phone,
                            account_owner_name=sync_owner_name,
                            page_hint=page_hint,
                        )
                        time.sleep(2.2)
                        continue

                    active_pairing_code = ""
                    owner_phone, owner_name = _extract_logged_in_owner_info(page, state)
                    connected_at = state.setdefault("connected_at", datetime.now(timezone.utc).isoformat())
                    if owner_phone and state.get("account_owner_phone") != owner_phone:
                        state["account_owner_phone"] = owner_phone
                        if owner_name:
                            state["account_owner_name"] = owner_name
                        _save_bot_state(state)
                    is_sync_all = cfg.get("dataSyncMode") != "no_copy"
                    if is_sync_all and (time.time() - last_sidebar_snapshot_ts >= 60):
                        _snapshot_known_chats_from_sidebar(page, owner_phone=owner_phone, sync_to_db=True, state=state)
                        last_group_intel_ts = float(state.get("last_group_intel_sync_ts") or 0)
                        if time.time() - last_group_intel_ts >= 180:
                            _sync_indexeddb_group_intelligence(page, owner_phone=owner_phone)
                            state["last_group_intel_sync_ts"] = time.time()
                            _save_bot_state(state)
                        last_sidebar_snapshot_ts = time.time()

                    sync_cur = int(state.get("sync_cursor", 0))
                    sync_tot = int(state.get("sync_total_scan", 0))
                    sync_prog = (
                        "All chats & contacts synced"
                        if state.get("initial_history_synced")
                        else (f"Downloading chats ({sync_cur}/{sync_tot})" if sync_tot > 0 else "Downloading contacts & chats...")
                    )
                    if is_sync_all:
                        sync_label = f"Connected{f' (+{owner_phone})' if owner_phone else ''} · {sync_prog}"
                    else:
                        sync_label = f"Connected{f' (+{owner_phone})' if owner_phone else ''} · Privacy No-Copy Testing Mode (Zero DB Save)"
                    _write_qr_status(
                        "connected",
                        sync_label if cfg["mlModeEnabled"] else "Connected · Manual Monitoring Mode (ML Auto-Reply OFF)",
                        events=events,
                        pending_human=state.get("pending_human"),
                        login_mode=cfg.get("loginMode", "qr"),
                        data_sync_mode=cfg.get("dataSyncMode", "sync_all"),
                        account_owner_phone=owner_phone,
                        account_owner_name=owner_name,
                        connected_at=connected_at,
                        sync_progress=sync_prog,
                    )

                    _dismiss_whatsapp_modals(page)

                    if not baseline_done:
                        connected_session_ts = time.time()
                        try:
                            fr0 = page.locator('#pane-side div[role="listitem"], #pane-side div[role="row"]').first
                            if fr0.count() > 0:
                                last_top_row_sig = re.sub(r"\s+", " ", (fr0.inner_text() or "").strip())[:100]
                        except Exception:
                            pass
                        _handle_open_chat_if_needed(page, state, events, cfg, baseline_only=True, connected_ts=connected_session_ts)
                        baseline_done = True

                    # One-time retroactive sweep: mark any previously-read "coordinator will reply" chats back as Unread
                    if not state.get("retro_coord_unread_done_v1"):
                        _mark_existing_coordinator_ack_chats_unread(page, state, events)

                    # 0. STRICT SEQUENTIAL RULE: First finish answering any NEW incoming bubble in open #main chat before opening a new chat!
                    did_handle_open = _handle_open_chat_if_needed(page, state, events, cfg, baseline_only=False, connected_ts=connected_session_ts)
                    handled_unread_this_tick = did_handle_open

                    # Only open the next unread/updated chat from #pane-side if ML mode + quota allow AND current chat has no pending reply!
                    unread_badges = page.locator(
                        '#pane-side span[aria-label*="unread" i], '
                        '#pane-side span[aria-label*="अपठित"], '
                        '#pane-side span[data-icon="unread-count"], '
                        '#pane-side [data-testid="icon-unread-count"]'
                    )
                    active_camp_now = _load_active_broadcast_campaign()
                    if not did_handle_open and (cfg["mlModeEnabled"] or active_camp_now is not None) and _can_send_under_antiban_quota(state):
                        vip_phones_10 = _load_vip_full_access_phones_10()

                        def _is_vip_preview_row(row_txt: str) -> bool:
                            if not row_txt:
                                return False
                            for m in re.finditer(r"\d[\d\s\-]{8,14}\d", row_txt):
                                d = re.sub(r"\D", "", m.group(0))
                                if len(d) >= 10 and d[-10:] in vip_phones_10:
                                    return True
                            low_row = row_txt.lower()
                            for c_name, c_phone in state.get("resolved_chat_phones", {}).items():
                                if c_phone in vip_phones_10 and c_name and low_row.startswith(c_name.strip().lower()):
                                    return True
                            return False

                        # Always allow VIP rows + non-blocked previews (non-VIP firewall still protects DB inside analyzer)
                        def _preview_safe_to_open(row_txt: str) -> bool:
                            if _is_vip_preview_row(row_txt):
                                return True
                            low_p = (row_txt or "").lower()
                            if not low_p:
                                return True
                            has_blocked_p = bool(re.search(r"\b(?:khatuwas|nhava\s*sheva|mundra|tkd|jnpt|dadri|pipavav|garhi|b/l|bill\s+of\s+lading|buying\s+cost|margin)\b", low_p))
                            has_safe_p = bool(re.search(r"\b(?:ussi|usi|rate|price|shoe|led|bag|toy|eta|delivery|receipt|rs-|as-|yw-)\b", low_p))
                            return not (has_blocked_p and not has_safe_p)

                        skipped_unread_map = state.setdefault("skipped_unread_until", {})
                        now_unread_ts = time.time()
                        u_cnt = min(6, unread_badges.count())
                        opened_badge = False
                        for b_idx in range(u_cnt):
                            badge = unread_badges.nth(b_idx)
                            try:
                                row_el = badge.locator("xpath=ancestor::div[@role='listitem' or @role='row'][1]")
                                row_preview_txt = re.sub(r"\s+", " ", (row_el.inner_text() or "").strip()) if row_el.count() > 0 else ""
                            except Exception:
                                row_el = None
                                row_preview_txt = ""
                            if _is_row_locked_for_coordinator(row_preview_txt, state, now_unread_ts):
                                continue
                            row_sig_k = hashlib.sha256((row_preview_txt[:80] or f"badge_{b_idx}").encode("utf-8")).hexdigest()[:16]
                            if float(skipped_unread_map.get(row_sig_k, 0)) > now_unread_ts:
                                continue

                            # ZERO-OPEN PRE-CHECK: For single plain-text unread chats (non-VIP, non-media, non-truncated),
                            # test the sidebar preview BEFORE clicking so unanswerable chats NEVER get marked Read!
                            try:
                                raw_row_multiline = (row_el.inner_text() or "") if (row_el is not None and row_el.count() > 0) else ""
                                row_title_pre, preview_msg_pre, has_media_pre = _extract_sidebar_row_parts(row_el, raw_row_multiline)
                                has_group_icon = bool(
                                    row_el is not None
                                    and row_el.count() > 0
                                    and row_el.locator('[data-icon="default-group"], [data-icon="group"], [data-icon="community"]').count() > 0
                                )
                                has_sidebar_sender_prefix = bool(
                                    row_el is not None
                                    and row_el.count() > 0
                                    and row_el.evaluate(
                                        """(r) => {
                                            const spans = Array.from(r.querySelectorAll('span[dir="auto"]'));
                                            return spans.some(s => /^~\\s*\\S+/.test((s.innerText || '').trim()));
                                        }"""
                                    )
                                )
                                is_group_pre = bool(
                                    has_group_icon
                                    or has_sidebar_sender_prefix
                                    or (row_title_pre and row_title_pre in state.get("known_group_chats", {}))
                                    or (row_title_pre and re.search(r"\b(group|team|dispatch|dispach|cargo\s+system)\b", row_title_pre, re.I))
                                )
                                badge_txt = re.sub(r"\D", "", (badge.inner_text() or "").strip())
                                unread_num = int(badge_txt) if badge_txt.isdigit() else 1
                                pre_phone = ""
                                m_p = re.search(r"\d[\d\s\-]{8,14}\d", row_title_pre)
                                if m_p:
                                    d_p = re.sub(r"\D", "", m_p.group(0))
                                    if len(d_p) >= 10:
                                        pre_phone = d_p[-10:]
                                if not pre_phone:
                                    pre_phone = str(state.get("resolved_chat_phones", {}).get(row_title_pre) or "")

                                needs_inbound_bc = _unread_row_needs_inbound_broadcast(row_title_pre, pre_phone, is_group_pre, state)
                                if is_group_pre:
                                    if row_title_pre:
                                        state.setdefault("known_group_chats", {})[row_title_pre] = now_unread_ts
                                    if not needs_inbound_bc:
                                        skipped_unread_map[row_sig_k] = now_unread_ts + 300.0
                                        continue
                                elif not _preview_safe_to_open(row_preview_txt) and not needs_inbound_bc:
                                    skipped_unread_map[row_sig_k] = now_unread_ts + 90.0
                                    continue

                                # Only pre-skip without opening when phone is KNOWN & non-VIP AND no active inbound broadcast is owed
                                if (
                                    not is_group_pre
                                    and not needs_inbound_bc
                                    and row_title_pre
                                    and preview_msg_pre
                                    and len(preview_msg_pre) >= 16
                                    and unread_num <= 1
                                    and not has_media_pre
                                    and pre_phone
                                    and pre_phone not in vip_phones_10
                                    and not _is_vip_preview_row(row_preview_txt)
                                ):
                                    pre_reach_note = _get_member_broadcast_reach_note(pre_phone, state=state)
                                    pre_res = _call_local_whatsapp_ml({
                                        "action": "query",
                                        "chatKey": row_title_pre,
                                        "accountOwnerPhone": owner_phone,
                                        "senderName": row_title_pre,
                                        "senderPhone": pre_phone,
                                        "messageText": preview_msg_pre,
                                        "recentChatContext": f"[System Broadcast Provenance: {pre_reach_note}]" if pre_reach_note else "",
                                        "chatWasOpenedOnWhatsapp": False,
                                        "dryRun": True,
                                        "noCopy": True,
                                    })
                                    pre_conf = float(pre_res.get("confidenceScore", 0))
                                    pre_min = float(cfg.get("confidenceThreshold", 0.50))
                                    can_answer_pre = bool(pre_res.get("shouldReply") and str(pre_res.get("replyText") or "").strip() and pre_conf >= pre_min)
                                    if not can_answer_pre:
                                        pre_emp_ctx = str(pre_res.get("employeeInternalContext") or "").strip()
                                        if pre_reach_note:
                                            pre_emp_ctx = f"{pre_emp_ctx}\n[Broadcast Provenance: {pre_reach_note}]".strip()
                                        state.setdefault("coordinator_unread_locks", {})[row_title_pre] = {
                                            "ts": now_unread_ts,
                                            "row_norm": _normalize_sidebar_row_preview(row_preview_txt),
                                            "msg_sig": row_sig_k,
                                            "preview": preview_msg_pre[:80],
                                        }
                                        state.setdefault("pending_human", {})[row_title_pre] = {
                                            "question": preview_msg_pre,
                                            "imageSummary": "",
                                            "last_seen_out": "",
                                            "confidence": pre_conf,
                                            "broadcastReachNote": pre_reach_note,
                                            "employeeInternalContext": pre_emp_ctx,
                                            "employeeSuggestedDraft": pre_res.get("employeeSuggestedDraft", ""),
                                            "ts": now_unread_ts,
                                        }
                                        events = _append_event(
                                            events,
                                            "KEPT_UNREAD_NO_OPEN",
                                            row_title_pre,
                                            preview_msg_pre[:80],
                                            "Left Unread (never opened) — waiting for coordinator",
                                            pre_conf,
                                            "ZERO_BLUE_TICK",
                                        )
                                        _save_bot_state(state)
                                        print(f"[KEPT UNREAD / NOT OPENED] {row_title_pre}: {preview_msg_pre[:60]}", flush=True)
                                        continue
                            except Exception:
                                pass

                            click_target = row_el.first if (row_el is not None and row_el.count() > 0) else badge
                            click_target.click()
                            time.sleep(random.uniform(1.0, 1.6))
                            _handle_open_chat_if_needed(page, state, events, cfg, baseline_only=False, connected_ts=connected_session_ts, from_unread=True)
                            opened_badge = True
                            handled_unread_this_tick = True
                            break

                        if not opened_badge and u_cnt == 0:
                            # 0b. Switch ONLY when top sidebar preview updates with a new incoming message after baseline!
                            first_row = page.locator('#pane-side div[role="listitem"], #pane-side div[role="row"]').first
                            row_sig = ""
                            has_out_icon = False
                            top_title_pre = ""
                            top_is_grp = False
                            top_phone_pre = ""
                            if first_row.count() > 0:
                                try:
                                    row_sig = re.sub(r"\s+", " ", (first_row.inner_text() or "").strip())[:100]
                                    has_out_icon = first_row.locator('[data-icon*="check"]').count() > 0
                                    top_title_pre, _, _ = _extract_sidebar_row_parts(first_row, first_row.inner_text() or "")
                                    top_is_grp = bool(
                                        first_row.locator('[data-icon="default-group"], [data-icon="group"], [data-icon="community"]').count() > 0
                                        or any(g.lower() in row_sig.lower() for g in state.get("known_group_chats", {}).keys() if g)
                                    )
                                    top_phone_pre = str(state.get("resolved_chat_phones", {}).get(top_title_pre) or "")
                                except Exception:
                                    row_sig = ""
                            top_needs_bc = bool(top_title_pre) and _unread_row_needs_inbound_broadcast(top_title_pre, top_phone_pre, top_is_grp, state)
                            if (
                                row_sig
                                and row_sig != last_top_row_sig
                                and not has_out_icon
                                and first_row.count() > 0
                                and (not top_is_grp or top_needs_bc)
                                and not _is_row_locked_for_coordinator(row_sig, state, now_unread_ts)
                                and (_preview_safe_to_open(row_sig) or top_needs_bc)
                            ):
                                first_row.click()
                                last_top_row_sig = row_sig
                                time.sleep(1.2)
                                _handle_open_chat_if_needed(page, state, events, cfg, baseline_only=False, connected_ts=connected_session_ts, from_unread=True)
                                handled_unread_this_tick = True
                            elif row_sig:
                                last_top_row_sig = row_sig

                    # 1. Process manual employee outbox & drain broadcast/notification queue whenever no live unread chat was handled this tick
                    _process_manual_outbox(page, state, events)
                    if not handled_unread_this_tick:
                        _process_notification_queue(page, state, events)
                        _dismiss_whatsapp_modals(page)

                    # 1b. Re-evaluate any 1-on-1 chats deferred by the 3-minute human conversation cooldown
                    watch_map = state.get("human_cooldown_watch", {})
                    if not handled_unread_this_tick and isinstance(watch_map, dict) and watch_map:
                        now_cd = time.time()
                        for w_title, w_info in list(watch_map.items())[:8]:
                            try:
                                last_act = float(w_info.get("lastActivityTs") or 0)
                                cd_s = float(w_info.get("cooldownSec") or HUMAN_CONVO_COOLDOWN_1ON1_SEC)
                                if now_cd - float(w_info.get("queuedAt") or last_act) > 3600.0:
                                    watch_map.pop(w_title, None)
                                    _save_bot_state(state)
                                    continue
                                if now_cd - last_act < cd_s:
                                    continue
                                w_phone = str(w_info.get("phone") or "")
                                opened_w = (
                                    bool(w_phone and _open_chat_by_phone_or_name(page, w_title, w_phone, is_group=False)[0])
                                    or _open_chat_by_name(page, w_title, expect_group=False)
                                )
                                if not opened_w:
                                    continue
                                time.sleep(0.9)
                                w_bubbles = _list_chat_bubbles_with_direction(page)
                                w_live_ts = _get_latest_bubble_epoch(w_bubbles)
                                if w_live_ts is not None and (time.time() - w_live_ts) < cd_s:
                                    w_info["lastActivityTs"] = w_live_ts
                                    _save_bot_state(state)
                                    continue
                                watch_map.pop(w_title, None)
                                _save_bot_state(state)
                                _handle_open_chat_if_needed(
                                    page,
                                    state,
                                    events,
                                    cfg,
                                    baseline_only=False,
                                    connected_ts=connected_session_ts,
                                    from_unread=True,
                                    ignore_human_cooldown=True,
                                )
                                break
                            except Exception:
                                continue

                    # 1c. Incremental chat-history sync ONLY when Production Sync Mode (`sync_all`) is enabled!
                    if is_sync_all:
                        _sync_next_chat_batch_concurrently(page, state, events, cfg, batch_size=2)

                    # 2. Passive Human Learner every 45s ONLY in Full Sync Mode (skipped in No-Copy Testing Mode!)
                    if is_sync_all and cfg["passiveLearnEnabled"] and state.get("pending_human") and (time.time() - last_passive_check_ts >= 45):
                        last_passive_check_ts = time.time()
                        for p_chat, p_info in list(state.get("pending_human", {}).items()):
                            if time.time() - p_info.get("ts", 0) > 86400:
                                state["pending_human"].pop(p_chat, None)
                                continue
                            try:
                                if _open_chat_by_name(page, p_chat):
                                    p_bubbles = _list_chat_bubbles_with_direction(page)
                                    p_is_group = _is_open_chat_group(page, p_bubbles, p_chat)
                                    p_phone = "" if p_is_group else str(state.get("resolved_chat_phones", {}).get(p_chat) or _extract_open_chat_phone(page, p_bubbles, p_chat, state) or "")
                                    out_texts = [str(b.get("text") or "").strip() for b in p_bubbles if b.get("dir") == "out" and b.get("text")]
                                    if out_texts:
                                        last_human = out_texts[-1]
                                        if last_human and last_human != p_info.get("last_seen_out", ""):
                                            _call_local_whatsapp_ml({
                                                "action": "learn_human_reply",
                                                "chatKey": p_chat,
                                                "senderName": p_chat,
                                                "senderPhone": p_phone,
                                                "isGroupChat": p_is_group,
                                                "questionText": p_info.get("question", ""),
                                                "humanReplyText": last_human,
                                                "imageSummary": p_info.get("imageSummary", ""),
                                            })
                                            _save_local_qa_log(p_chat, p_chat, p_info.get("question", ""), last_human, "HUMAN_OPERATOR", 0.95, True)
                                            events = _append_event(events, "LEARNED_HUMAN", p_chat, p_info.get("question", ""), last_human, 0.95, "HUMAN_OPERATOR")
                                            print(f"[LEARNED FROM HUMAN] {p_chat}: Q='{p_info.get('question','')[:40]}' -> A='{last_human[:40]}'", flush=True)
                                            state["pending_human"].pop(p_chat, None)
                                            _save_bot_state(state)
                            except Exception:
                                pass

                    time.sleep(random.uniform(3.0, 5.0))
                except Exception as loop_err:
                    print(f"[WHATSAPP-ML Loop Note]: {loop_err}", flush=True)
                    _write_qr_status("loading", f"Reconnecting WhatsApp session ({str(loop_err)[:80]})", events=events, pending_human=state.get("pending_human"))
                    time.sleep(5)
    except Exception as fatal_err:
        _write_qr_status("error", str(fatal_err), events=events, pending_human=state.get("pending_human"))
        print(f"[WHATSAPP-ML ERROR]: {fatal_err}", flush=True)
    finally:
        _cleanup()


if __name__ == "__main__":
    run_whatsapp_qr_bot()
