# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/governance/test/acceptance/encrypted.test.ts
"""FR-GOV17 to FR-GOV20 (ADR 0017, section 7; ADR 0021, section 6): encrypting store wrappers pass
the plain stores' contracts, keep content sealed and clear fields clear, refuse every tampered or
misplaced ciphertext, and read the caller's keys at every operation. Test keys are drawn at run
time; the AEAD is the test cipher of `tests/support/aes_gcm.py`.

The Python inner stores are the memory stores built with `opaque=True`, which have no JSON form:
FR-GOV18 serializes what they hold with `repr`. A Python key is 32 raw bytes, with no algorithm or
usages (divergence D-44): FR-GOV20's AES-GCM 128-bit key is a 16-byte key, its HMAC key has no
Python form, and its decrypt-only key is a ring that cannot seal and still opens.
"""

import base64
import json
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass, fields, is_dataclass, replace
from typing import TypeAlias

from lugos.core import (
    UNSET,
    ApprovalRecord,
    ApprovalUpdate,
    Attached,
    Coded,
    ConversationExchange,
    Elicitation,
    ErrorEnd,
    JournalEntry,
    JsonValue,
    Lease,
    LugosConfigError,
    LugosError,
    OutcomeUnknown,
    PartialUsage,
    Returned,
    RunEnd,
    RunFailed,
    RunRecord,
    RunWrite,
    SerializableError,
    SerializedRunState,
    StopEnd,
    Threw,
    run_state_from_json,
)
from lugos.governance import CurrentKey, KeyRing, Scope, encrypted
from lugos.hitl import (
    DurableRuns,
    RunRecordOf,
    create_approvals,
    memory_approval_store,
    memory_run_store,
)
from lugos.testing import (
    ContractCase,
    OfflineAsyncTestCase,
    approval_store_contract,
    approval_store_lifecycle_contract,
    conversation_store_contract,
    conversation_store_lifecycle_contract,
    fixed_clock,
    memory_conversation_store,
    run_store_contract,
    run_store_lifecycle_contract,
    sequential_ids,
)

from ..support.keys import Ring, aes, one_key, sealing
from ..support.runs import (
    LEASE_MS,
    MovableClock,
    call_turn,
    collect,
    recovered_run,
    scripted,
    write_tool,
)

FAR = 10**12
LEASE = Lease(owner="o", expires_at=FAR)


def state(run_id: str, text: str) -> SerializedRunState:
    """Return a run state of one user message `text`."""
    return run_state_from_json(
        {
            "version": 1,
            "runId": run_id,
            "agent": "assistant",
            "messages": [{"role": "user", "content": [{"type": "text", "text": text}]}],
            "step": 1,
            "usage": {"inputTokens": 1, "outputTokens": 0},
            "pendingToolCalls": [],
            "toolResults": [],
            "approvals": [],
        }
    )


def running(run_id: str, text: str) -> RunRecord:
    """Return a running record under the lease of `o`, at version 0."""
    return RunRecord(
        run_id=run_id,
        state=state(run_id, text),
        status="running",
        version=0,
        journal=(),
        lease=LEASE,
    )


@dataclass(frozen=True, slots=True, kw_only=True)
class RawWrite:
    """A write of a raw value into an inner run store's state slot."""

    expires_at: int | None
    state: JsonValue | None = None
    status: None = None
    end: RunEnd | None = None
    entry: JournalEntry | None = None


def parsed(value: object) -> JsonValue:
    """Return `value` as JSON, parsed when it is JSON text."""
    try:
        found: JsonValue = json.loads(value if isinstance(value, str) else json.dumps(value))
    except ValueError:
        return None
    return found


def is_envelope(value: object) -> bool:
    """Whether `value` is an envelope, or its JSON text, whose IV is 12 bytes."""
    found = parsed(value)
    if not isinstance(found, dict) or found.get("v") != 1 or not isinstance(found.get("kid"), str):
        return False
    iv = found.get("iv")
    return isinstance(iv, str) and len(base64.urlsafe_b64decode(iv + "=" * (-len(iv) % 4))) == 12


def kid_of(value: object) -> object:
    """Return the key id of an envelope or its JSON text."""
    found = parsed(value)
    return found.get("kid") if isinstance(found, dict) else None


