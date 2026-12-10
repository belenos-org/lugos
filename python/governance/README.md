# lugos-governance (Python)

> **Status: pre-alpha.** Milestone M18, wave 3. The Python implementation of [`@lugos/governance`](https://github.com/belenos-org/lugos/blob/main/typescript/packages/governance/README.md): scoped views of managed stores, erasure by subject, the audit wrappers of stores, desks and agents, and encrypting stores.

**Usage tests:** [python/governance/tests/usage/](https://github.com/belenos-org/lugos/tree/main/python/governance/tests/usage), one complete offline program per task (type a store adapter as a managed store, keep tenants apart and forget a subject, audit who decided what, write audit entries as JSON lines, keep your keys in a key ring, seal stored content with your keys).

## Purpose

Gives an application that embeds lugos the mechanisms its governance needs ([ADR 0017](https://github.com/belenos-org/lugos/blob/main/docs/decisions/0017-governance-mechanisms.md)): delete a record, prune records by age, list them with closed filters, separate tenants and record who decided what.

- **Outside the core.** A managed store is an adapter of a core store port (`RunStore`, `ApprovalStore`, `ConversationStore`) that also implements `delete`, `prune` and `list`, each method taking a keyword `scope`. It goes wherever a store goes today; the core does not change. The memory stores of `lugos-hitl` and `lugos-testing` are managed stores.
- **Mechanisms, not policies.** lugos ships no retention period, sweep, timer, role, key or default tenant: when to prune, what to keep and who may delete are yours.
- **No claim of compliance.** lugos is a library: the obligations of a regulation fall on whoever controls, provides or deploys a system. lugos makes no claim of compliance or certification.
- **Depends on `lugos-core` and `lugos-hitl`.**

## Install

```sh
pip install lugos-governance lugos-hitl lugos-core
```

It needs Python 3.11 or later, and no dependency outside lugos. `encrypted` needs an AES-256-GCM of your choice, such as the one of the `cryptography` distribution (see [Keys and encryption](#keys-and-encryption)): lugos ships no cipher.

## Example

```python runnable
import asyncio
import json

from lugos.core import ConversationExchange
from lugos.governance import (
    AuditOptions,
    audit_entry_to_json,
    audited,
    forget,
    ForgetStores,
    scoped,
)
from lugos.testing import fixed_clock, memory_conversation_store


async def main() -> None:
    lines: list[str] = []
    audit = AuditOptions(
        sink=lambda entry: lines.append(json.dumps(audit_entry_to_json(entry))),
        clock=fixed_clock(1_000),
        actor="ops",
    )
    conversations = audited(memory_conversation_store(fixed_clock(0)), audit)
    # One view per request, where the tenant and the subject are known.
    view = scoped(conversations, {"tenant": "acme", "labels": {"subject": "ada"}})
    await view.append("thread-1", ConversationExchange(run_id="r1", input="Hi", output="Hello"))
    forgotten = await forget(
        ForgetStores(conversations=conversations),
        labels={"subject": "ada"},
        scope={"tenant": "acme"},
    )
    assert forgotten.conversations == ["thread-1"]
    assert json.loads(lines[0])["type"] == "store.deleted"


asyncio.run(main())
```

## API surface

Everything public is listed in `lugos.governance.__all__`; the snapshot is [python/api/governance.pyi](https://github.com/belenos-org/lugos/blob/main/python/api/governance.pyi). The entries and their fields are the reference's: see [`@lugos/governance`](https://github.com/belenos-org/lugos/blob/main/typescript/packages/governance/README.md).

- `scoped(store, scope)`: a view of a managed store bound to a `Scope` (a tenant and the `RecordLabels` written on new records): `RunStoreView`, `ApprovalStoreView` or `ConversationStoreView`, each with its core port's methods and the lifecycle methods (`ScopedLifecycle`), none taking a scope. Scoping a view again raises `LugosConfigError`.
- `forget(stores, *, labels, scope=None)`: deletes every record whose labels include `labels` from the `ForgetStores` (runs first, then approvals, then conversations) and returns the ids per kind (`Forgotten`); empty labels raise `LugosConfigError`.
- `audited(store, options)`: the store, whose `delete` gives a `store.deleted` entry and whose `prune` a `store.pruned` entry, with the tenant of the call's scope (`AuditedRunStore`, `AuditedApprovalStore`, `AuditedConversationStore`).
- `audited_desk(desk, options)`: an `AuditedDesk`, a desk that audits each request recorded, each answer (refused ones included), each claim, refusal and release; a durable desk stays durable.
- `audited_agent(agent, options)`: an `AuditedAgent`, whose runs give `run.started`, `approval.applied`, `hook.decision`, `approval.raised` and `run.ended` entries, each accepted before its event is yielded. `agent` is any `AuditableAgent`: a name and core's `run` signature.
- `AuditOptions(sink, clock, actor=None, tenant=None, content="none")`: the `AuditSink` receives each `AuditEntry` and is awaited; a failure is fail-closed, as `LugosError` `audit_failed`. Free-text reasons are written only with `content="entry"`. An `AuditEntry` is a dict of strings, numbers and booleans with snake_case keys; `audit_entry_to_json(entry)` gives the reference's JSON form, camelCase keys in the reference's order (divergence D-31).
- Store shapes: `Lifecycle`, `ManagedRunStore`, `ManagedApprovalStore`, `ManagedConversationStore`, with `ListQuery`, `ListPage`, `StoreSummary` and `PruneQuery`; generic over their slots, `ManagedRunStoreOf` and `ManagedApprovalStoreOf`, over the records `RunRecordOf`, `RunWriteOf`, `StoredRunOf`, `RunClaimOf`, `ApprovalRecordOf` and `ApprovalWriteOf` (`lugos.hitl`'s). A Python managed store has no `kind`: the wrappers tell a run store by `acquire` and an approval store by `claim_run` (divergence D-30).

### Keys and encryption

`KeyRing` is yours: `current(scope)` gives a `CurrentKey` (its `id`, and `key`, 32 raw bytes) and `by_id(id, scope)` the 32 bytes that open a value sealed under `id`, or None; either may be async. Keys are read at every operation: choose them by tenant or key id, never by record labels. `Envelope` is the form of a sealed value, `{"v": 1, "kid", "iv", "ct"}`, `iv` and `ct` in unpadded base64url.

- `encrypted(store, options)`, with `EncryptOptions(keys=..., aead=...)`: the same managed store (`EncryptedRunStore`, `EncryptedApprovalStore`, `EncryptedConversationStore`) over an inner store whose state and ask slots are `JsonValue` (`memory_run_store(clock, opaque=True)`, `memory_approval_store(clock, opaque=True)`, a conversation store). It seals on the way in and opens on the way out: a run's state, its journal outcomes (value or message; an `Attached` outcome's value and its parts, the parts sealed as one text part) and its end (output or error message); a request's `input`, `edited_input`, `content`, `reason`, `request_reason` and `elicitation`, and the stored run's state; an exchange's input, a string or parts, and output. A string slot holds the envelope's JSON text. Ids, statuses, versions, times, leases, assignees, labels and tenants stay clear. Lifecycle methods pass through; a view cannot be encrypted (`LugosConfigError`).
- **The cipher is yours.** `aead` is an `AeadFactory`: given a 32-byte key, it returns an `Aead` with `encrypt(nonce, data, associated_data)` and `decrypt(nonce, data, associated_data)`, which is the shape of `cryptography`'s `AESGCM`. `encrypted` checks it once against two NIST CAVP AES-256-GCM vectors, with different keys and lengths, and raises `LugosConfigError` (`config_invalid`) if it does not seal them, if its `decrypt` does not open them, or if it accepts one with a bit flipped in the ciphertext or the tag, so an AES-128 or ChaCha20 factory, whose envelopes no other implementation would open, a factory that ignores its key, and a `decrypt` that skips the tag or checks only part of it are refused before anything is sealed. A key that is not 32 bytes (`bytes` or `bytearray`) raises `LugosConfigError` where it is used (divergence D-44). With `cryptography` installed, the adapter is the class itself:

  ```python
  from cryptography.hazmat.primitives.ciphers.aead import AESGCM

  from lugos.governance import EncryptOptions, encrypted

  sealed_runs = encrypted(inner_runs, EncryptOptions(keys=my_key_ring, aead=AESGCM))
  ```

- **IVs are lugos's.** Each sealed value gets a random 96-bit IV from `secrets.token_bytes(12)`; no API takes an IV. The associated data binds each ciphertext to its key id, store kind, tenant (an empty-string tenant stays `""`, no tenant is `null`), record id and field: a value moved to another record, field, tenant or store kind does not open. The wire format is the reference's, so envelopes sealed by one implementation open in the others; `iv` and `ct` are read as leniently as the reference reads them (padding, ASCII whitespace and the standard alphabet are accepted).
- **Refusals.** A value that does not open (changed, moved, clear where a sealed one is expected, an IV that is not 12 bytes, a ciphertext shorter than its tag, a plaintext that is not JSON, any exception of `decrypt`) raises `LugosError` `store_decrypt_failed`, with neither `__cause__` nor `__context__`, so no plaintext travels with it (divergence D-45); a key id `by_id` does not know raises `store_key_unavailable`. A ring that fails at a durable run's save point ends the run with `run_store_failed`.
- **Rotation, order and limits** are the reference's: each write seals the fields it writes with `current(scope)` and reads open by `kid`, so older values open as long as `by_id` gives their key; wrap as `scoped(audited(encrypted(store)))`; retire a key before it seals 2^32 values; a ciphertext's length follows its plaintext's.

## Non-goals

- No cipher, key generation or key storage: the AES-256-GCM and the keys are the application's; the test cipher under `tests/support/` is test-only, neither constant-time nor reviewed, and never exported.
- No retention period, sweep, timer, role or default tenant: lugos provides the mechanisms, the application its policies.
- No storage engine, no network call of its own and no telemetry; entries hold no content by default.

## Licence

CeCILL-C, as the rest of lugos ([LICENSE](https://github.com/belenos-org/lugos/blob/main/python/governance/LICENSE), [LICENSE.fr](https://github.com/belenos-org/lugos/blob/main/python/governance/LICENSE.fr)).
