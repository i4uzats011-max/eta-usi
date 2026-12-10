"""CLI entry point for the multi-sheet Excel + embedded image extraction pipeline.

Usage:
  python main.py --input path/to/file.xlsx
  python main.py --input path/to/file.xlsx --base-url http://localhost:11434/v1 --model qwen2.5:7b
  python main.py --input path/to/file.xlsx --allow-cloud-fallback
"""
from __future__ import annotations

import argparse
import json
import logging
import os
import sys
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

from db import DEFAULT_COLLECTION, MongoSheetRepository, _load_dotenv_into_env
from extractor import DEFAULT_BASE_URL, DEFAULT_MODEL, SheetExtractor
from parser import DEFAULT_IMAGE_UPLOAD_DIR, DEFAULT_MAX_ROWS_PER_CHUNK, parse_excel_workbook

logger = logging.getLogger("excel_pipeline")


def process_workbook(
    input_path: Path | str,
    extractor: SheetExtractor,
    repository: Optional[MongoSheetRepository] = None,
    max_rows_per_chunk: int = DEFAULT_MAX_ROWS_PER_CHUNK,
    image_output_dir: Path = DEFAULT_IMAGE_UPLOAD_DIR,
    ocr_fn: Optional[Callable[[Path], str]] = None,
    force: bool = False,
) -> Dict[str, Any]:
    """Parse, extract, validate, and persist one workbook sheet-by-sheet with per-sheet fault isolation."""
    path = Path(input_path)
    parsed_sheets = parse_excel_workbook(
        path,
        max_rows_per_chunk=max_rows_per_chunk,
        image_output_dir=image_output_dir,
        ocr_fn=ocr_fn,
    )
    logger.info("Parsed %d non-empty sheet(s) from %s", len(parsed_sheets), path.name)

    results: List[Dict[str, Any]] = []
    errors: List[Dict[str, str]] = []

    for parsed_sheet in parsed_sheets:
        try:
            extraction = extractor.extract_sheet(parsed_sheet)
            if repository is not None:
                db_outcome = repository.save_sheet_extraction(
                    source_file=parsed_sheet.source_file,
                    sheet_name=parsed_sheet.sheet_name,
                    extraction=extraction,
                    raw_markdown_snapshot=parsed_sheet.raw_markdown_snapshot,
                    force=force,
                )
            else:
                db_outcome = {"status": "dry_run", "item_count": len(extraction.items)}

            results.append(
                {
                    "sheet_name": parsed_sheet.sheet_name,
                    "chunks": len(parsed_sheet.chunks),
                    "items": len(extraction.items),
                    "total_ctn": extraction.total_ctn,
                    "total_qty": extraction.total_qty,
                    "total_gross_weight_kg": extraction.total_gross_weight_kg,
                    "total_cbm": extraction.total_cbm,
                    "total_amount_usd": extraction.total_amount_usd,
                    "image_paths": extraction.image_paths,
                    "db": db_outcome,
                }
            )
        except Exception as exc:
            # Per-sheet fault isolation: log the failure and keep processing remaining sheets.
            logger.exception("Sheet %r in %s failed: %s", parsed_sheet.sheet_name, path.name, exc)
            errors.append({"sheet_name": parsed_sheet.sheet_name, "error": str(exc)})

    return {
        "source_file": path.name,
        "sheets_total": len(parsed_sheets),
        "sheets_succeeded": len(results),
        "sheets_failed": len(errors),
        "results": results,
        "errors": errors,
    }


def main(argv: Optional[List[str]] = None) -> int:
    _load_dotenv_into_env()
    logging.basicConfig(
        level=os.getenv("LOG_LEVEL", "INFO"),
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    )

    parser = argparse.ArgumentParser(
        description="Ingest multi-sheet Excel workbooks & embedded images -> Instructor/Pydantic -> MongoDB."
    )
    parser.add_argument("--input", required=True, help="Path to input .xlsx workbook or standalone image")
    parser.add_argument("--base-url", default=os.getenv("LLM_BASE_URL", DEFAULT_BASE_URL), help="OpenAI-compatible LLM URL (Ollama/vLLM)")
    parser.add_argument("--model", default=os.getenv("LLM_MODEL", DEFAULT_MODEL), help="Model name (default: qwen2.5:7b)")
    parser.add_argument("--api-key", default=os.getenv("LLM_API_KEY", "ollama"), help="API key for endpoint")
    parser.add_argument("--max-rows-per-chunk", type=int, default=DEFAULT_MAX_ROWS_PER_CHUNK, help="Max data rows per LLM chunk (default: 50)")
    parser.add_argument("--image-dir", default=str(DEFAULT_IMAGE_UPLOAD_DIR), help="Directory for extracted image files")
    parser.add_argument("--collection", default=DEFAULT_COLLECTION, help="MongoDB collection name")
    parser.add_argument("--force", action="store_true", help="Overwrite even if file+sheet content hash already exists")
    parser.add_argument("--allow-cloud-fallback", action="store_true", help="Fallback to balanced cloud APIs if local Ollama/vLLM is unavailable")
    parser.add_argument("--dry-run", action="store_true", help="Run parsing & extraction without writing to MongoDB")
    args = parser.parse_args(argv)

    extractor = SheetExtractor(
        base_url=args.base_url,
        model=args.model,
        api_key=args.api_key,
        max_retries=3,
        temperature=0.0,
        allow_cloud_fallback=args.allow_cloud_fallback,
    )

    repository: Optional[MongoSheetRepository] = None
    if not args.dry_run:
        repository = MongoSheetRepository(collection_name=args.collection)

    try:
        summary = process_workbook(
            input_path=args.input,
            extractor=extractor,
            repository=repository,
            max_rows_per_chunk=args.max_rows_per_chunk,
            image_output_dir=Path(args.image_dir),
            force=args.force,
        )
        print(json.dumps(summary, ensure_ascii=False, indent=2))
        return 0 if summary["sheets_failed"] == 0 else 1
    finally:
        if repository is not None:
            repository.close()


if __name__ == "__main__":
    raise SystemExit(main())