async def failures(cases: list[ContractCase]) -> list[str]:
    """Run every contract case; return the failures, each named."""
    failed: list[str] = []
    for case in cases:
        try:
            await case.run()
        except Exception as error:
            failed.append(f"{case.name}: {error!r}")
    return failed


async def refusal(read: Awaitable[object]) -> str:
    """Return `read` when the read succeeds, else the code it raised."""
    try:
        await read
    except LugosError as error:
        return error.code
    return "read"


Sealed: TypeAlias = Callable[[str, Scope], Awaitable[JsonValue]]
Put: TypeAlias = Callable[[str, JsonValue, Scope], Awaitable[None]]
Read: TypeAlias = Callable[[str, Scope], Awaitable[object]]


class Masked:
    """Masks the sealed slots of stored values, keeping each slot it masks."""

    SEALED_FIELDS = ("input", "edited_input", "content", "reason", "request_reason", "elicitation")

    def __init__(self) -> None:
        """Start with no slot."""
        self.slots: list[object] = []

    def mask(self, value: object) -> str:
        """Keep `value`; stand `SEALED` in its place."""
        self.slots.append(value)
        return "SEALED"

    def entry(self, entry: JournalEntry) -> JournalEntry:
        """Mask a journal entry's content slot."""
        outcome = entry.outcome
        if outcome is None:
            return entry
        if isinstance(outcome, Returned):
            return replace(entry, outcome=replace(outcome, value=self.mask(outcome.value)))
        if isinstance(outcome, Coded):
            return replace(entry, outcome=replace(outcome, message=self.mask(outcome.message)))
        if isinstance(outcome, Attached):
            content = self.mask(outcome.content)
            return replace(
                entry, outcome=replace(outcome, value=self.mask(outcome.value), content=content)
            )
        error = replace(outcome.error, message=self.mask(outcome.error.message))
        return replace(entry, outcome=replace(outcome, error=error))

    def end(self, end: RunEnd | None) -> RunEnd | None:
        """Mask a run end's content slot."""
        if isinstance(end, ErrorEnd):
            return ErrorEnd(error=replace(end.error, message=self.mask(end.error.message)))
        return end if end is None else replace(end, output=self.mask(end.output))

    def run(self, record: RunRecordOf[object] | None) -> dict[str, object]:
        """Mask a run record's state, journal and end, as a dict of its fields."""
        assert record is not None
        return {
            **fields_of(record),
            "state": self.mask(record.state),
            "journal": [self.entry(entry) for entry in record.journal],
            "end": self.end(record.end),
        }

    def record(self, record: object) -> dict[str, object]:
        """Mask an approval record's present sealed fields, as a dict of its fields."""
        return {
            key: self.mask(value)
            if key in self.SEALED_FIELDS and value is not UNSET and value is not None
            else value
            for key, value in fields_of(record).items()
        }

    def exchange(self, exchange: ConversationExchange) -> dict[str, object]:
        """Mask an exchange's input and output."""
        return {
            "run_id": exchange.run_id,
            "input": self.mask(exchange.input),
            "output": self.mask(exchange.output),
        }


def fields_of(record: object) -> dict[str, object]:
    """Return a dataclass's fields by name."""
    assert is_dataclass(record) and not isinstance(record, type)
    return {field.name: getattr(record, field.name) for field in fields(record)}


