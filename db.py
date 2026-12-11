"""MongoDB persistence layer (`pymongo`) with duplicate file+sheet content-hash checks.

Stores clean Pydantic records alongside raw audit snapshots:
- `source_file`: original filename
- `sheet_name`: worksheet name
- `content_hash`: SHA-256(source_file + sheet_name + raw_markdown_snapshot)
- `processed_at`: UTC timestamp
- `extracted_data`: validated `SheetExtraction.model_dump()`
- `raw_markdown_snapshot`: full unmerged Markdown + OCR snapshot of the sheet
- `image_paths`: local file paths inside `./uploads/images/` (NEVER raw image binaries)
"""
from __future__ import annotations

import hashlib
import logging
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Optional

from pymongo import ASCENDING, MongoClient

from schemas import SheetExtraction
try:
    from ml_customs.crypto_utils import encrypt_string, encrypt_json
except Exception:
    encrypt_string = lambda x: x  # type: ignore
    encrypt_json = lambda x: x  # type: ignore

logger = logging.getLogger(__name__)

DEFAULT_MONGO_DB = "cargo_tracker_v2"
DEFAULT_COLLECTION = "excel_sheet_extractions"


def _load_dotenv_into_env() -> None:
    env_path = Path(__file__).resolve().parent / ".env"
    if not env_path.exists():
        return
    try:
        for line in env_path.read_text(encoding="utf-8", errors="ignore").splitlines():
            stripped = line.strip()
            if not stripped or stripped.startswith("#") or "=" not in stripped:
                continue
            key, val = stripped.split("=", 1)
            key, val = key.strip(), val.strip().strip('"').strip("'")
            if key and key not in os.environ:
                os.environ[key] = val
    except OSError:
        pass


def compute_sheet_hash(source_file: str, sheet_name: str, raw_markdown_snapshot: str) -> str:
    """Deterministic SHA-256 hash identifying a specific (file, sheet, content) snapshot."""
    payload = f"{source_file}\x00{sheet_name}\x00{raw_markdown_snapshot}".encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


class MongoSheetRepository:
    """Handles MongoDB connection, index setup, duplicate hash checks, and upserts."""

    def __init__(
        self,
        mongo_uri: Optional[str] = None,
        db_name: Optional[str] = None,
        collection_name: str = DEFAULT_COLLECTION,
        collection: Optional[Any] = None,
        timeout_ms: int = 6000,
    ) -> None:
        self._client: Optional[MongoClient] = None
        if collection is not None:
            self.collection = collection
            return

        _load_dotenv_into_env()
        uri = mongo_uri or os.getenv("MONGO_URI")
        if not uri:
            raise RuntimeError("MONGO_URI is not configured in environment or .env")
        resolved_db = db_name or os.getenv("MONGO_DB", DEFAULT_MONGO_DB)
        self._client = MongoClient(uri, serverSelectionTimeoutMS=timeout_ms)
        self.collection = self._client[resolved_db][collection_name]
        self._ensure_indexes()

    def _ensure_indexes(self) -> None:
        try:
            self.collection.create_index([("source_file", ASCENDING), ("sheet_name", ASCENDING)], unique=True)
            self.collection.create_index([("content_hash", ASCENDING)])
        except Exception as exc:
            logger.debug("Index creation skipped/failed: %s", exc)

    def has_duplicate(self, content_hash: str) -> bool:
        """Return True if an identical file+sheet snapshot has already been stored."""
        return self.collection.find_one({"content_hash": content_hash}) is not None

    def save_sheet_extraction(
        self,
        source_file: str,
        sheet_name: str,
        extraction: SheetExtraction,
        raw_markdown_snapshot: str,
        force: bool = False,
    ) -> Dict[str, Any]:
        """Insert or upsert a validated sheet record, skipping exact content-hash duplicates unless `force=True`."""
        content_hash = compute_sheet_hash(source_file, sheet_name, raw_markdown_snapshot)
        if not force and self.has_duplicate(content_hash):
            logger.info("Skipping duplicate file+sheet snapshot: %s :: %s (hash=%s)", source_file, sheet_name, content_hash[:12])
            return {
                "status": "skipped_duplicate",
                "source_file": source_file,
                "sheet_name": sheet_name,
                "content_hash": content_hash,
            }

        # Guard: guarantee image_paths are clean strings and never raw bytes
        safe_image_paths = [str(p) for p in extraction.image_paths]
        extraction_dump = extraction.model_dump()
        extraction_dump["image_paths"] = safe_image_paths

        document: Dict[str, Any] = {
            "source_file": source_file,
            "sheet_name": sheet_name,
            "content_hash": content_hash,
            "processed_at": datetime.now(timezone.utc).isoformat(),
            "extracted_data": encrypt_json(extraction_dump),
            "raw_markdown_snapshot": encrypt_string(raw_markdown_snapshot),
            "image_paths": [encrypt_string(p) for p in safe_image_paths],
        }

        result = self.collection.update_one(
            {"source_file": source_file, "sheet_name": sheet_name},
            {"$set": document},
            upsert=True,
        )
        action = "inserted" if getattr(result, "upserted_id", None) is not None else "updated"
        logger.info("MongoDB %s %s :: %s (items=%d, hash=%s)", action, source_file, sheet_name, len(extraction.items), content_hash[:12])
        return {
            "status": action,
            "source_file": source_file,
            "sheet_name": sheet_name,
            "content_hash": content_hash,
            "item_count": len(extraction.items),
        }

    def close(self) -> None:
        if self._client is not None:
            self._client.close()
            self._client = None
