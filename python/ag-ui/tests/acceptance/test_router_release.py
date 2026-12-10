# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/elysia/test/acceptance/release.test.ts
"""A claim given up when the resumed run cannot start (ADR 0007, section 6): FR-RV4."""

from lugos.testing import OfflineAsyncTestCase, fake_model

from ..support.router import Harness, assert_matches, frames_of, resolved, text_turn, tool_turn


class ReleaseTest(OfflineAsyncTestCase):
    """FR-RV4: a resume that cannot start leaves the run unclaimed."""

    async def test_fr_rv4(self) -> None:
        """FR-RV4: given the plugin with approvals; a run interrupted for approval; a start that,
        when resuming, first returns a per-run model with another id, then the agent's, when a
        resume is sent, then the same resume again, then a third time after the run ended, then
        the first gets 500 and leaves the answers recorded and the run unclaimed; the second
        streams, the tool runs once, and the run ends with success; the third gets 409, and the
        tool has run once
        """
        h = Harness()
        h.next(tool_turn(["publish"]))
        interrupt = (await h.new_run("r1")).interrupts[0]
        answer = [resolved(interrupt)]

        h.queue.append(fake_model([text_turn("Published.")], id="other:model"))
        first = await h.resume(answer, run_id="r2")
        self.assertEqual(first.status, 500)
        self.assertEqual(
            [(record.status, record.answered_by) for record in h.records()],
            [("approved", "editor")],
        )
        self.assertEqual(h.claimed(), [False])
        self.assertEqual(h.log.started, [])

        h.next(text_turn("Published."))
        second = await frames_of(await h.resume(answer, run_id="r3"))
        assert_matches(second.finished, {"outcome": {"type": "success"}})
        self.assertEqual([ran.name for ran in h.log.ran], ["publish"])

        third = await h.resume(answer, run_id="r4")
        self.assertEqual(third.status, 409)
        self.assertEqual([ran.name for ran in h.log.ran], ["publish"])
