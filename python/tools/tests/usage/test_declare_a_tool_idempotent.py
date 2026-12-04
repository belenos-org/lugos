# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/tools/test/usage/declare-a-tool-idempotent.test.ts
"""Declare a tool idempotent.

Task: declare that a tool may run again safely; forward `ctx.idempotency_key` to the service that
deduplicates its effects. A tool's `idempotent` is False unless declared, so "absent" in the
reference is the default False here.
"""

from functools import partial

from lugos.core import JsonValue, Tool, ToolContext
from lugos.testing import OfflineTestCase
from lugos.tools import define_tool

from ..support.agents import ANY_OBJECT


def notify(input: JsonValue, _ctx: ToolContext) -> object:
    """Tell a member their book is ready."""
    assert isinstance(input, dict)
    return f"notified {input['memberId']}"


# A definition can be written once and shared, then given to define_tool.
notify_member = partial(
    define_tool,
    name="notify_member",
    description="Tell a member their book is ready.",
    input=ANY_OBJECT,
    effect="external",
    execute=notify,
)


class DeclareAToolIdempotentTest(OfflineTestCase):
    """Declare a tool idempotent."""

    def test_idempotent(self) -> None:
        """FR-IK2: given defineTool with effect: 'external' and idempotent: true, idempotent:
        false, and the same definition without idempotent, when the tools are built, then
        idempotent is true, false, and absent
        """
        self.assertIs(notify_member(idempotent=True).idempotent, True)
        # False is kept: a durable run never executes this tool again after an unknown outcome.
        self.assertIs(notify_member(idempotent=False).idempotent, False)
        self.assertIs(notify_member().idempotent, Tool.__dataclass_fields__["idempotent"].default)
