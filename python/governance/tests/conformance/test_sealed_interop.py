# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The Python writer of the sealed-store interop (ADR 0021, section 3; FR-PRT15).

Python seals the approval store of `conformance/interop/sealed-store.json` under its test key with
`encrypted` and the test AES-GCM of `tests/support`, and writes what the inner store then holds to
`conformance/out/python/sealed/store.json`. It opens the stores the reference and Rust sealed, when
they are there, and writes the records it opens to `opened-<party>.json` beside its own, where
`scripts/interop-sealed.ts check` compares them with the input. The `interop` stage runs each
test on its own: every party seals, then each opens the others'. The sealing test also seals the
clear records of the media fixture `conformance/fixtures/media/sealed.json` (M21, ADR 0026 §5;
FR-PMD12) under its key into `media.json`, which the reference opens in `check`.
"""

import json
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

from lugos.core import (
    UNSET,
    Absent,
    ApprovalAction,
    ApprovalRecord,
    ApprovalStatus,
    ContentPart,
    ConversationExchange,
    Effect,
    FilePart,
    ImagePart,
    JsonValue,
    OutcomeUnknown,
    TextPart,
    approval_record_from_json,
    approval_record_to_json,
    journal_entry_to_json,
    part_from_json,
    part_to_json,
    run_end_to_json,
    run_record_from_json,
    run_record_to_json,
    run_state_from_json,
    run_state_to_json,
)
from lugos.governance import CurrentKey, EncryptedApprovalStore, EncryptOptions, Scope, encrypted
from lugos.hitl import (
    ApprovalRecordOf,
    ManagedApprovalStoreOf,
    RunRecordOf,
    memory_approval_store,
    memory_run_store,
)
from lugos.testing import OfflineAsyncTestCase, canonical, fixed_clock, memory_conversation_store

from ..support.aes_gcm import AesGcm
from ..support.runs import as_list, as_object, as_str

CONFORMANCE = Path(__file__).resolve().parents[4] / "conformance"
INPUT = CONFORMANCE / "interop" / "sealed-store.json"
MEDIA = CONFORMANCE / "fixtures" / "media" / "sealed.json"
"""The media fixture: its key, its clear records and the texts a sealed store never holds."""
OUT = CONFORMANCE / "out"
"""Where the parties' stores go: `conformance/out/` is git-ignored."""
OTHERS = ("reference", "rust")


@dataclass(frozen=True, slots=True, kw_only=True)
class SealedRecord:
    """An approval record as the inner store holds it: its ask slot is a sealed JSON value."""

    request_id: str
    run_id: str
    assignees: tuple[str, ...]
    created_at: int
    expires_at: int
    status: ApprovalStatus
    version: int
    call_id: str | None = None
    tool_name: str | None = None
    input: JsonValue | Absent = UNSET
    effect: Effect | None = None
    answered_by: str | None = None
    answered_at: int | None = None
    reason: str | None = None
    request_reason: str | None = None
    edited_input: JsonValue | Absent = UNSET
    elicitation: JsonValue | None = None
    content: JsonValue | Absent = UNSET
    action: ApprovalAction | None = None
    outcome_unknown: OutcomeUnknown | None = None


def sealed_record(value: JsonValue) -> SealedRecord:
    """Read a record of a store file: the reference's JSON form, its ask sealed."""
    fields = dict(as_object(value))
    ask = fields.pop("elicitation", None)
    clear = approval_record_from_json(fields)
    return SealedRecord(
        request_id=clear.request_id,
        run_id=clear.run_id,
        assignees=clear.assignees,
        created_at=clear.created_at,
        expires_at=clear.expires_at,
        status=clear.status,
        version=clear.version,
        call_id=clear.call_id,
        tool_name=clear.tool_name,
        input=clear.input,
        effect=clear.effect,
        answered_by=clear.answered_by,
        answered_at=clear.answered_at,
        reason=clear.reason,
        request_reason=clear.request_reason,
        edited_input=clear.edited_input,
        elicitation=ask,
        content=clear.content,
        action=clear.action,
        outcome_unknown=clear.outcome_unknown,
    )


