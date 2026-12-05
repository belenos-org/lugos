# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""`conformance/fixtures/hitl/steps/managed-store.json`, with `target: "store"` (FR-LANG30).

Each step starts from the store JSON the reference left at the step before, read with
`MemoryApprovalStore.from_json` and a clock at the step's time, as a new process would, calls one
managed store method under the step's scope, and must give the reference's outcome and leave the
reference's store JSON, tenants, labels and times included, canonically.
"""

from lugos.core import (
    ApprovalUpdate,
    ApprovalWrite,
    JsonValue,
    RunClaim,
    StoredRun,
    approval_record_from_json,
    approval_record_to_json,
    run_state_from_json,
    run_state_to_json,
)
from lugos.hitl import ListQueryShape, MemoryApprovalStore, PageShape, ScopeShape
from lugos.testing import OfflineAsyncTestCase, canonical, fixed_clock

from ..support.desk import records_json, steps_of


def scope_from_json(value: JsonValue) -> ScopeShape | None:
    """Read the reference's scope `{ tenant?, labels? }`."""
    if value is None:
        return None
    assert isinstance(value, dict)
    scope: ScopeShape = {}
    tenant, labels = value.get("tenant"), value.get("labels")
    if isinstance(tenant, str):
        scope["tenant"] = tenant
    if isinstance(labels, dict):
        scope["labels"] = {key: str(item) for key, item in labels.items()}
    return scope


def write_json(write: ApprovalWrite) -> JsonValue:
    """Return a write as the reference writes it: `{ kind, record }`."""
    return {"kind": write.kind, "record": approval_record_to_json(write.record)}


def run_json(run: StoredRun) -> JsonValue:
    """Return a stored run as the reference writes it."""
    return {"state": run_state_to_json(run.state), "version": run.version, "claimed": run.claimed}


def claim_json(claim: RunClaim | None) -> JsonValue:
    """Return a claim as the reference writes it: `{ kind, run? }`."""
    return (
        {"kind": "missing"} if claim is None else {"kind": claim.kind, "run": run_json(claim.run)}
    )


def page_json(page: PageShape) -> JsonValue:
    """Return a page of `list` as the reference writes it."""
    items: list[JsonValue] = [
        {"id": item["id"], "updatedAt": item["updated_at"], "labels": dict(item["labels"])}
        for item in page["items"]
    ]
    cursor = page.get("cursor")
    return {"items": items} if cursor is None else {"items": items, "cursor": cursor}


async def call(store: MemoryApprovalStore, step: dict[str, JsonValue]) -> JsonValue:
    """Run one store call; return its outcome in the reference's JSON form."""
    scope = scope_from_json(step.get("scope"))
    match step:
        case {"method": "saveRun", "runId": str(run_id), "state": state}:
            await store.save_run(run_id, run_state_from_json(state), scope=scope)
            return None
        case {"method": "put", "record": record}:
            return write_json(await store.put(approval_record_from_json(record), scope=scope))
        case {"method": "answer", "requestId": str(request_id), "version": int(version)}:
            fields = step["update"]
            assert isinstance(fields, dict)
            by, at = fields.get("answeredBy"), fields.get("answeredAt")
            assert fields["status"] == "approved" and isinstance(by, str) and isinstance(at, int)
            update = ApprovalUpdate(status="approved", answered_by=by, answered_at=at)
            answered = await store.answer(request_id, version, update, scope=scope)
            return {"kind": "missing"} if answered is None else write_json(answered)
        case {"method": "claimRun", "runId": str(run_id), "version": int(version)}:
            return claim_json(await store.claim_run(run_id, version, scope=scope))
        case {"method": "pendingFor", "query": {"assignee": str(assignee)}}:
            return records_json(await store.pending_for(assignee, scope=scope))
        case {"method": "list", "query": {"limit": int(limit)}}:
            query: ListQueryShape = {"limit": limit}
            return page_json(await store.list(query, scope=scope))
        case _:
            raise AssertionError(f"no store method in {step!r}")


class ManagedStoreStepsTest(OfflineAsyncTestCase):
    """The store steps of the wave-2 fixtures."""

    async def test_each_managed_store_step_gives_the_reference_outcome_and_store(self) -> None:
        """FR-LANG30: given the managed store steps of hitl/steps/managed-store.json, each from the
        store JSON the reference left at the step before, when the Python managed memory approval
        store calls the step's method under its scope at its time, then each outcome and each
        store JSON equal the reference's canonically
        """
        target, steps = steps_of("managed-store.json")
        self.assertEqual(target, "store")
        self.assertEqual(len(steps), 8)
        before: JsonValue = {"runs": [], "records": []}
        for index, step in enumerate(steps, start=1):
            now, given = step["now"], step["call"]
            assert isinstance(now, int) and isinstance(given, dict)
            store = MemoryApprovalStore.from_json(before, fixed_clock(now))
            outcome = await call(store, given)
            at = f"step {index}"
            self.assertEqual(canonical(outcome), canonical(step["outcome"]), f"{at}: outcome")
            self.assertEqual(canonical(store.to_json()), canonical(step["store"]), f"{at}: store")
            before = step["store"]