class EncryptedTest(OfflineAsyncTestCase):
    """Encrypted stores."""

    async def test_contracts(self) -> None:
        """FR-GOV17: given encrypted wrappers over the memory stores with JsonValue slots and an
        AES-256-GCM key ring, when the store and lifecycle contracts run and a durable agent with
        an approval and a conversation is killed after its reply save point, recovered,
        interrupted and resumed through a desk on them, then every case passes and the run ends
        end with the output it has over plain stores
        """
        options = sealing(one_key())
        clock = fixed_clock(0)
        cases = [
            *run_store_contract(lambda: encrypted(memory_run_store(clock, opaque=True), options)),
            *approval_store_contract(
                lambda: encrypted(memory_approval_store(clock, opaque=True), options)
            ),
            *conversation_store_contract(
                lambda: encrypted(memory_conversation_store(clock), options)
            ),
            *run_store_lifecycle_contract(
                lambda at: encrypted(memory_run_store(at, opaque=True), options)
            ),
            *approval_store_lifecycle_contract(
                lambda at: encrypted(memory_approval_store(at, opaque=True), options)
            ),
            *conversation_store_lifecycle_contract(
                lambda at: encrypted(memory_conversation_store(at), options)
            ),
        ]
        self.assertEqual(await failures(cases), [])

        sealed_clock = MovableClock(1_000)
        sealed = await recovered_run(
            runs=encrypted(memory_run_store(sealed_clock, opaque=True), options),
            approvals=encrypted(memory_approval_store(sealed_clock, opaque=True), options),
            conversations=encrypted(memory_conversation_store(sealed_clock), options),
            clock=sealed_clock,
            input="Send hello.",
        )
        plain_clock = MovableClock(1_000)
        plain = await recovered_run(
            runs=memory_run_store(plain_clock),
            approvals=memory_approval_store(plain_clock),
            conversations=memory_conversation_store(plain_clock),
            clock=plain_clock,
            input="Send hello.",
        )
        self.assertEqual(sealed.stop_reason, "end")
        self.assertEqual(sealed.output, plain.output)

    async def test_sealed_slots(self) -> None:
        """FR-GOV18: given canaries in every content field of runs, journals, ends, approvals and
        conversations written through the encrypted stores, when the inner stores are serialized,
        then no canary appears, every clear field equals its value in plain stores holding the same
        data, and each sealed slot holds an envelope with a 12-byte IV
        """
        options = sealing(one_key())
        clock = fixed_clock(500)
        inner_runs = memory_run_store(clock, opaque=True)
        inner_approvals = memory_approval_store(clock, opaque=True)
        inner_conversations = memory_conversation_store(clock)
        plain_runs, plain_approvals = memory_run_store(clock), memory_approval_store(clock)
        plain_conversations = memory_conversation_store(clock)
        journal = (
            JournalEntry(
                key="r1:1:0",
                outcome=Returned(
                    value={"said": "CANARY-VALUE"}, usage=PartialUsage(input_tokens=3)
                ),
            ),
            JournalEntry(key="r1:1:1", outcome=Coded(code="tool_failed", message="CANARY-CODED")),
            JournalEntry(
                key="r1:1:2",
                attempt="q0",
                outcome=Threw(
                    error=SerializableError(name="TypeError", message="CANARY-THREW", code="x")
                ),
            ),
            JournalEntry(key="r1:1:3"),
        )
        runs = [
            RunRecord(
                run_id="r1",
                state=state("r1", "CANARY-STATE"),
                status="ended",
                end=StopEnd(stop_reason="end", output="CANARY-OUTPUT"),
                version=2,
                journal=journal,
            ),
            RunRecord(
                run_id="r2",
                state=state("r2", "CANARY-STATE"),
                status="ended",
                end=ErrorEnd(
                    error=SerializableError(
                        name="LugosError", message="CANARY-ERROR", code="model_failed"
                    )
                ),
                version=0,
                journal=(),
            ),
        ]
        records = [
            ApprovalRecord(
                request_id="q1",
                run_id="r1",
                call_id="c1",
                tool_name="send",
                input={"to": "CANARY-INPUT"},
                effect="write",
                assignees=("ana",),
                created_at=100,
                expires_at=FAR,
                status="pending",
                request_reason="CANARY-REQUEST",
                version=0,
            ),
            ApprovalRecord(
                request_id="q2",
                run_id="r1",
                assignees=("ana",),
                created_at=100,
                expires_at=FAR,
                status="pending",
                elicitation=Elicitation(message="CANARY-ASK", requested_schema={"type": "object"}),
                outcome_unknown=OutcomeUnknown(key="r1:1:0"),
                version=0,
            ),
        ]
        sealed_stores = (
            encrypted(inner_runs, options),
            encrypted(inner_approvals, options),
            encrypted(inner_conversations, options),
        )
        for run_store, approval_store, conversation_store in (
            sealed_stores,
            (plain_runs, plain_approvals, plain_conversations),
        ):
            for record in runs:
                await run_store.create(record)
            await approval_store.save_run("r1", state("r1", "CANARY-STORED"))
            for request in records:
                await approval_store.put(request)
            await approval_store.answer(
                "q1",
                0,
                ApprovalUpdate(
                    status="edited",
                    answered_by="ana",
                    answered_at=200,
                    edited_input={"to": "CANARY-EDITED"},
                    reason="CANARY-REASON",
                ),
            )
            await approval_store.answer(
                "q2",
                0,
                ApprovalUpdate(
                    status="approved",
                    answered_by="ana",
                    answered_at=200,
                    content={"pick": "CANARY-CONTENT"},
                    action="accept",
                ),
            )
            await conversation_store.append(
                "c1",
                ConversationExchange(run_id="r1", input="CANARY-IN", output={"text": "CANARY-OUT"}),
            )

        stored_runs = [await inner_runs.load(id) for id in ("r1", "r2")]
        stored_run = await inner_approvals.load_run("r1")
        stored_records = await inner_approvals.for_run("r1")
        stored_exchanges = await inner_conversations.load("c1", 5)
        serialized = repr((stored_runs, stored_run, stored_records, stored_exchanges))
        self.assertNotIn("CANARY", serialized)
        self.assertEqual(await sealed_stores[0].load("r1"), await plain_runs.load("r1"))

        plain_run = await plain_approvals.load_run("r1")
        plain_records = await plain_approvals.for_run("r1")
        plain_exchanges = await plain_conversations.load("c1", 5)
        plain_runs_loaded = [await plain_runs.load(id) for id in ("r1", "r2")]
        assert stored_run is not None and plain_run is not None
        # Each view of the inner stores, masked, equals the plain one masked; its masked slots are
        # all envelopes: 7 in the runs, 1 stored run, 6 in the requests, 2 in the exchange.
        views: list[tuple[Callable[[Masked], object], Callable[[Masked], object], int]] = [
            (
                lambda m: [m.run(record) for record in stored_runs],
                lambda m: [m.run(record) for record in plain_runs_loaded],
                7,
            ),
            (
                lambda m: {**fields_of(stored_run), "state": m.mask(stored_run.state)},
                lambda m: {**fields_of(plain_run), "state": m.mask(plain_run.state)},
                1,
            ),
            (
                lambda m: [m.record(record) for record in stored_records],
                lambda m: [m.record(record) for record in plain_records],
                6,
            ),
            (
                lambda m: [m.exchange(exchange) for exchange in stored_exchanges],
                lambda m: [m.exchange(exchange) for exchange in plain_exchanges],
                2,
            ),
        ]
        for sealed_view, plain_view, count in views:
            sealed_mask, plain_mask = Masked(), Masked()
            self.assertEqual(sealed_view(sealed_mask), plain_view(plain_mask))
            self.assertEqual(len(sealed_mask.slots), count)
            self.assertTrue(all(is_envelope(slot) for slot in sealed_mask.slots))

    async def test_refusals(self) -> None:
        """FR-GOV19: given two sealed records of each kind, when a ciphertext byte changes, a
        sealed value moves to another record, tenant, field or store kind, a key id names no key,
        a clear value stands where a sealed one is expected, and a durable run’s key ring rejects
        at a save point, then each read rejects store_decrypt_failed, or store_key_unavailable for
        the unknown key, and the run ends run_store_failed
        """  # noqa: RUF002 (the reference title's characters, verbatim)
        # k1b names the same key as k1: only the associated data tells a relabelled value apart.
        key = aes()
        options = sealing(Ring({"k1": key, "k1b": key}, "k1"))
        clock = fixed_clock(0)
        a: Scope = {"tenant": "A"}
        b: Scope = {"tenant": "B"}
        inner_runs = memory_run_store(clock, opaque=True)
        inner_approvals = memory_approval_store(clock, opaque=True)
        inner_conversations = memory_conversation_store(clock)
        runs = encrypted(inner_runs, options)
        approvals = encrypted(inner_approvals, options)
        conversations = encrypted(inner_conversations, options)
        for scope in (a, b):
            for id in ("x", "y"):
                await runs.create(running(id, "secret"), scope=scope)
                await approvals.save_run(id, state(id, "secret"), scope=scope)
                exchange = ConversationExchange(run_id=f"{id}-1", input="secret", output="secret")
                await conversations.append(id, exchange, scope=scope)

        async def run_sealed(id: str, scope: Scope) -> JsonValue:
            record = await inner_runs.load(id, scope=scope)
            return None if record is None else record.state

        async def run_put(id: str, value: JsonValue, scope: Scope) -> None:
            await inner_runs.write(id, "o", 0, RawWrite(state=value, expires_at=FAR), scope=scope)

        async def approval_sealed(id: str, scope: Scope) -> JsonValue:
            stored = await inner_approvals.load_run(id, scope=scope)
            return None if stored is None else stored.state

        async def approval_put(id: str, value: JsonValue, scope: Scope) -> None:
            await inner_approvals.save_run(id, value, scope=scope)

        async def conversation_sealed(id: str, scope: Scope) -> JsonValue:
            held = await inner_conversations.load(id, 1, scope=scope)
            return held[0].output if held else None

        async def conversation_put(id: str, value: JsonValue, scope: Scope) -> None:
            [held] = await inner_conversations.load(id, 1, scope=scope)
            await inner_conversations.delete(id, scope=scope)
            await inner_conversations.append(id, replace(held, output=value), scope=scope)

        kinds: Mapping[str, tuple[Sealed, Put, Read]] = {
            "run": (run_sealed, run_put, lambda id, scope: runs.load(id, scope=scope)),
            "approval": (
                approval_sealed,
                approval_put,
                lambda id, scope: approvals.load_run(id, scope=scope),
            ),
            "conversation": (
                conversation_sealed,
                conversation_put,
                lambda id, scope: conversations.load(id, 1, scope=scope),
            ),
        }

        def flip(envelope: JsonValue, change: Mapping[str, str]) -> JsonValue:
            return {**envelope, **change} if isinstance(envelope, dict) else envelope

        for name, (sealed, put, read) in kinds.items():
            original = await sealed("x", a)
            assert isinstance(original, dict)
            ct = original["ct"]
            assert isinstance(ct, str)
            outcomes: dict[str, str] = {"name": name}
            # (a) One byte of the ciphertext changes.
            await put("x", flip(original, {"ct": ("B" if ct[0] == "A" else "A") + ct[1:]}), a)
            outcomes["a"] = await refusal(read("x", a))
            # (b) The sealed value of x moves to y; (c) to the same id in tenant B.
            await put("y", original, a)
            outcomes["b"] = await refusal(read("y", a))
            await put("x", original, b)
            outcomes["c"] = await refusal(read("x", b))
            # (e) The key id names no key; (f) a clear value stands where a sealed one is expected.
            await put("x", flip(original, {"kid": "retired"}), a)
            outcomes["e"] = await refusal(read("x", a))
            # A sealed value relabelled with another key id fails to open, even under the same key.
            await put("x", flip(original, {"kid": "k1b"}), a)
            outcomes["kid"] = await refusal(read("x", a))
            await put("x", {"v": 1, "text": "clear"}, a)
            outcomes["f"] = await refusal(read("x", a))
            self.assertEqual(
                outcomes,
                {
                    "name": name,
                    "a": "store_decrypt_failed",
                    "b": "store_decrypt_failed",
                    "c": "store_decrypt_failed",
                    "e": "store_key_unavailable",
                    "kid": "store_decrypt_failed",
                    "f": "store_decrypt_failed",
                },
            )
        # (d) A run's sealed state moved to the same run's stored run in the approval store (another
        # store kind), and a request's sealed input moved to its content (another field).
        await approval_put("y", await run_sealed("y", b), b)
        self.assertEqual(await refusal(approvals.load_run("y", scope=b)), "store_decrypt_failed")
        await approvals.put(
            ApprovalRecord(
                request_id="q",
                run_id="y",
                input={"to": "secret"},
                assignees=(),
                created_at=0,
                expires_at=FAR,
                status="pending",
                version=0,
            )
        )
        held = await inner_approvals.get("q")
        assert held is not None
        await inner_approvals.answer("q", 0, ApprovalUpdate(status="approved", content=held.input))
        self.assertEqual(await refusal(approvals.get("q")), "store_decrypt_failed")

        # (g) A key ring that rejects in `current` at a durable run's save point.
        class Broken:
            async def current(self, scope: Scope | None) -> CurrentKey:
                raise RuntimeError("vault down")

            def by_id(self, id: str, scope: Scope | None) -> bytes | None:
                return None

        broken = replace(options, keys=Broken())
        at = MovableClock(1_000)
        desk = create_approvals(
            store=encrypted(memory_approval_store(at, opaque=True), broken),
            clock=at,
            runs=DurableRuns(
                store=encrypted(memory_run_store(at, opaque=True), broken),
                ids=sequential_ids("l-"),
                lease_ms=LEASE_MS,
            ),
        )
        events = await collect(
            scripted([write_tool("send")], [call_turn(["send"])], at, "g-").run(
                "Send.", durable=desk.durable_run()
            )
        )
        last = events[-1]
        assert isinstance(last, RunFailed)
        self.assertEqual(last.error.code, "run_store_failed")

    async def test_rotation(self) -> None:
        """FR-GOV20: given a key ring moving from k1 to k2 that records its calls and scopes,
        AES-GCM 128-bit and HMAC current keys, and a decrypt-only key, when records are written
        under k1, read and rewritten under k2, a value is sealed twice and each wrong key is used,
        then old records open by id, rewritten fields carry k2, the ring is read at every operation
        with the call’s scope, two seals differ, each wrong key rejects LugosConfigError and the
        decrypt-only key opens
        """  # noqa: RUF002 (the reference title's characters, verbatim)
        k1 = aes()
        ring = Ring({"k1": k1, "k2": aes()}, "k1")
        options = sealing(ring)
        clock = fixed_clock(0)
        a: Scope = {"tenant": "A"}
        inner_runs = memory_run_store(clock, opaque=True)
        inner_approvals = memory_approval_store(clock, opaque=True)
        runs = encrypted(inner_runs, options)
        approvals = encrypted(inner_approvals, options)
        await runs.create(running("r1", "same"), scope=a)
        await runs.create(replace(running("r1", "same"), run_id="r2"), scope=a)
        request = ApprovalRecord(
            request_id="q1",
            run_id="r1",
            input={"to": "x"},
            assignees=(),
            created_at=0,
            expires_at=FAR,
            status="pending",
            version=0,
        )
        await approvals.put(request, scope=a)
        self.assertEqual(len(ring.currents), 3)
        self.assertTrue(all(scope is a for scope in ring.currents))
        r1, r2 = await inner_runs.load("r1", scope=a), await inner_runs.load("r2", scope=a)
        assert r1 is not None and r2 is not None
        self.assertNotEqual(json.dumps(r1.state), json.dumps(r2.state))

        ring.use("k2")
        before = len(ring.by_ids)
        loaded = await runs.load("r1", scope=a)
        self.assertEqual(loaded and loaded.state, state("r1", "same"))
        got = await approvals.get("q1", scope=a)
        self.assertEqual(got and got.input, {"to": "x"})
        self.assertEqual(ring.by_ids[before:], [a, a])
        self.assertIsNotNone(await runs.load("r1", scope=a))
        self.assertEqual(len(ring.by_ids), before + 3)

        update = RunWrite(state=state("r1", "next"), expires_at=FAR)
        await runs.write("r1", "o", 0, update, scope=a)
        await approvals.answer(
            "q1",
            0,
            ApprovalUpdate(
                status="edited", edited_input={"to": "y"}, reason="why", answered_by="ana"
            ),
            scope=a,
        )
        rewritten = await inner_runs.load("r1", scope=a)
        self.assertEqual(kid_of(rewritten and rewritten.state), "k2")
        answered = await inner_approvals.get("q1", scope=a)
        assert answered is not None
        self.assertEqual(
            [kid_of(answered.edited_input), kid_of(answered.reason), kid_of(answered.input)],
            ["k2", "k2", "k1"],
        )

        # A 16-byte key stands for the AES-GCM 128-bit key; an HMAC key has no Python form (D-44).
        class Short:
            def current(self, scope: Scope | None) -> CurrentKey:
                return CurrentKey(id="bad", key=bytes(16))

            def by_id(self, id: str, scope: Scope | None) -> bytes | None:
                return bytes(16)

        store = encrypted(memory_run_store(clock, opaque=True), replace(options, keys=Short()))
        with self.assertRaises(LugosConfigError):
            await store.create(running("b", "x"))
        self.assertIsNone(await store.load("b"))

        # A ring that can no longer seal still opens by id: the decrypt-only key's counterpart.
        class Retired:
            async def current(self, scope: Scope | None) -> CurrentKey:
                raise RuntimeError("sealing closed")

            def by_id(self, id: str, scope: Scope | None) -> bytes | None:
                return k1

        retired: KeyRing = Retired()
        reopened = await encrypted(inner_runs, replace(options, keys=retired)).load("r2", scope=a)
        self.assertEqual(reopened and reopened.state, state("r1", "same"))