def sealed_json(record: ApprovalRecordOf[JsonValue]) -> JsonValue:
    """Return the reference's JSON form of a record the inner store holds."""
    clear = ApprovalRecord(
        request_id=record.request_id,
        run_id=record.run_id,
        assignees=tuple(record.assignees),
        created_at=record.created_at,
        expires_at=record.expires_at,
        status=record.status,
        version=record.version,
        call_id=record.call_id,
        tool_name=record.tool_name,
        input=record.input,
        effect=record.effect,
        answered_by=record.answered_by,
        answered_at=record.answered_at,
        reason=record.reason,
        request_reason=record.request_reason,
        edited_input=record.edited_input,
        content=record.content,
        action=record.action,
        outcome_unknown=record.outcome_unknown,
    )
    value: dict[str, JsonValue] = {**approval_record_to_json(clear)}
    if record.elicitation is not None:
        value["elicitation"] = record.elicitation
    return value


class InputRing:
    """The input's one test key, which seals and opens."""

    def __init__(self, kid: str, key: bytes) -> None:
        """Hold `key` under `kid`."""
        self.kid, self.key = kid, key

    def current(self, scope: Scope | None) -> CurrentKey:
        """Return the key that seals."""
        return CurrentKey(id=self.kid, key=self.key)

    def by_id(self, id: str, scope: Scope | None) -> bytes | None:
        """Return the key of `id`, if it is the input's."""
        return self.key if id == self.kid else None


def read_input() -> dict[str, JsonValue]:
    """Return the input: its key and its records."""
    return dict(as_object(json.loads(INPUT.read_text("utf-8"))))


def scope_of(entry: JsonValue) -> tuple[Scope | None, dict[str, JsonValue]]:
    """Return the scope of a run or record entry, and its tenant field to write back."""
    tenant = as_object(entry).get("tenant")
    if tenant is None:
        return None, {}
    scope: Scope = {"tenant": as_str(tenant)}
    return scope, {"tenant": tenant}


def stores(
    data: dict[str, JsonValue],
) -> tuple[ManagedApprovalStoreOf[JsonValue, JsonValue], EncryptedApprovalStore]:
    """Return an inner memory store with JSON slots and `encrypted` over it, with the input key."""
    key = as_object(data["key"])
    ring = InputRing(as_str(key["kid"]), bytes.fromhex(as_str(key["key"])))
    inner = memory_approval_store(fixed_clock(0), opaque=True)
    return inner, encrypted(inner, EncryptOptions(keys=ring, aead=AesGcm))


async def opened(data: dict[str, JsonValue], store: EncryptedApprovalStore) -> dict[str, JsonValue]:
    """Return the input's runs and records read through `store`, in the input's shape."""
    runs: list[JsonValue] = []
    for entry in as_list(data["runs"]):
        scope, tenant = scope_of(entry)
        run_id = as_str(as_object(entry)["runId"])
        loaded = await store.load_run(run_id, scope=scope)
        assert loaded is not None, run_id
        runs.append({"runId": run_id, **tenant, "state": run_state_to_json(loaded.state)})
    approvals: list[JsonValue] = []
    for entry in as_list(data["approvals"]):
        scope, tenant = scope_of(entry)
        request_id = as_str(as_object(as_object(entry)["record"])["requestId"])
        record = await store.get(request_id, scope=scope)
        assert record is not None, request_id
        approvals.append({**tenant, "record": approval_record_to_json(record)})
    return {"runs": runs, "approvals": approvals}


def clear(data: dict[str, JsonValue]) -> dict[str, JsonValue]:
    """Return the input's records without its key."""
    return {"runs": data["runs"], "approvals": data["approvals"]}


def clear_text_of(value: JsonValue) -> str:
    """Return the text of a sealed store with every sealed envelope blanked.

    A search for clear content then cannot match the random letters of a ciphertext.
    """
    return canonical(blank_sealed(value))


