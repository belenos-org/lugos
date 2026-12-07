# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Governance for lugos stores and runs. Only the names of `__all__` are public.

Scoped views of managed stores, erasure by subject, audit wrappers of stores, desks and agents
that give the caller's sink one JSON-safe entry per decision, and encrypting store wrappers that
seal stored content with the caller's keys and AES-256-GCM. The managed store shapes are
`lugos.hitl`'s, generic over their state and ask slots, and the conversation store's is declared
here.
"""

from lugos.hitl import (
    ApprovalRecordOf,
    ApprovalWriteOf,
    ManagedApprovalStoreOf,
    ManagedRunStoreOf,
    RunClaimOf,
    RunRecordOf,
    RunWriteOf,
    StoredRunOf,
)

from ._domain.audit import AuditEntry, audit_entry_to_json
from ._domain.keys import Envelope
from ._domain.stores import ListPage, ListQuery, PruneQuery, RecordLabels, Scope, StoreSummary
from ._runtime.audit import AuditOptions, AuditSink
from ._runtime.audited_agent import AuditableAgent, AuditedAgent, audited_agent
from ._runtime.audited_desk import AuditedDesk, audited_desk
from ._runtime.audited_store import (
    AuditedApprovalStore,
    AuditedConversationStore,
    AuditedRunStore,
    audited,
)
from ._runtime.encrypted import (
    EncryptedApprovalStore,
    EncryptedConversationStore,
    EncryptedRunStore,
    EncryptOptions,
    encrypted,
)
from ._runtime.forget import ForgetStores, Forgotten, forget
from ._runtime.keys import Aead, AeadFactory, CurrentKey, KeyRing
from ._runtime.managed import (
    Lifecycle,
    ManagedApprovalStore,
    ManagedConversationStore,
    ManagedRunStore,
)
from ._runtime.scoped import (
    ApprovalStoreView,
    ConversationStoreView,
    RunStoreView,
    ScopedLifecycle,
    scoped,
)

__all__ = [
    "Aead",
    "AeadFactory",
    "ApprovalRecordOf",
    "ApprovalStoreView",
    "ApprovalWriteOf",
    "AuditEntry",
    "AuditOptions",
    "AuditSink",
    "AuditableAgent",
    "AuditedAgent",
    "AuditedApprovalStore",
    "AuditedConversationStore",
    "AuditedDesk",
    "AuditedRunStore",
    "ConversationStoreView",
    "CurrentKey",
    "EncryptOptions",
    "EncryptedApprovalStore",
    "EncryptedConversationStore",
    "EncryptedRunStore",
    "Envelope",
    "ForgetStores",
    "Forgotten",
    "KeyRing",
    "Lifecycle",
    "ListPage",
    "ListQuery",
    "ManagedApprovalStore",
    "ManagedApprovalStoreOf",
    "ManagedConversationStore",
    "ManagedRunStore",
    "ManagedRunStoreOf",
    "PruneQuery",
    "RecordLabels",
    "RunClaimOf",
    "RunRecordOf",
    "RunStoreView",
    "RunWriteOf",
    "Scope",
    "ScopedLifecycle",
    "StoreSummary",
    "StoredRunOf",
    "audit_entry_to_json",
    "audited",
    "audited_agent",
    "audited_desk",
    "encrypted",
    "forget",
    "scoped",
]
