# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The vendored fixture of the A2A client tests and requirements, the reference's `fixture.ts`.

The client tests and requirements that M7 ports offline (ADR 0011, section 11; FR-ACF1). Its
entries, golden payloads and requirement texts are quoted from the sources below, both Apache-2.0,
without change; each adaptation lugos makes when it serves a payload is named on the payload's
entry.

- ACTS, the A2A Conformance Test Suite, a draft: `a2aproject/a2a-itk` at `604239c697`
  (2026-11-19), `scenarios/acts/client-parsing.acts.yaml` and `multi-turn.acts.yaml`, a
  byte-identical mirror of `tests/acts/` in `a2aproject/A2A` at `a8c99376`, branch
  `conformance-spec-adjustments`, from the open pull requests #1882 and #2227.
- The TCK: `a2aproject/a2a-tck` at `5e6f37c2d3` (2026-11-18), pinned to A2A 1.0.1,
  `tck/requirements/versioning.py` and `tck/requirements/agent_card.py`.
"""

from dataclasses import dataclass
from typing import Literal

from ..support.server import JsonObject

SOURCES: dict[str, dict[str, str]] = {
    "acts": {
        "repository": "a2aproject/a2a-itk",
        "commit": "604239c697",
        "clientParsing": "scenarios/acts/client-parsing.acts.yaml",
        "multiTurn": "scenarios/acts/multi-turn.acts.yaml",
        "mirrorOf": "a2aproject/A2A tests/acts at a8c99376 (pull requests #1882 and #2227, open)",
        "licence": "Apache-2.0",
        "status": "draft",
    },
    "tck": {
        "repository": "a2aproject/a2a-tck",
        "commit": "5e6f37c2d3",
        "versioning": "tck/requirements/versioning.py",
        "agentCard": "tck/requirements/agent_card.py",
        "specVersion": "1.0.1",
        "licence": "Apache-2.0",
        "status": "released",
    },
}

Adaptation = Literal["jsonRpcId", "getTaskAsSendMessage", "wrapTask", "servedPatchVersion"]

ADAPTATIONS: dict[Adaptation, str] = {
    "jsonRpcId": (
        "the JSON-RPC id (a string such as req-001 upstream) is replaced by the id the SDK sent"
    ),
    "getTaskAsSendMessage": (
        "the operation is get_task, which lugos never sends: the payload is served as the reply"
        " to SendMessage"
    ),
    "wrapTask": "the bare Task result is wrapped as { task }, the shape of a SendMessage result",
    "servedPatchVersion": (
        "the card is served with protocolVersion 1.0.1 while the SDK handler is built on the same"
        " card declaring 1.0, because the SDK server matches versions exactly (ADR 0011, section"
        " 11)"
    ),
}
"""Every adaptation lugos may make to a golden payload, each named once."""


@dataclass(frozen=True, slots=True, kw_only=True)
class Where:
    """A line of a source file."""

    file: str
    line: int


@dataclass(frozen=True, slots=True, kw_only=True)
class Applicable:
    """A client test or requirement that lugos ports."""

    id: str
    status: Literal["draft", "released"]
    level: Literal["must", "should"]
    title: str
    at: Where
    criterion: str
    """The criterion of the M7 specification whose test ports it."""
    adaptations: tuple[Adaptation, ...] = ()
    how: str | None = None
    """How lugos ports it, when that is not a golden payload."""
    payload: JsonObject | None = None
    """The golden payload, as upstream writes it."""


@dataclass(frozen=True, slots=True, kw_only=True)
class NotApplicable:
    """A client test that does not apply to lugos, with its reason."""

    id: str
    status: Literal["draft", "released"]
    level: Literal["must", "should"]
    title: str
    at: Where
    reason: str


Entry = Applicable | NotApplicable


def parsing(line: int) -> Where:
    """Return `line` of ACTS's client-parsing file."""
    return Where(file=SOURCES["acts"]["clientParsing"], line=line)