def blank_sealed(value: JsonValue) -> JsonValue:
    """Return the value with each envelope blanked: an object with `ct` and `iv`, or a string."""
    if isinstance(value, dict):
        if "ct" in value and "iv" in value:
            return "<sealed>"
        return {key: blank_sealed(item) for key, item in value.items()}
    if isinstance(value, list):
        return [blank_sealed(item) for item in value]
    if isinstance(value, str):
        try:
            inner = json.loads(value)
        except ValueError:
            return value
        if isinstance(inner, dict) and "ct" in inner and "iv" in inner:
            return "<sealed>"
    return value


def exchange_from_json(value: JsonValue) -> ConversationExchange:
    """Read a conversation exchange of the reference's JSON form."""
    item = as_object(value)
    given = item["input"]
    parts: list[ContentPart] = []
    listed: Sequence[JsonValue] = () if isinstance(given, str) else as_list(given)
    for each in listed:
        part = part_from_json(each)
        assert isinstance(part, (TextPart, ImagePart, FilePart)), each
        parts.append(part)
    return ConversationExchange(
        run_id=as_str(item["runId"]),
        input=given if isinstance(given, str) else tuple(parts),
        output=item["output"],
    )


def exchange_to_json(exchange: ConversationExchange) -> JsonValue:
    """Return the reference's JSON form of a conversation exchange."""
    given = exchange.input
    input: JsonValue = given if isinstance(given, str) else [part_to_json(p) for p in given]
    return {"runId": exchange.run_id, "input": input, "output": exchange.output}


def sealed_run_json(record: RunRecordOf[JsonValue]) -> JsonValue:
    """Return the reference's JSON form of a run record as an inner store holds it, sealed."""
    value: dict[str, JsonValue] = {
        "runId": record.run_id,
        "state": record.state,
        "status": record.status,
        "version": record.version,
        "journal": [journal_entry_to_json(entry) for entry in record.journal],
    }
    if record.end is not None:
        value["end"] = run_end_to_json(record.end)
    return value


async def seal_media(given: dict[str, JsonValue]) -> tuple[JsonValue, JsonValue]:
    """Seal the media fixture's clear records with `encrypted` under its key; return what the
    inner stores then hold, in the fixture's `sealed` shape, and the records opened through
    `encrypted`, in its `clear` shape.
    """
    key = as_object(given["key"])
    options = EncryptOptions(
        keys=InputRing(as_str(key["kid"]), bytes.fromhex(as_str(key["key"]))), aead=AesGcm
    )
    clear = as_object(given["clear"])
    inner_runs = memory_run_store(opaque=True)
    runs = encrypted(inner_runs, options)
    sealed_runs: list[JsonValue] = []
    opened_runs: list[JsonValue] = []
    for each in as_list(clear["runs"]):
        record = run_record_from_json(each)
        await runs.create(record)
        held = await inner_runs.load(record.run_id)
        reopened = await runs.load(record.run_id)
        assert held is not None and reopened is not None, record.run_id
        sealed_runs.append(sealed_run_json(held))
        opened_runs.append(run_record_to_json(reopened))
    inner_talks = memory_conversation_store()
    talks = encrypted(inner_talks, options)
    sealed_talks: list[JsonValue] = []
    opened_talks: list[JsonValue] = []
    for each in as_list(clear["conversations"]):
        talk = as_object(each)
        conversation_id = as_str(talk["conversationId"])
        exchanges = as_list(talk["exchanges"])
        for exchange in exchanges:
            await talks.append(conversation_id, exchange_from_json(exchange))
        last = max(1, len(exchanges))
        held = [exchange_to_json(e) for e in await inner_talks.load(conversation_id, last)]
        reopened = [exchange_to_json(e) for e in await talks.load(conversation_id, last)]
        sealed_talks.append({"conversationId": conversation_id, "exchanges": held})
        opened_talks.append({"conversationId": conversation_id, "exchanges": reopened})
    return (
        {"runs": sealed_runs, "conversations": sealed_talks},
        {"runs": opened_runs, "conversations": opened_talks},
    )


