# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Model resilience and prompts (ADR 0015). Only the names of `__all__` are public."""

from ._runtime.cached_model import ModelCache, cached_model
from ._runtime.cached_prompt_source import cached_prompt_source
from ._runtime.fallback_model import fallback_model
from ._runtime.prompt_source import Prompt, PromptRef, PromptSource
from ._runtime.rate_limited import RateLimiter, rate_limited
from ._runtime.routed_model import routed_model

__all__ = [
    "ModelCache",
    "Prompt",
    "PromptRef",
    "PromptSource",
    "RateLimiter",
    "cached_model",
    "cached_prompt_source",
    "fallback_model",
    "rate_limited",
    "routed_model",
]
