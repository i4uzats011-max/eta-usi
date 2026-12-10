"""Strict JSON LLM extractor using `instructor` + `pydantic` against local Ollama / vLLM.

Strict rules followed:
- Uses `instructor.from_openai(OpenAI(base_url=..., api_key=...), mode=instructor.Mode.JSON)`.
- Defaults to local OpenAI-compatible endpoint (`http://localhost:11434/v1` for Ollama or
  `http://localhost:8000/v1` for vLLM) using `qwen2.5:7b`.
- Enforces `max_retries=3` and `temperature=0` on every extraction call.
- Processes one `SheetChunk` at a time and merges multi-chunk results back into a single
  validated `SheetExtraction` per worksheet.
"""
from __future__ import annotations

import logging
import os
from typing import Any, List, Optional

import instructor
from openai import OpenAI

from parser import ParsedSheet, SheetChunk
from schemas import LineItem, SheetExtraction

logger = logging.getLogger(__name__)

DEFAULT_BASE_URL = os.getenv("LLM_BASE_URL", "http://localhost:11434/v1")
DEFAULT_MODEL = os.getenv("LLM_MODEL", "qwen2.5:7b")
DEFAULT_API_KEY = os.getenv("LLM_API_KEY", "ollama")

SYSTEM_PROMPT = (
    "You are an expert India-China Customs & Logistics structured data extraction engine. "
    "You receive ONE layout-preserved Markdown chunk from a single Excel worksheet (and optional OCR text "
    "from embedded images). Map varying English/Chinese/abbreviated column headers into the exact "
    "SheetExtraction JSON schema.\n"
    "Rules:\n"
    "1. Extract every real product/cargo row into `items`. Skip total, subtotal, grand total, summary, "
    "and repeated header rows.\n"
    "2. Normalize every item description to clean English in `item_name`, keeping original Chinese in `chinese_name`.\n"
    "3. Strip currency symbols ($, ¥, RMB, ₹) and commas from numeric fields. Do not invent numbers.\n"
    "4. Normalize all dates strictly to YYYY-MM-DD.\n"
    "5. Extract header metadata (`document_date`, `invoice_no`, `container_no`, `exporter_name`, "
    "`consignee_name`, `consignee_gstin`, `port_of_discharge`, `currency`) from the Sheet Metadata block if present."
)


def build_instructor_client(
    base_url: Optional[str] = None,
    api_key: Optional[str] = None,
    timeout: float = 120.0,
) -> Any:
    """Create an `instructor`-patched OpenAI client pointing at Ollama, vLLM, or compatible endpoint."""
    resolved_url = base_url or os.getenv("LLM_BASE_URL", DEFAULT_BASE_URL)
    resolved_key = api_key or os.getenv("LLM_API_KEY", DEFAULT_API_KEY)
    raw_client = OpenAI(base_url=resolved_url, api_key=resolved_key, timeout=timeout)
    return instructor.from_openai(raw_client, mode=instructor.Mode.JSON)


