# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# lugos.context: the declarations of __all__, from pyright --createstub (FR-LANG16).

# CompactionMemo (lugos.context._runtime.compaction)
class CompactionMemo(Protocol):
    """The caller's store of summaries, by key. Its lifetime and scope are the caller's.

    A `dict` fits as well: `compaction` reads and writes a `MutableMapping` by item.
    """
    def get(self, key: str, /) -> Awaitable[str | None] | str | None:
        """Return the summary stored under `key`, or None."""
        ...
    
    def set(self, key: str, text: str, /) -> object:
        """Store `text` under `key`; an awaitable result is awaited."""
        ...

# CompactionView (lugos.context._runtime.compaction)
@dataclass(frozen=True, slots=True, kw_only=True)
class CompactionView:
    """What the trigger sees: the planned messages, their size and the run's usage so far.

    `request_bytes` is the UTF-8 length of the planned messages and tools as JSON, an upper bound on
    tokens for text, each media part counted as `compaction`'s `media_tokens`.
    """
    messages: tuple[Message, ...]
    request_bytes: int
    usage: Usage
    ...

# Redact (lugos.context._domain.redact)
Redact = Callable[[str, RedactWhere], str]

# RedactWhere (lugos.context._domain.redact)
RedactWhere = Literal["user", "assistant", "tool.arguments", "tool.result"]

# Summary (lugos.context._runtime.compaction)
@dataclass(frozen=True, slots=True, kw_only=True)
class Summary:
    """What the summarizer returns: the summary's text and, if any, the usage it spent."""
    text: str
    usage: ReportedUsage | None = ...

# compaction (lugos.context._runtime.compaction)
def compaction(*, trigger: Callable[[CompactionView], bool], summarize: Callable[[tuple[Message, ...], PrepareContext], Awaitable[Summary]], keep_steps: int, chunk_steps: int, memo: CompactionMemo | MutableMapping[str, str], namespace: str | None = ..., on_usage: Callable[[ReportedUsage, PrepareContext], object] | None = ..., media_tokens: int = ...) -> Middleware:
    """Return a middleware whose `prepare_model` replaces the head of long transcripts.

    `trigger` sees the untransformed planned messages at each step; as in the core's input bound,
    each image or file part counts `media_tokens` (default `MEDIA_TOKENS`) in `request_bytes`
    instead of its base64 `data`, an estimate, while a URL part's own bytes still count: give it the
    budget's `media_tokens`. `summarize` writes the summary of the head, given the hook context of
    that step; the head keeps its media parts, which survive only through that text. Its `usage`, if
    any, goes to `on_usage`, never to the run's budget. The last `keep_steps` steps are kept
    verbatim and the cut moves by `chunk_steps` steps, both integers >= 1. `namespace` tells apart
    two compactions sharing one `memo`. The memo key holds neither the run nor its context: a
    summarizer whose behaviour depends on them needs one memo, or one `namespace`, per tenant.
    """
    ...

# redact_messages (lugos.context._domain.redact)
def redact_messages(messages: Sequence[Message], redact: Redact) -> list[Message]:
    """Return `messages` with each user, assistant, tool-call and tool-result text redacted.

    The text parts of tool content are redacted as tool results; media parts are kept as they are.
    """
    ...

# redaction (lugos.context._domain.redact)
def redaction(redact: Redact) -> Middleware:
    """Return a middleware whose `prepare_model` redacts each model request. Put it last."""
    ...

# tool_selection (lugos.context._runtime.tool_selection)
def tool_selection(*, select: Callable[[PrepareContext, tuple[ToolSpec, ...]], Sequence[str] | Awaitable[Sequence[str]]], always: Sequence[str] = ..., end_on: str | None = ...) -> Middleware:
    """Return a middleware whose `prepare_model` hides the tools `select` does not name.

    `select` returns the names of the tools to offer at this step; names not in the request are
    ignored. `always` names tools offered at every step. `end_on` names the agent's end tool, which
    is always offered: give it the agent's own `end_on`, which the hook cannot see. A tool chosen
    by the agent's `tool_choice` goes in `always`.
    """
    ...
