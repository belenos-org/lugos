# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The audit fixtures `conformance/fixtures/governance/audit/` (ADR 0021, section 3; FR-PRT11).

Each file holds an audited agent, desk and stores as data (`setup`), then steps, each with what it
returned and the JSON lines the reference's sink received. The setup is rebuilt with this
implementation, each step replayed, and each line written by `audit_entry_to_json` and compared
byte for byte with the reference's, its field order included.

FR-PRT11: the audit lines replay exactly, field order included; Python has no `d9` exception.
"""

import json
from collections.abc import Mapping
from pathlib import Path
from typing import Literal

from lugos.core import (
    AgentEvent,
    Approvals,
    ConversationExchange,
    JsonValue,
    RunFailed,
    RunFinished,
    SerializedRunState,
    run_record_from_json,
    run_state_from_json,
)
from lugos.governance import (
    AuditEntry,
    AuditOptions,
    Scope,
    audit_entry_to_json,
    audited,
    audited_agent,
    audited_desk,
)
from lugos.hitl import (
    ResumePending,
    ResumeReady,
    ResumeUnavailable,
    create_approvals,
    memory_approval_store,
    memory_run_store,
)
from lugos.testing import OfflineAsyncTestCase, canonical, fixed_clock, memory_conversation_store

from ..support.runs import MovableClock, agent_of, as_int, as_list, as_object, as_str
from ..support.steps import answer_input, record_options

AUDIT = Path(__file__).resolve().parents[4] / "conformance" / "fixtures" / "governance" / "audit"


def _line(entry: AuditEntry) -> str:
    """Return an entry as the reference's `JSON.stringify` writes it."""
    return json.dumps(audit_entry_to_json(entry), ensure_ascii=False, separators=(",", ":"))


def _scope(tenant: JsonValue) -> Scope | None:
    return None if tenant is None else {"tenant": as_str(tenant)}


class AuditFixturesTest(OfflineAsyncTestCase):
    """Every audit fixture replays with the reference's outcomes and lines."""

    async def test_every_fixture(self) -> None:
        """Each step returns the reference's outcome, and the sink receives its lines, in order."""
        files = sorted(AUDIT.glob("*.json"))
        self.assertEqual(len(files), 6)
        for path in files:
            fixture: JsonValue = json.loads(path.read_text(encoding="utf-8"))
            with self.subTest(fixture=path.name):
                await self._replay(as_object(fixture))

    async def _replay(self, fixture: Mapping[str, JsonValue]) -> None:
        setup = as_object(fixture["setup"])
        audit, desk_setup, stores_setup = (setup["audit"], setup["desk"], setup["stores"])
        audit = as_object(audit)
        clock = as_object(audit["clock"])
        lines: list[str] = []
        actor, tenant = audit["actor"], audit["tenant"]
        content: Literal["none", "entry"] = "entry" if audit["content"] == "entry" else "none"
        options = AuditOptions(
            sink=lambda entry: lines.append(_line(entry)),
            clock=fixed_clock(as_int(clock["start"]), as_int(clock["step"])),
            actor=None if actor is None else as_str(actor),
            tenant=None if tenant is None else as_str(tenant),
            content=content,
        )
        desk = None
        if desk_setup is not None:
            at = as_object(as_object(desk_setup)["clock"])
            desk_clock = fixed_clock(as_int(at["start"]), as_int(at["step"]))
            store = memory_approval_store(desk_clock)
            desk = audited_desk(create_approvals(store=store, clock=desk_clock), options)
        store_clock = MovableClock(0)
        runs = audited(memory_run_store(store_clock), options)
        approvals = audited(memory_approval_store(store_clock), options)
        conversations = audited(memory_conversation_store(store_clock), options)
        stores = {"run": runs, "approval": approvals, "conversation": conversations}
        seeds: list[JsonValue] = []
        if stores_setup is not None:
            seeds = list(as_list(as_object(stores_setup)["seeds"]))
        for seed in map(as_object, seeds):
            store_clock.time = as_int(seed["at"])
            scope = _scope(seed["tenant"])
            if "run" in seed:
                await runs.create(run_record_from_json(seed["run"]), scope=scope)
            elif "saveRun" in seed:
                saved = as_object(seed["saveRun"])
                state = run_state_from_json(saved["state"])
                await approvals.save_run(as_str(saved["runId"]), state, scope=scope)
            else:
                appended = as_object(seed["append"])
                exchange = as_object(appended["exchange"])
                await conversations.append(
                    as_str(appended["conversationId"]),
                    ConversationExchange(
                        run_id=as_str(exchange["runId"]),
                        input=as_str(exchange["input"]),
                        output=exchange["output"],
                    ),
                    scope=scope,
                )
        self.assertEqual(lines, [], "a seed gave an entry")

        events: list[AgentEvent] = []
        ready: tuple[SerializedRunState, Approvals] | None = None
        model_id = as_str(as_object(setup["model"])["id"])
        for each in as_list(fixture["steps"]):
            step = as_object(each)
            do = as_object(step["do"])
            lines.clear()
            outcome: JsonValue
            match do["op"]:
                case "run" | "resume" as op:
                    prefix = as_str(as_object(do["ids"])["prefix"])
                    agent = audited_agent(
                        agent_of(as_object(setup["agent"]), model_id, do["turns"], prefix), options
                    )
                    if op == "run":
                        handle = agent.run(as_str(do["input"]))
                    else:
                        assert ready is not None
                        handle = agent.run(resume=ready[0], approvals=ready[1])
                    events = [event async for event in handle]
                    last = events[-1]
                    if isinstance(last, RunFinished):
                        outcome = {"stopReason": last.stop_reason}
                    else:
                        error = last.error.code if isinstance(last, RunFailed) else None
                        outcome = {"error": error}
                case "record":
                    assert desk is not None
                    writes = await desk.record(events, record_options(do["options"]))
                    outcome = [write.kind for write in writes]
                case "answer":
                    assert desk is not None
                    answered = await desk.answer(as_str(do["requestId"]), answer_input(do["input"]))
                    outcome = {"kind": answered.kind}
                case "resumeOptions":
                    assert desk is not None
                    readiness = await desk.resume_options(as_str(do["runId"]))
                    if isinstance(readiness, ResumeReady):
                        ready = (readiness.resume, readiness.approvals)
                        outcome = {"ready": True}
                    elif isinstance(readiness, ResumePending):
                        outcome = {"pending": len(readiness.pending), "ready": False}
                    else:
                        assert isinstance(readiness, ResumeUnavailable)
                        outcome = {"ready": False, "reason": readiness.reason}
                case "delete":
                    deleted = await stores[as_str(do["store"])].delete(
                        as_str(do["id"]), scope=_scope(do["tenant"])
                    )
                    outcome = {"kind": deleted}
                case _:
                    pruned = await stores[as_str(do["store"])].prune(
                        {"before": as_int(do["before"])}, scope=_scope(do["tenant"])
                    )
                    outcome = {"deleted": list(pruned)}
            self.assertEqual(canonical(outcome), step["outcome"], do["op"])
            self.assertEqual(lines, list(map(as_str, as_list(step["lines"]))), do["op"])
