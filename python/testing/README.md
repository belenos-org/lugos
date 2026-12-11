# lugos-testing (Python)

> **Status: pre-alpha.** Milestone M15, waves 1 and 2: the Python implementation of [`@lugos/testing`](https://github.com/belenos-org/lugos/blob/main/typescript/packages/testing/README.md) ([ADR 0018](https://github.com/belenos-org/lugos/blob/main/docs/decisions/0018-multi-language-ports.md), section 9).

**Usage tests:** [python/testing/tests/usage/](https://github.com/belenos-org/lugos/tree/main/python/testing/tests/usage), one complete offline program per task (script a model, pin the clock and ids, draw repeatable random values, forbid network access in tests, record and replay HTTP exchanges without secrets, check a model port, a run store, a conversation store, an approval store or a prompt source with its contract, check a managed store with the lifecycle contracts, keep conversations per tenant in memory, compare JSON across languages).

## Purpose

Deterministic, offline tests for applications built on lugos: a scripted model, a fixed clock and sequential ids, seeded random draws, a denial of every network access, HTTP cassettes for a provider, the port contracts an adapter must pass, and the canonical JSON that compares a value across languages.

## Install

As a development dependency:

```sh
pip install lugos-testing
```

It needs Python 3.11 or later and depends on `lugos-core` only.

## Example

```python runnable
import asyncio

from lugos.core import Budget, FinishPart, FinishReason, TextDeltaPart, define_agent, event_to_json
from lugos.testing import canonical, deny_network, fake_model, fixed_clock, sequential_ids

denial = deny_network()  # any socket access in the program is refused and recorded
agent = define_agent(
    name="greeter",
    model=fake_model(
        [[TextDeltaPart(delta="Hello."), FinishPart(finish_reason=FinishReason(unified="stop"))]]
    ),
    budget=Budget(max_steps=1),
    clock=fixed_clock(1_767_225_600_000, 1),
    ids=sequential_ids("id-"),
)


async def main() -> list[str]:
    return [canonical(event_to_json(event)) async for event in agent.run("Hi")]


lines = asyncio.run(main())
denial.restore()
assert lines[0] == '{"agent":"greeter","model":"fake:model","runId":"id-1","type":"run.started"}'
assert denial.attempts == ()
print(len(lines), "events, the same at every run")
```

In a test suite, derive every test class from `OfflineTestCase` or `OfflineAsyncTestCase`: each checks, after the test, that the suite-wide `deny_network` recorded no new attempt, so that a test that catches a refused connection still fails.

## API surface

Everything public is listed in `lugos.testing.__all__`; the snapshot is [python/api/testing.pyi](https://github.com/belenos-org/lugos/blob/main/python/api/testing.pyi).

- **Scripted model:** `fake_model`, `FakeModel`, `Turn`.
- **Clock, ids and draws:** `fixed_clock`, `sequential_ids`, `seeded_random`, `SeededRandom`.
- **No network:** `deny_network`, `NetworkDenial`, `NetworkAttempt`, `Address`, `OfflineTestCase`, `OfflineAsyncTestCase`.
- **HTTP cassettes:** `record_replay` (an `HttpTransport` that records or replays), `find_key_like`, `Cassette`, `CassetteRequest`, `CassetteResponse`, `CassetteBody`, `CassetteMultipart`, `CassetteFormField`, `CassetteTextField`, `CassetteFileField`, `cassette_to_json`, `cassette_from_json`.
- **Port contracts:** `model_port_contract`, `model_port_scenarios`, `ModelPortScenario`, `run_store_contract`, `conversation_store_contract`, `approval_store_contract`, `vector_port_contract`, `listable_vector_port_contract`, `ContractCase`.
- **Agent wrapper contract:** `run_handle_contract(wrap)` checks that `wrap(agent)`, an object that runs like an `Agent` (`WrappedAgent`; `AgentWrapper` is the type of `wrap`), keeps the run-handle protocol of every run: `result` alone runs the run and gives the inner result; iterating yields the inner events unchanged; a second iteration, or one after `result`, raises `LugosError` `run_consumed`; `result` read while iterating resolves once the iteration ends; `aclose()` before `result` aborts the model call and the run ends `aborted`, after `result` the run ends normally; the caller's `signal` and a per-run `model` reach the inner run. `traced_agent`, `audited_agent` and `scored_agent` pass it (ADR 0028).
- **Vectors without a model:** `hash_embedder(dimensions)`, an `EmbeddingPort` that hashes each token into a bucket (the same text always gives the same vector), and `memory_vector_port()`, a `VectorPort` in memory scored by cosine similarity, which also lists its documents in ascending order of id (`ListableVectorPortShape`, with `DocumentPageShape` and `ListedDocumentShape`: the same protocol as `ListableVectorPort` of `lugos.rag`).
- **Lifecycle contracts:** `run_store_lifecycle_contract`, `approval_store_lifecycle_contract`, `conversation_store_lifecycle_contract` (each takes `make_store(clock)`), over `ManagedRunStoreShape`, `ManagedApprovalStoreShape`, `ManagedConversationStoreShape`, `LifecycleShape`, `ScopeShape`, `SummaryShape`, `ListQueryShape`, `PruneQueryShape` and `PageShape`.
- **Opaque fields:** `opaque_field_contract(*, runs=None, approvals=None)`, the cases that a managed store with `JsonValue` slots keeps any JSON in its state and ask slots, over `ManagedRunStoreOf` and `ManagedApprovalStoreOf`: the generic shapes (ADR 0021, section 5; `ManagedRunStoreBase` and `ManagedApprovalStoreBase` over the records `RunRecordOf`, `RunWriteOf`, `StoredRunOf`, `RunClaimOf`, `ApprovalRecordOf` and `ApprovalWriteOf`), of which `ManagedRunStoreShape` and `ManagedApprovalStoreShape` are the core's records.
- **Memory adapters:** `memory_conversation_store(clock=None)` (`MemoryConversationStore`, a managed conversation store) and `memory_prompt_source(entries)` (`MemoryPromptSource`, over `PromptEntry`s), with `prompt_source_contract`, `PromptSourceShape`, `PromptRef` and `Prompt`.
- **Canonical JSON:** `canonical` (RFC 8785).

## Non-goals

- Not a test runner: the suites run on the standard library's `unittest`; no third-party test framework is needed.
- No live recording against a real provider from the tests: cassettes are recorded only with the maintainer's approval, outside the test stages.

## Licence

CeCILL-C, as the rest of lugos ([LICENSE](https://github.com/belenos-org/lugos/blob/main/python/testing/LICENSE), [LICENSE.fr](https://github.com/belenos-org/lugos/blob/main/python/testing/LICENSE.fr)).
