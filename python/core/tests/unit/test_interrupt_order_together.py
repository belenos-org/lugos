# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""Tool calls of one batch that settle together (M16 J-1 correction, ADR 0020 §2).

The reference's new FR-FU3 case of `core/test/unit/interrupt-order.test.ts`, written during the
pin window; the pin move gives it its place in the ported module.
"""

import itertools

from lugos.testing import OfflineAsyncTestCase

from .test_interrupt_order import asked, interrupted, text_of


class InterruptOrderTogetherTest(OfflineAsyncTestCase):
    """The order of a batch's interrupts when its tool calls settle together."""

    async def test_tool_calls_settling_together(self) -> None:
        """FR-FU3: given the same three batches whose gated tool calls settle together, every gate
        opened at once in each of the six orders, and one gate then the other two at once, and two
        at once then the third, when the run interrupts, then call 0 gets the first-drawn id and
        the state and events are byte-identical to those of the tool calls settling one at a time
        """
        for names in (
            ("approve", "look", "approve"),
            ("ask", "look", "ask"),
            ("approve", "look", "ask"),
        ):
            events, state = await interrupted(names, (0, 1, 2))
            self.assertEqual(asked(events), [("c0", "id-3"), ("c2", "id-4")])
            for a, b, c in itertools.permutations((0, 1, 2)):
                for order in (((a, b, c),), (a, (b, c)), ((a, b), c)):
                    with self.subTest(names=names, order=order):
                        together = await interrupted(names, order)
                        self.assertEqual(text_of(*together), text_of(events, state))
