# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""An `EmbeddingRequest` as an embeddings request body, and the response back in input order."""

from lugos.core import EmbeddingRequest, EmbeddingResponse, JsonValue

from .errors import ProviderError
from .request import JsonObject
from .usage import reported_usage


def embedding_body(model_id: str, request: EmbeddingRequest) -> JsonObject:
    """Return the embeddings body: the values in order, as floats; `dimensions` when set."""
    body: JsonObject = {"model": model_id, "input": list(request.values)}
    if request.dimensions is not None:
        body["dimensions"] = request.dimensions
    return {**body, "encoding_format": "float"}


def _vector(value: JsonValue) -> tuple[float, ...] | None:
    if not isinstance(value, list):
        return None
    numbers = [n for n in value if isinstance(n, int | float) and not isinstance(n, bool)]
    return tuple(float(n) for n in numbers) if len(numbers) == len(value) else None


def _index(value: JsonValue, position: int) -> int | float:
    if isinstance(value, bool) or not isinstance(value, int | float):
        return position
    return int(value) if isinstance(value, float) and value.is_integer() else value


def embedding_response_of(
    status: int, value: JsonValue, count: int
) -> EmbeddingResponse | ProviderError:
    """Return the embeddings of a 2xx body, placed by `index` (by list order when it is missing).

    `prompt_tokens` is `input_tokens`. A ProviderError unless there is exactly one vector of
    numbers for each of the `count` values.
    """

    def invalid(reason: str) -> ProviderError:
        return ProviderError(status=status, message=f"Invalid embeddings response: {reason}")

    data = value.get("data") if isinstance(value, dict) else None
    items = data if isinstance(data, list) else []
    if len(items) != count:
        return invalid(f"{len(items)} embeddings for {count} values")
    embeddings: list[tuple[float, ...] | None] = [None] * count
    for position, item in enumerate(items):
        vector = _vector(item.get("embedding")) if isinstance(item, dict) else None
        if not isinstance(item, dict) or vector is None:
            return invalid("an embedding is not numbers")
        index = _index(item.get("index"), position)
        if not isinstance(index, int) or not 0 <= index < count or embeddings[index] is not None:
            return invalid(f"index {index} is out of range or repeated")
        embeddings[index] = vector
    usage = value.get("usage") if isinstance(value, dict) else None
    tokens = (
        reported_usage(input_tokens=usage.get("prompt_tokens")) if isinstance(usage, dict) else None
    )
    return EmbeddingResponse(
        embeddings=tuple(vector for vector in embeddings if vector is not None), usage=tokens
    )