class ClearTextTest(OfflineAsyncTestCase):
    """The clear-content search skips ciphertexts and still finds a clear value."""

    def test_a_ciphertext_is_not_clear_content(self) -> None:
        """Given an envelope whose ciphertext holds "Ada" by chance, when its clear text is taken,
        then "Ada" is not in it
        """
        envelope: JsonValue = {"v": 1, "kid": "k", "iv": "Ada", "ct": "GquAdaC7"}
        nested: JsonValue = {"state": envelope, "reason": canonical(envelope)}
        self.assertNotIn("Ada", clear_text_of(nested))

    def test_a_clear_value_is_clear_content(self) -> None:
        """Given a record whose value is clear, when its clear text is taken, then the value is in
        it
        """
        text = clear_text_of({"answeredBy": "Ada", "reason": "café", "state": {"ct": "x"}})
        self.assertIn("Ada", text)
        self.assertIn("café", text)


class SealedInteropTest(OfflineAsyncTestCase):
    """Python seals the store every party opens, and opens the others'."""

    async def test_seals_the_store(self) -> None:
        """FR-PRT15: given the approval store of the sealed-store interop, when Python seals it
        with encrypted and writes what the inner store holds to conformance/out/python/sealed/,
        then every slot holds an envelope and the store opens in Python to the input; FR-PMD12:
        the clear records of media/sealed.json, sealed the same way to media.json, hold no payload
        in clear and open in Python to the same records
        """
        data = read_input()
        inner, store = stores(data)
        runs: list[JsonValue] = []
        for entry in as_list(data["runs"]):
            scope, tenant = scope_of(entry)
            fields = as_object(entry)
            run_id = as_str(fields["runId"])
            await store.save_run(run_id, run_state_from_json(fields["state"]), scope=scope)
            held = await inner.load_run(run_id, scope=scope)
            assert held is not None, run_id
            runs.append({"runId": run_id, **tenant, "state": held.state})
        approvals: list[JsonValue] = []
        for entry in as_list(data["approvals"]):
            scope, tenant = scope_of(entry)
            record = approval_record_from_json(as_object(entry)["record"])
            await store.put(record, scope=scope)
            held = await inner.get(record.request_id, scope=scope)
            assert held is not None, record.request_id
            approvals.append({**tenant, "record": sealed_json(held)})
        written: JsonValue = {"runs": runs, "approvals": approvals}
        folder = OUT / "python" / "sealed"
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "store.json").write_text(f"{canonical(written)}\n", "utf-8")
        self.assertNotIn("Ada", clear_text_of(written))
        self.assertNotIn("café", clear_text_of(written))
        self.assertEqual(canonical(await opened(data, store)), canonical(clear(data)))

        # FR-PMD12: the media store, sealed beside it, holds no payload in clear and opens.
        given = dict(as_object(json.loads(MEDIA.read_text("utf-8"))))
        media, reopened = await seal_media(given)
        (folder / "media.json").write_text(f"{canonical(media)}\n", "utf-8")
        for text in (as_str(each) for each in as_list(given["forbidden"])):
            self.assertNotIn(text, canonical(media))
        self.assertEqual(canonical(reopened), canonical(given["clear"]))

    async def test_opens_the_other_stores(self) -> None:
        """FR-PRT15: given the stores the reference and Rust sealed, when Python opens each and
        writes the records to conformance/out/python/sealed/opened-<party>.json, then they equal
        the input
        """
        data = read_input()
        for party in OTHERS:
            path = OUT / party / "sealed" / "store.json"
            if not path.exists():
                continue
            with self.subTest(party):
                inner, store = stores(data)
                sealed = as_object(json.loads(path.read_text("utf-8")))
                for entry in as_list(sealed["runs"]):
                    scope, _ = scope_of(entry)
                    fields = as_object(entry)
                    await inner.save_run(as_str(fields["runId"]), fields["state"], scope=scope)
                for entry in as_list(sealed["approvals"]):
                    scope, _ = scope_of(entry)
                    await inner.put(sealed_record(as_object(entry)["record"]), scope=scope)
                text = f"{canonical(await opened(data, store))}\n"
                folder = OUT / "python" / "sealed"
                folder.mkdir(parents=True, exist_ok=True)
                (folder / f"opened-{party}.json").write_text(text, "utf-8")
                self.assertEqual(text, f"{canonical(clear(data))}\n")
