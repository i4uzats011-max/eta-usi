"""Optional structured sheet mapping via Instructor; supports local Ollama and cloud APIs."""
from __future__ import annotations

import os
from typing import Dict, List, Optional

import instructor
from openai import OpenAI
from pydantic import BaseModel, ConfigDict, Field

from .clearance_schema import CANONICAL_FIELDS, HeaderMapping

_UNAVAILABLE_PROVIDERS: set[str] = set()


class StructuredSheetMapping(BaseModel):
    model_config = ConfigDict(extra="forbid")

    header_row: int = Field(ge=0, description="Zero-based row index containing the column headings")
    columns: Dict[str, Optional[int]] = Field(description="Canonical field to zero-based column index; null if absent")
    confidence: float = Field(ge=0, le=1)


def _providers() -> List[tuple[str, str, str]]:
    configured = []
    if os.getenv("OLLAMA_ENABLED", "true").lower() not in {"0", "false", "no"}:
        configured.append(("ollama", os.getenv("OLLAMA_BASE_URL", "http://localhost:11434/v1"), os.getenv("OLLAMA_MODEL", "qwen2.5:7b")))
    if os.getenv("OPENAI_API_KEY"):
        configured.append(("openai", "https://api.openai.com/v1", os.getenv("OPENAI_MODEL", "gpt-4o-mini")))
    if os.getenv("XAI_API_KEY") or os.getenv("GROK_API_KEY"):
        configured.append(("xai", "https://api.x.ai/v1", os.getenv("XAI_MODEL", "grok-3-mini")))
    if os.getenv("NVIDIA_API_KEY"):
        configured.append(("nvidia", "https://integrate.api.nvidia.com/v1", os.getenv("NVIDIA_MODEL", "nvidia/nemotron-3.5-bolt-e4b")))
    if os.getenv("GEMINI_API_KEY"):
        configured.append(("gemini", "https://generativelanguage.googleapis.com/v1beta/openai/", os.getenv("GEMINI_MODEL", "gemini-2.5-flash")))
    if os.getenv("GROQ_API_KEY"):
        configured.append(("groq", "https://api.groq.com/openai/v1", os.getenv("GROQ_MODEL", "openai/gpt-oss-20b")))
    return configured


def infer_mapping_with_llm(sheet_name: str, rows: List[List[str]]) -> Optional[HeaderMapping]:
    """Ask configured providers in order; return None if all structured calls fail."""
    sample = rows[:18]
    prompt = (
        f"Map the columns for worksheet {sheet_name!r}. The worksheet is one supplier packing list.\n"
        f"Canonical fields: {', '.join(CANONICAL_FIELDS)}.\n"
        "Return only columns supported by the sample; do not invent data. Indices are zero-based. "
        "Choose the actual header row, which may be below title rows. Carton dimensions and per-carton CBM "
        "must not be mapped to total cartons or total CBM."
    )
    from .llm_balancer import pick_and_reserve, report_failure

    tried: set = set()
    while True:
        # Balanced pick: most headroom first, never above 99% of a provider's limit.
        choice = pick_and_reserve(_providers(), skip=tried)
        if choice is None:
            break
        provider, base_url, model = choice
        tried.add(provider)
        api_key = {
            "openai": os.getenv("OPENAI_API_KEY"),
            "xai": os.getenv("XAI_API_KEY") or os.getenv("GROK_API_KEY"),
            "nvidia": os.getenv("NVIDIA_API_KEY"),
            "gemini": os.getenv("GEMINI_API_KEY"),
            "groq": os.getenv("GROQ_API_KEY"),
            "ollama": os.getenv("OLLAMA_API_KEY", "ollama"),
        }[provider]
        try:
            if provider == "ollama":
                from ollama import Client as OllamaClient

                ollama_host = base_url.removesuffix("/v1")
                OllamaClient(host=ollama_host, timeout=8).list()
            client = instructor.from_openai(OpenAI(base_url=base_url, api_key=api_key, timeout=40.0), mode=instructor.Mode.JSON)
            result = client.chat.completions.create(
                model=model,
                response_model=StructuredSheetMapping,
                temperature=0,
                messages=[
                    {"role": "system", "content": "You accurately map bilingual supplier spreadsheet headers to a fixed customs packing schema."},
                    {"role": "user", "content": prompt + "\nSample rows:\n" + repr(sample)},
                ],
            )
            columns = {field: result.columns.get(field) for field in CANONICAL_FIELDS}
            return HeaderMapping(header_row=result.header_row, columns=columns, confidence=result.confidence)
        except Exception as exc:
            print(f"[clearance] {provider} structured extraction unavailable: {exc}")
            report_failure(provider)  # short cooldown, then it rejoins the pool
    return None



class _Translations(BaseModel):
    model_config = ConfigDict(extra="forbid")

    items: Dict[str, str] = Field(description="Original item name -> short English customs-style goods description")


def translate_item_names(names: List[str]) -> Dict[str, str]:
    """Translate Chinese/mixed item names to plain English goods descriptions via the balanced providers."""
    from .llm_balancer import pick_and_reserve, report_failure

    if not names:
        return {}
    prompt = (
        "Translate each product name into a short, plain English goods description suitable for an Indian customs "
        "packing list and commercial invoice (e.g. 'LED LIGHT', 'PLASTIC STORAGE BOX'). Use UPPERCASE, no Chinese "
        "characters, no brand invention. Return every input name as a key.\n" + repr(names)
    )
    tried: set = set()
    while True:
        choice = pick_and_reserve(_providers(), skip=tried)
        if choice is None:
            return {}
        provider, base_url, model = choice
        tried.add(provider)
        key = {
            "openai": os.getenv("OPENAI_API_KEY"), "xai": os.getenv("XAI_API_KEY") or os.getenv("GROK_API_KEY"),
            "nvidia": os.getenv("NVIDIA_API_KEY"), "gemini": os.getenv("GEMINI_API_KEY"),
            "groq": os.getenv("GROQ_API_KEY"), "ollama": os.getenv("OLLAMA_API_KEY", "ollama"),
        }[provider]
        try:
            client = instructor.from_openai(OpenAI(base_url=base_url, api_key=key, timeout=60.0), mode=instructor.Mode.JSON)
            result = client.chat.completions.create(
                model=model, response_model=_Translations, temperature=0,
                messages=[{"role": "system", "content": "You translate Chinese product names for customs documents."},
                          {"role": "user", "content": prompt}],
            )
            return {k: v.strip().upper() for k, v in result.items.items() if v and v.strip()}
        except Exception as exc:
            print(f"[clearance] {provider} translation unavailable: {exc}")
            report_failure(provider)