class SheetExtractor:
    """Maps variable-layout sheet Markdown chunks into strict `SheetExtraction` objects."""

    def __init__(
        self,
        base_url: Optional[str] = None,
        model: Optional[str] = None,
        api_key: Optional[str] = None,
        max_retries: int = 3,
        temperature: float = 0.0,
        client: Optional[Any] = None,
        allow_cloud_fallback: bool = False,
    ) -> None:
        self.base_url = base_url or os.getenv("LLM_BASE_URL", DEFAULT_BASE_URL)
        self.model = model or os.getenv("LLM_MODEL", DEFAULT_MODEL)
        self.api_key = api_key or os.getenv("LLM_API_KEY", DEFAULT_API_KEY)
        self.max_retries = max_retries
        self.temperature = temperature
        self.allow_cloud_fallback = allow_cloud_fallback
        self.client = client if client is not None else build_instructor_client(self.base_url, self.api_key)

    def extract_chunk(self, chunk: SheetChunk) -> SheetExtraction:
        """Run one strict Pydantic extraction call for a single chunk (`max_retries=3`, `temperature=0`)."""
        user_prompt = (
            f"Source file: {chunk.source_file}\n"
            f"Worksheet: {chunk.sheet_name}\n"
            f"Chunk: {chunk.chunk_index + 1} of {chunk.total_chunks}\n\n"
            f"{chunk.markdown}"
        )

        try:
            result: SheetExtraction = self.client.chat.completions.create(
                model=self.model,
                response_model=SheetExtraction,
                max_retries=self.max_retries,
                temperature=self.temperature,
                messages=[
                    {"role": "system", "content": SYSTEM_PROMPT},
                    {"role": "user", "content": user_prompt},
                ],
            )
            result.sheet_name = chunk.sheet_name
            return result
        except Exception as primary_exc:
            if not self.allow_cloud_fallback:
                raise
            logger.warning(
                "Local endpoint %s (%s) failed on %s chunk %d: %s — trying balanced fallback.",
                self.base_url,
                self.model,
                chunk.sheet_name,
                chunk.chunk_index + 1,
                primary_exc,
            )
            return self._extract_chunk_with_cloud_fallback(chunk, user_prompt)

    def _extract_chunk_with_cloud_fallback(self, chunk: SheetChunk, user_prompt: str) -> SheetExtraction:
        """Optional failover using the 99%-capped balanced cloud LLM pool when local Ollama/vLLM is offline."""
        from ml_customs.llm_balancer import pick_and_reserve, report_failure

        candidates: List[tuple[str, str, str]] = []
        if os.getenv("OPENAI_API_KEY"):
            candidates.append(("openai", "https://api.openai.com/v1", os.getenv("OPENAI_MODEL", "gpt-4o-mini")))
        if os.getenv("GROQ_API_KEY"):
            candidates.append(("groq", "https://api.groq.com/openai/v1", os.getenv("GROQ_MODEL", "openai/gpt-oss-20b")))
        if os.getenv("GEMINI_API_KEY"):
            candidates.append(("gemini", "https://generativelanguage.googleapis.com/v1beta/openai/", os.getenv("GEMINI_MODEL", "gemini-2.5-flash")))
        if os.getenv("NVIDIA_API_KEY"):
            candidates.append(("nvidia", "https://integrate.api.nvidia.com/v1", os.getenv("NVIDIA_MODEL", "nvidia/nemotron-3.5-bolt-e4b")))
        if os.getenv("XAI_API_KEY") or os.getenv("GROK_API_KEY"):
            candidates.append(("xai", "https://api.x.ai/v1", os.getenv("XAI_MODEL", "grok-3-mini")))

        key_map = {
            "openai": os.getenv("OPENAI_API_KEY", ""),
            "groq": os.getenv("GROQ_API_KEY", ""),
            "gemini": os.getenv("GEMINI_API_KEY", ""),
            "nvidia": os.getenv("NVIDIA_API_KEY", ""),
            "xai": os.getenv("XAI_API_KEY") or os.getenv("GROK_API_KEY") or "",
        }
        tried: set[str] = set()
        last_error: Optional[Exception] = None
        while candidates:
            choice = pick_and_reserve(candidates, skip=tried)
            if choice is None:
                break
            provider, base_url, model = choice
            tried.add(provider)
            try:
                fb_client = build_instructor_client(base_url=base_url, api_key=key_map[provider], timeout=60.0)
                res: SheetExtraction = fb_client.chat.completions.create(
                    model=model,
                    response_model=SheetExtraction,
                    max_retries=self.max_retries,
                    temperature=self.temperature,
                    messages=[
                        {"role": "system", "content": SYSTEM_PROMPT},
                        {"role": "user", "content": user_prompt},
                    ],
                )
                res.sheet_name = chunk.sheet_name
                return res
            except Exception as exc:
                last_error = exc
                report_failure(provider)
                logger.warning("Fallback provider %s failed: %s", provider, exc)
        raise RuntimeError(f"All LLM extraction endpoints failed for sheet {chunk.sheet_name!r}: {last_error}")

    def extract_sheet(self, parsed_sheet: ParsedSheet) -> SheetExtraction:
        """Extract every chunk of a single worksheet and merge into one validated `SheetExtraction`."""
        merged_items: List[LineItem] = []
        meta_base: Optional[SheetExtraction] = None

        for chunk in parsed_sheet.chunks:
            logger.info(
                "Extracting %s :: %s [chunk %d/%d]",
                parsed_sheet.source_file,
                parsed_sheet.sheet_name,
                chunk.chunk_index + 1,
                chunk.total_chunks,
            )
            chunk_result = self.extract_chunk(chunk)
            if meta_base is None:
                meta_base = chunk_result
            else:
                # Fill any header metadata not caught in earlier chunks
                for field_name in (
                    "document_date",
                    "invoice_no",
                    "container_no",
                    "exporter_name",
                    "consignee_name",
                    "consignee_gstin",
                    "port_of_discharge",
                ):
                    if not getattr(meta_base, field_name) and getattr(chunk_result, field_name):
                        setattr(meta_base, field_name, getattr(chunk_result, field_name))
            merged_items.extend(chunk_result.items)

        if meta_base is None:
            return SheetExtraction(
                sheet_name=parsed_sheet.sheet_name,
                items=[],
                ocr_notes=parsed_sheet.ocr_text,
                image_paths=list(parsed_sheet.image_paths),
            )

        return SheetExtraction(
            sheet_name=parsed_sheet.sheet_name,
            document_date=meta_base.document_date,
            invoice_no=meta_base.invoice_no,
            container_no=meta_base.container_no,
            exporter_name=meta_base.exporter_name,
            consignee_name=meta_base.consignee_name,
            consignee_gstin=meta_base.consignee_gstin,
            port_of_discharge=meta_base.port_of_discharge,
            currency=meta_base.currency,
            items=merged_items,
            ocr_notes=meta_base.ocr_notes or parsed_sheet.ocr_text,
            image_paths=list(parsed_sheet.image_paths),
        )
