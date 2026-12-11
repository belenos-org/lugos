# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Test support for lugos: deterministic doubles, cassettes, offline tests and contract suites.

A scripted model, a fixed clock, deterministic ids and draws, record and replay of HTTP exchanges,
the network denial with the offline test cases, canonical JSON, and the contract suites of the
model port, the run store and the conversation store.
"""

from ._canonical import canonical
from ._cassettes import (
    Cassette,
    CassetteBody,
    CassetteFileField,
    CassetteFormField,
    CassetteMultipart,
    CassetteRequest,
    CassetteResponse,
    CassetteTextField,
    cassette_from_json,
    cassette_to_json,
    find_key_like,
    record_replay,
)
from ._contracts import ContractCase, ModelPortScenario, model_port_contract, model_port_scenarios
from ._conversations import MemoryConversationStore, memory_conversation_store
from ._deny_network import Address, NetworkAttempt, NetworkDenial, deny_network
from ._fakes import FakeModel, Turn, fake_model, fixed_clock
from ._ids import sequential_ids
from ._lifecycle_contracts import (
    approval_store_lifecycle_contract,
    conversation_store_lifecycle_contract,
    run_store_lifecycle_contract,
)
from ._managed import (
    LifecycleShape,
    ListQueryShape,
    ManagedApprovalStoreBase,
    ManagedApprovalStoreOf,
    ManagedApprovalStoreShape,
    ManagedConversationStoreShape,
    ManagedRunStoreBase,
    ManagedRunStoreOf,
    ManagedRunStoreShape,
    PageShape,
    PruneQueryShape,
    ScopeShape,
    SummaryShape,
)
from ._offline import OfflineAsyncTestCase, OfflineTestCase
from ._opaque_contract import opaque_field_contract
from ._prompt_contract import prompt_source_contract
from ._prompts import (
    MemoryPromptSource,
    Prompt,
    PromptEntry,
    PromptRef,
    PromptSourceShape,
    memory_prompt_source,
)
from ._random import SeededRandom, seeded_random
from ._run_handle_contract import AgentWrapper, WrappedAgent, run_handle_contract
from ._slots import (
    ApprovalRecordOf,
    ApprovalWriteOf,
    RunClaimOf,
    RunRecordOf,
    RunWriteOf,
    StoredRunOf,
)
from ._store_contracts import (
    approval_store_contract,
    conversation_store_contract,
    run_store_contract,
)
from ._vector_contract import listable_vector_port_contract, vector_port_contract
from ._vectors import (
    DocumentPageShape,
    ListableVectorPortShape,
    ListedDocumentShape,
    hash_embedder,
    memory_vector_port,
)

__all__ = [
    "Address",
    "AgentWrapper",
    "ApprovalRecordOf",
    "ApprovalWriteOf",
    "Cassette",
    "CassetteBody",
    "CassetteFileField",
    "CassetteFormField",
    "CassetteMultipart",
    "CassetteRequest",
    "CassetteResponse",
    "CassetteTextField",
    "ContractCase",
    "DocumentPageShape",
    "FakeModel",
    "LifecycleShape",
    "ListQueryShape",
    "ListableVectorPortShape",
    "ListedDocumentShape",
    "ManagedApprovalStoreBase",
    "ManagedApprovalStoreOf",
    "ManagedApprovalStoreShape",
    "ManagedConversationStoreShape",
    "ManagedRunStoreBase",
    "ManagedRunStoreOf",
    "ManagedRunStoreShape",
    "MemoryConversationStore",
    "MemoryPromptSource",
    "ModelPortScenario",
    "NetworkAttempt",
    "NetworkDenial",
    "OfflineAsyncTestCase",
    "OfflineTestCase",
    "PageShape",
    "Prompt",
    "PromptEntry",
    "PromptRef",
    "PromptSourceShape",
    "PruneQueryShape",
    "RunClaimOf",
    "RunRecordOf",
    "RunWriteOf",
    "ScopeShape",
    "SeededRandom",
    "StoredRunOf",
    "SummaryShape",
    "Turn",
    "WrappedAgent",
    "approval_store_contract",
    "approval_store_lifecycle_contract",
    "canonical",
    "cassette_from_json",
    "cassette_to_json",
    "conversation_store_contract",
    "conversation_store_lifecycle_contract",
    "deny_network",
    "fake_model",
    "find_key_like",
    "fixed_clock",
    "hash_embedder",
    "listable_vector_port_contract",
    "memory_conversation_store",
    "memory_prompt_source",
    "memory_vector_port",
    "model_port_contract",
    "model_port_scenarios",
    "opaque_field_contract",
    "prompt_source_contract",
    "record_replay",
    "run_handle_contract",
    "run_store_contract",
    "run_store_lifecycle_contract",
    "seeded_random",
    "sequential_ids",
    "vector_port_contract",
]
