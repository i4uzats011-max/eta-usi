"""
End-to-End Application-Layer Encryption Engine for Python ML & DB Pipelines.

100% wire-compatible with Node.js `lib/cryptoEngine.ts`:
  Strings:  enc:v1:s:<base64_iv_12b>:<base64_tag_16b>:<base64_ciphertext>
  JSON/Obj: enc:v1:j:<base64_iv_12b>:<base64_tag_16b>:<base64_ciphertext>

Reads `DATA_ENCRYPTION_KEY` and `BLIND_INDEX_KEY` from environment or `.env`.
Zero-downtime safe: plaintext legacy values pass through untouched on decrypt.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import os
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, Iterable, Optional, Set

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

logger = logging.getLogger(__name__)

ENC_PREFIX = "enc:v1:"
STRING_PREFIX = "enc:v1:s:"
JSON_PREFIX = "enc:v1:j:"
IV_LENGTH = 12
TAG_LENGTH = 16

_CACHED_DATA_KEY: Optional[bytes] = None
_CACHED_BLIND_KEY: Optional[bytes] = None
_ENV_LOADED = False


def _ensure_env_loaded() -> None:
    global _ENV_LOADED
    if _ENV_LOADED:
        return
    _ENV_LOADED = True
    root_dir = Path(__file__).resolve().parent.parent
    for fn in (".env", ".env.local"):
        fp = root_dir / fn
        if fp.exists():
            try:
                for line in fp.read_text(encoding="utf-8", errors="ignore").splitlines():
                    s = line.strip()
                    if not s or s.startswith("#") or "=" not in s:
                        continue
                    k, v = s.split("=", 1)
                    k = k.strip()
                    v = v.strip().strip('"').strip("'")
                    if k and k not in os.environ:
                        os.environ[k] = v
            except OSError:
                pass


def _decode_key_material(raw: str) -> bytes:
    trimmed = raw.strip()
    if len(trimmed) == 64:
        try:
            return bytes.fromhex(trimmed)
        except ValueError:
            pass
    try:
        b64 = base64.b64decode(trimmed, validate=True)
        if len(b64) == 32:
            return b64
    except Exception:
        pass
    return hashlib.sha256(trimmed.encode("utf-8")).digest()


def _load_keys_from_file() -> Dict[str, str]:
    root_dir = Path(__file__).resolve().parent.parent
    candidates = []
    if os.getenv("ENCRYPTION_KEY_FILE"):
        candidates.append(Path(os.getenv("ENCRYPTION_KEY_FILE", "")))
    candidates.append(root_dir / "PRIVATE_MASTER_KEY_KEEP_SAFE.key.json")
    for fp in candidates:
        try:
            if fp.exists():
                data = json.loads(fp.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    return {
                        "DATA_ENCRYPTION_KEY": str(
                            data.get("DATA_ENCRYPTION_KEY") or data.get("dataEncryptionKey") or ""
                        ).strip(),
                        "BLIND_INDEX_KEY": str(
                            data.get("BLIND_INDEX_KEY") or data.get("blindIndexKey") or ""
                        ).strip(),
                    }
        except Exception:
            pass
    return {}


def get_data_encryption_key() -> Optional[bytes]:
    global _CACHED_DATA_KEY
    if _CACHED_DATA_KEY is not None:
        return _CACHED_DATA_KEY
    _ensure_env_loaded()
    if os.getenv("DISABLE_DB_ENCRYPTION", "").lower() == "true":
        return None
    raw = os.getenv("DATA_ENCRYPTION_KEY", "").strip() or _load_keys_from_file().get("DATA_ENCRYPTION_KEY", "")
    if not raw:
        return None
    _CACHED_DATA_KEY = _decode_key_material(raw)
    return _CACHED_DATA_KEY


def get_blind_index_key() -> Optional[bytes]:
    global _CACHED_BLIND_KEY
    if _CACHED_BLIND_KEY is not None:
        return _CACHED_BLIND_KEY
    _ensure_env_loaded()
    raw = os.getenv("BLIND_INDEX_KEY", "").strip() or _load_keys_from_file().get("BLIND_INDEX_KEY", "")
    if raw:
        _CACHED_BLIND_KEY = _decode_key_material(raw)
        return _CACHED_BLIND_KEY
    data_key = get_data_encryption_key()
    if not data_key:
        return None
    _CACHED_BLIND_KEY = hashlib.sha256(b"blind-index-v1:" + data_key).digest()
    return _CACHED_BLIND_KEY


def is_encrypted_value(value: Any) -> bool:
    return isinstance(value, str) and (
        value.startswith(STRING_PREFIX) or value.startswith(JSON_PREFIX)
    )


def encrypt_string(plaintext: str) -> str:
    if not isinstance(plaintext, str) or len(plaintext) == 0:
        return plaintext
    if is_encrypted_value(plaintext):
        return plaintext
    key = get_data_encryption_key()
    if key is None:
        return plaintext

    iv = os.urandom(IV_LENGTH)
    aesgcm = AESGCM(key)
    ct_and_tag = aesgcm.encrypt(iv, plaintext.encode("utf-8"), None)
    ct = ct_and_tag[:-TAG_LENGTH]
    tag = ct_and_tag[-TAG_LENGTH:]

    return (
        f"{STRING_PREFIX}"
        f"{base64.b64encode(iv).decode('ascii')}:"
        f"{base64.b64encode(tag).decode('ascii')}:"
        f"{base64.b64encode(ct).decode('ascii')}"
    )


def decrypt_string(ciphertext: str) -> str:
    if not isinstance(ciphertext, str) or not is_encrypted_value(ciphertext):
        return ciphertext
    key = get_data_encryption_key()
    if key is None:
        return ciphertext

    try:
        is_json = ciphertext.startswith(JSON_PREFIX)
        body = ciphertext[len(JSON_PREFIX if is_json else STRING_PREFIX):]
        parts = body.split(":")
        if len(parts) != 3:
            return ciphertext
        iv = base64.b64decode(parts[0])
        tag = base64.b64decode(parts[1])
        ct = base64.b64decode(parts[2])
        aesgcm = AESGCM(key)
        plain = aesgcm.decrypt(iv, ct + tag, None)
        return plain.decode("utf-8")
    except Exception as exc:
        logger.warning("[E2EE] Failed to decrypt string: %s", exc)
        return ciphertext


def encrypt_json(value: Any) -> Any:
    if value is None:
        return None
    if isinstance(value, str):
        return value if is_encrypted_value(value) else encrypt_string(value)
    key = get_data_encryption_key()
    if key is None:
        return value

    serialized = json.dumps(value, ensure_ascii=False, separators=(",", ":"), default=str)
    iv = os.urandom(IV_LENGTH)
    aesgcm = AESGCM(key)
    ct_and_tag = aesgcm.encrypt(iv, serialized.encode("utf-8"), None)
    ct = ct_and_tag[:-TAG_LENGTH]
    tag = ct_and_tag[-TAG_LENGTH:]

    return (
        f"{JSON_PREFIX}"
        f"{base64.b64encode(iv).decode('ascii')}:"
        f"{base64.b64encode(tag).decode('ascii')}:"
        f"{base64.b64encode(ct).decode('ascii')}"
    )


def decrypt_value(value: Any) -> Any:
    if not isinstance(value, str) or not is_encrypted_value(value):
        return value
    if value.startswith(STRING_PREFIX):
        return decrypt_string(value)
    raw_json = decrypt_string(value)
    if raw_json == value:
        return value
    try:
        return json.loads(raw_json)
    except Exception:
        return raw_json


def compute_blind_index(value: Any) -> str:
    if value is None:
        return ""
    normalized = str(value).strip().lower()
    if not normalized:
        return ""
    key = get_blind_index_key()
    if key is None:
        return normalized
    return hmac.new(key, normalized.encode("utf-8"), hashlib.sha256).hexdigest()


DEFAULT_SKIP_KEYS: Set[str] = {
    "_id",
    "__v",
    "createdAt",
    "updatedAt",
    "syncedAt",
    "processed_at",
    "content_hash",
    "vectorDim",
    "shipment_id",
    "key",
    "source",
    "sno",
    "docType",
}


def encrypt_doc_fields(
    doc: Dict[str, Any],
    fields: Optional[Iterable[str]] = None,
    skip_keys: Set[str] = DEFAULT_SKIP_KEYS,
) -> Dict[str, Any]:
    """Encrypt specified fields (or all non-skipped string/nested fields) in a dict."""
    if not isinstance(doc, dict) or get_data_encryption_key() is None:
        return doc
    out = dict(doc)
    target_keys = list(fields) if fields is not None else list(out.keys())
    for k in target_keys:
        if k not in out or k in skip_keys or k.endswith("_bidx"):
            continue
        v = out[k]
        if v is None or isinstance(v, (bool, int, float, datetime)):
            continue
        if isinstance(v, str):
            out[k] = encrypt_string(v)
        elif isinstance(v, (dict, list)):
            out[k] = encrypt_json(v)
    return out


def decrypt_deep(obj: Any) -> Any:
    """Recursively decrypt any `enc:v1:...` values anywhere inside a dict/list."""
    if obj is None:
        return None
    if isinstance(obj, str):
        return decrypt_value(obj) if is_encrypted_value(obj) else obj
    if isinstance(obj, list):
        return [decrypt_deep(item) for item in obj]
    if isinstance(obj, dict):
        return {k: decrypt_deep(v) for k, v in obj.items()}
    return obj