ENTRIES: tuple[Entry, ...] = (
    Applicable(
        id="CLIENT-PARSE-001",
        status="draft",
        level="must",
        title="Parse SendMessage response with completed task",
        at=parsing(15),
        criterion="FR-ACF2",
        payload={
            "jsonrpc": "2.0",
            "id": "req-001",
            "result": {
                "task": {
                    "id": "task-abc-123",
                    "contextId": "ctx-001",
                    "status": {
                        "state": "TASK_STATE_COMPLETED",
                        "timestamp": "2025-05-25T20:00:00Z",
                    },
                    "artifacts": [{"artifactId": "art-1", "parts": [{"text": "hello world"}]}],
                },
            },
        },
        adaptations=("jsonRpcId",),
    ),
    Applicable(
        id="CLIENT-PARSE-002",
        status="draft",
        level="must",
        title="Parse SendMessage response with message (no task)",
        at=parsing(49),
        criterion="FR-ACF2",
        payload={
            "jsonrpc": "2.0",
            "id": "req-002",
            "result": {
                "message": {
                    "messageId": "msg-001",
                    "role": "ROLE_AGENT",
                    "parts": [{"text": "I can help with that"}],
                },
            },
        },
        adaptations=("jsonRpcId",),
    ),
    Applicable(
        id="CLIENT-PARSE-003",
        status="draft",
        level="must",
        title="Parse GetTask response",
        at=parsing(76),
        criterion="FR-ACF2",
        payload={
            "jsonrpc": "2.0",
            "id": "req-003",
            "result": {
                "id": "task-xyz-789",
                "contextId": "ctx-002",
                "status": {"state": "TASK_STATE_COMPLETED", "timestamp": "2025-05-25T20:05:00Z"},
                "artifacts": [
                    {"artifactId": "art-1", "parts": [{"text": "result text"}]},
                    {"artifactId": "art-2", "parts": [{"data": {"key": "value"}}]},
                ],
                "history": [
                    {
                        "messageId": "msg-hist-1",
                        "role": "ROLE_USER",
                        "parts": [{"text": "original request"}],
                    },
                    {
                        "messageId": "msg-hist-2",
                        "role": "ROLE_AGENT",
                        "parts": [{"text": "processing..."}],
                    },
                ],
            },
        },
        adaptations=("jsonRpcId", "getTaskAsSendMessage", "wrapTask"),
    ),
    Applicable(
        id="CLIENT-PARSE-004",
        status="draft",
        level="must",
        title="Parse error response",
        at=parsing(123),
        criterion="FR-ACF2",
        payload={
            "jsonrpc": "2.0",
            "id": "req-004",
            "error": {
                "code": -32001,
                "message": "Task not found",
                "data": [
                    {
                        "@type": "type.googleapis.com/google.rpc.ErrorInfo",
                        "reason": "TASK_NOT_FOUND",
                        "domain": "a2a-protocol.org",
                        "metadata": {"taskId": "nonexistent-task-id"},
                    },
                ],
            },
        },
        adaptations=("jsonRpcId", "getTaskAsSendMessage"),
    ),
    Applicable(
        id="CLIENT-PARSE-005",
        status="draft",
        level="must",
        title="Parse task with INPUT_REQUIRED state",
        at=parsing(152),
        criterion="FR-ACF2",
        payload={
            "jsonrpc": "2.0",
            "id": "req-005",
            "result": {
                "task": {
                    "id": "task-multi-001",
                    "contextId": "ctx-multi-001",
                    "status": {
                        "state": "TASK_STATE_INPUT_REQUIRED",
                        "timestamp": "2025-05-25T20:10:00Z",
                        "message": {
                            "messageId": "status-msg-001",
                            "role": "ROLE_AGENT",
                            "parts": [{"text": "Please provide more details"}],
                        },
                    },
                },
            },
        },
        adaptations=("jsonRpcId",),
    ),
    Applicable(
        id="CLIENT-PARSE-006",
        status="draft",
        level="should",
        title="Parse task with mixed artifact types",
        at=parsing(188),
        criterion="FR-ACF2",
        payload={
            "jsonrpc": "2.0",
            "id": "req-006",
            "result": {
                "id": "task-mixed-001",
                "contextId": "ctx-mixed-001",
                "status": {"state": "TASK_STATE_COMPLETED", "timestamp": "2025-05-25T20:15:00Z"},
                "artifacts": [
                    {"artifactId": "art-text", "parts": [{"text": "Plain text result"}]},
                    {
                        "artifactId": "art-data",
                        "parts": [{"data": {"temperature": 72.5, "unit": "fahrenheit"}}],
                    },
                    {
                        "artifactId": "art-file",
                        "parts": [
                            {
                                "raw": "JVBERi0xLjQ=",
                                "filename": "report.pdf",
                                "mediaType": "application/pdf",
                            }
                        ],
                    },
                    {
                        "artifactId": "art-url",
                        "parts": [
                            {
                                "url": "https://example.com/report.pdf",
                                "filename": "report.pdf",
                                "mediaType": "application/pdf",
                            },
                        ],
                    },
                ],
            },
        },
        adaptations=("jsonRpcId", "getTaskAsSendMessage", "wrapTask"),
    ),
    NotApplicable(
        id="CLIENT-AUTH-001",
        status="draft",
        level="should",
        title="Client replaces cached public card with extended card",
        at=parsing(232),
        reason=(
            "no extended card: lugos reads only the public card, once, at connection (ADR 0011,"
            " sections 7 and Non-goals)"
        ),
    ),
    Applicable(
        id="CLIENT-CAP-001",
        status="draft",
        level="should",
        title="Client checks Agent Card before using optional capabilities",
        at=parsing(296),
        criterion="FR-ACF3",
        how=(
            "lugos calls no optional operation: the fetch of every A2A test refuses any JSON-RPC"
            " method other than SendMessage, and FR-ACF3 asserts the methods its runs sent"
        ),
    ),
    Applicable(
        id="CORE-MULTI-001",
        status="draft",
        level="must",
        title="Multi-turn with INPUT_REQUIRED",
        at=Where(file=SOURCES["acts"]["multiTurn"], line=11),
        criterion="FR-A2A8",
        how=(
            "the tck-multi-turn behaviour of the in-process server: two asks, then completion,"
            " each ask resumed"
        ),
    ),
    Applicable(
        id="VER-CLIENT-001",
        status="released",
        level="must",
        title="Clients must send A2A-Version header with each request",
        at=Where(file=SOURCES["tck"]["versioning"], line=25),
        criterion="FR-ACF3",
        how=(
            "every request the test fetch recorded, the card request and the resumed round"
            " included, carries A2A-Version 1.0"
        ),
    ),
    Applicable(
        id="VER-CLIENT-002",
        status="released",
        level="must",
        title="Patch version numbers must not affect negotiation",
        at=Where(file=SOURCES["tck"]["versioning"], line=77),
        criterion="FR-ACF3",
        how=(
            "an interface declaring protocolVersion 1.0.1 is selected, and every request carries"
            " A2A-Version 1.0"
        ),
        adaptations=("servedPatchVersion",),
    ),
    Applicable(
        id="CARD-CLIENT-001",
        status="released",
        level="must",
        title="Clients use the selected interface tenant in every request",
        at=Where(file=SOURCES["tck"]["agentCard"], line=79),
        criterion="FR-ACF3",
        how=(
            "with an interface tenant t1, every JSON-RPC request carries params.tenant t1;"
            " without one, none holds tenant"
        ),
    ),
)


def applicable(id: str) -> Applicable:
    """Return the entry `id`, applicable, or raise an error naming it."""
    entry = next((candidate for candidate in ENTRIES if candidate.id == id), None)
    if not isinstance(entry, Applicable):
        raise LookupError(f"no applicable entry {id}")
    return entry


def served(entry: Applicable) -> JsonObject:
    """Return the payload of `entry` as lugos serves it, before the JSON-RPC id.

    The wire fixture replaces the id with the id the client sent; a bare `Task` result is wrapped
    as `{ task }` when the entry lists that adaptation. Nothing else changes.
    """
    payload = entry.payload
    if payload is None:
        raise LookupError(f"{entry.id} has no golden payload")
    if "wrapTask" in entry.adaptations:
        wrapped: JsonObject = dict(payload)
        wrapped["result"] = {"task": payload.get("result")}
        return wrapped
    return payload
