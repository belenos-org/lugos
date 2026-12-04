# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The tests, run offline under one suite-wide network denial (ADR 0018, section 6)."""

from lugos.testing import deny_network

SUITE_DENIAL = deny_network()
"""Refuses and records every network attempt of the suite; each test case checks it after a test."""
