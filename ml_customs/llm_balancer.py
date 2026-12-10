"""Load balancer for LLM providers: spreads calls across all configured APIs and never
uses more than 99% of any provider's requests-per-minute limit.

Each provider keeps a sliding 60s window. The provider with the most remaining headroom
(lowest used/limit ratio) is picked next, so load is balanced instead of always hitting
the first provider. A failing provider is put on a short cooldown (not disabled forever).
Override limits with env vars, e.g. OPENAI_RPM_LIMIT=60.
"""
from __future__ import annotations

import os
import threading
import time
from collections import deque
from typing import Deque, Dict, Iterable, List, Optional, Tuple

USAGE_CEILING = 0.99
WINDOW_SECONDS = 60.0

DEFAULT_RPM_LIMITS: Dict[str, int] = {
    "ollama": 600,   # local, effectively unlimited
    "openai": 60,
    "xai": 10,
    "nvidia": 4,
    "gemini": 15,
    "groq": 30,
}

_lock = threading.Lock()
_calls: Dict[str, Deque[float]] = {}
_cooldown_until: Dict[str, float] = {}


def rpm_limit(provider: str) -> int:
    raw = os.getenv(f"{provider.upper()}_RPM_LIMIT")
    try:
        return max(1, int(raw)) if raw else DEFAULT_RPM_LIMITS.get(provider, 10)
    except ValueError:
        return DEFAULT_RPM_LIMITS.get(provider, 10)


def _usable(provider: str, now: float) -> int:
    """Calls allowed in the window at the 99% ceiling (always at least 1)."""
    return max(1, int(rpm_limit(provider) * USAGE_CEILING))


def _prune(provider: str, now: float) -> Deque[float]:
    window = _calls.setdefault(provider, deque())
    while window and now - window[0] >= WINDOW_SECONDS:
        window.popleft()
    return window


def pick_and_reserve(candidates: Iterable[Tuple[str, str, str]], skip: Optional[set] = None) -> Optional[Tuple[str, str, str]]:
    """Choose the candidate with the most headroom and reserve one call slot on it."""
    skip = skip or set()
    now = time.monotonic()
    with _lock:
        best: Optional[Tuple[float, Tuple[str, str, str]]] = None
        for cand in candidates:
            provider = cand[0]
            if provider in skip or _cooldown_until.get(provider, 0) > now:
                continue
            window = _prune(provider, now)
            cap = _usable(provider, now)
            if len(window) + 1 > cap:
                continue  # would exceed 99% of the limit
            ratio = (len(window) + 1) / cap
            if best is None or ratio < best[0]:
                best = (ratio, cand)
        if best is None:
            return None
        _calls[best[1][0]].append(now)
        return best[1]


def report_failure(provider: str, cooldown_seconds: float = 45.0) -> None:
    with _lock:
        _cooldown_until[provider] = time.monotonic() + cooldown_seconds


def snapshot() -> List[Dict[str, object]]:
    now = time.monotonic()
    with _lock:
        return [
            {"provider": p, "used": len(_prune(p, now)), "limit": rpm_limit(p), "ceiling": _usable(p, now),
             "cooldown_s": max(0.0, round(_cooldown_until.get(p, 0) - now, 1))}
            for p in sorted(set(_calls) | set(DEFAULT_RPM_LIMITS))
        ]
