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
from ._deny_network import Address, NetworkAttempt, NetworkDenial, deny_network
from ._fakes import FakeModel, Turn, fake_model, fixed_clock
from ._ids import sequential_ids
from ._offline import OfflineAsyncTestCase, OfflineTestCase
from ._random import SeededRandom, seeded_random
from ._store_contracts import (
    approval_store_contract,
    conversation_store_contract,
    run_store_contract,
)
from ._vector_contract import vector_port_contract
from ._vectors import hash_embedder, memory_vector_port

__all__ = [
    "Address",
    "Cassette",
    "CassetteBody",
    "CassetteFileField",
    "CassetteFormField",
    "CassetteMultipart",
    "CassetteRequest",
    "CassetteResponse",
    "CassetteTextField",
    "ContractCase",
    "FakeModel",
    "ModelPortScenario",
    "NetworkAttempt",
    "NetworkDenial",
    "OfflineAsyncTestCase",
    "OfflineTestCase",
    "SeededRandom",
    "Turn",
    "approval_store_contract",
    "canonical",
    "cassette_from_json",
    "cassette_to_json",
    "conversation_store_contract",
    "deny_network",
    "fake_model",
    "find_key_like",
    "fixed_clock",
    "hash_embedder",
    "memory_vector_port",
    "model_port_contract",
    "model_port_scenarios",
    "record_replay",
    "run_store_contract",
    "seeded_random",
    "sequential_ids",
    "vector_port_contract",
]
