# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/elysia/test/acceptance/durable.test.ts
"""Durable runs served by the router (ADR 0008, section 8): FR-DU5 and FR-DU8.

Through the package's entry point, with router instances over the same stores standing for
processes. Where the reference drives the official client, the test posts the raw requests that
client sends, the resume entries built by hand as `buildResumeArray` builds them.
"""

from collections.abc import Awaitable

from lugos.core import HttpResponse, JsonValue
from lugos.testing import OfflineAsyncTestCase

from ..support.client import read_text, within
from ..support.durable import DurableWorld, after_begin, after_interrupt, after_settle
from ..support.router import (
    assert_matches,
    first_of,
    frames_of,
    resolved,
    text_turn,
    tool_turn,
)


async def _drained(response: Awaitable[HttpResponse]) -> str:
    """Read a response to its end.

    The race partner of an instance's `killed`, so that a run that is never killed ends the wait
    and the assertions that follow tell what happened.
    """
    return await read_text(await response)


class DurableTest(OfflineAsyncTestCase):
    """FR-DU5 and FR-DU8: durable runs recovered by another instance."""

    async def test_fr_du5(self) -> None:
        """FR-DU5: given the plugin with a desk whose runs use memoryRunStore, a scenario run
        interrupted for publish's approval, a resumed execution killed after publish's settle, a
        second app instance over the same stores and a run killed after publish's begin, when
        the client resumes the first run approved, raw resends of the same entries by the same
        actor go to the second app before expiresAt, at it and after the run ended, and the
        begun run is resent at expiresAt then resumed with { answer: 'approved', input } and {
        answer: 'approved' }, then the resend before expiresAt gets 409, the one at expiresAt
        ends with success with publish run once in total, the last gets 409; the begun run's
        resend ends with an interrupt listing the unknown-outcome request, the resume with input
        gets 400 with the record pending and nothing run, and the plain approval runs publish
        once more and ends with success
        """
        w = DurableWorld()
        a = w.instance("a")
        a.next(tool_turn(["publish"]))
        first = await frames_of(await a.new_run("r1"))
        assert_matches(first.frames[-1], {"type": "RUN_FINISHED", "outcome": {"type": "interrupt"}})
        interrupt = first.interrupts[0]
        entries = [resolved(interrupt, {"answer": "approved"})]
        stored = await w.record(interrupt)
        assert stored is not None
        run_id = stored.run_id

        a.kill_after(after_settle)
        a.next(text_turn("Published."))
        await within(
            first_of(a.killed.wait(), _drained(a.resume(entries, "r2"))), "the kill or the end"
        )
        self.assertEqual([ran.name for ran in w.log.ran], ["publish"])

        b = w.instance("b")
        lease = await w.lease(run_id)
        expires_at = 0 if lease is None else lease.expires_at
        w.clock.set(expires_at - 1)
        self.assertEqual((await b.resume(entries, "r3")).status, 409)
        w.clock.set(expires_at)
        b.next(text_turn("Published."))
        recovered = await frames_of(await b.resume(entries, "r4"))
        assert_matches(recovered.finished, {"outcome": {"type": "success"}})
        self.assertEqual([ran.name for ran in w.log.ran], ["publish"])
        self.assertEqual((await b.resume(entries, "r5")).status, 409)

        c = w.instance("c")
        c.next(tool_turn(["publish"]))
        request = (await frames_of(await c.new_run("r6"))).interrupts[0]
        begun = await w.record(request)
        assert begun is not None
        begun_id = begun.run_id
        c.kill_after(after_begin)
        await within(
            first_of(c.killed.wait(), _drained(c.resume([resolved(request)], "r7"))),
            "the kill or the end",
        )
        begun_lease = await w.lease(begun_id)
        w.clock.set(0 if begun_lease is None else begun_lease.expires_at)
        d = w.instance("d")
        resent = await frames_of(await d.resume([resolved(request)], "r8"))
        assert_matches(
            resent.finished,
            {"outcome": {"type": "interrupt", "interrupts": [{"reason": "outcome_unknown"}]}},
        )
        unknown_id = resent.interrupts[0]
        unknown = await w.record(unknown_id)
        assert unknown is not None
        self.assertEqual((unknown.run_id, unknown.status), (begun_id, "pending"))

        edited: JsonValue = {"answer": "approved", "input": {"text": "other"}}
        self.assertEqual((await d.resume([resolved(unknown_id, edited)], "r9")).status, 400)
        still = await w.record(unknown_id)
        self.assertEqual(None if still is None else still.status, "pending")
        self.assertEqual(w.log.started, ["publish"])

        d.next(text_turn("Published."))
        approved = await frames_of(await d.resume([resolved(unknown_id)], "r10"))
        assert_matches(approved.finished, {"outcome": {"type": "success"}})
        self.assertEqual([ran.name for ran in w.log.ran], ["publish", "publish"])

    async def test_fr_du8(self) -> None:
        """FR-DU8: given the plugin with a desk whose runs use memoryRunStore, a run resumed
        approved whose resumed execution interrupts again and is killed after its interrupt
        save, before the recording, and a second app instance over the same stores, when the
        same actor resends the first resume entries, then resumes the new request approved, then
        the resend streams RUN_FINISHED with an interrupt outcome listing the new request,
        recorded through the plugin's path (its asker and assign), and nothing runs; the second
        resume runs the run to success
        """
        w = DurableWorld(["publish", "archive"])
        a = w.instance("a")
        a.next(tool_turn(["publish"]))
        interrupt = (await frames_of(await a.new_run("r1"))).interrupts[0]
        entries = [resolved(interrupt)]
        a.kill_after(after_interrupt)
        a.next(tool_turn(["archive"]))
        await within(
            first_of(a.killed.wait(), _drained(a.resume(entries, "r2"))), "the kill or the end"
        )
        self.assertEqual([ran.name for ran in w.log.ran], ["publish"])
        self.assertEqual(len(w.assigned), 1)

        b = w.instance("b")
        unused = b.next(text_turn("Archived."))
        resent = await frames_of(await b.resume(entries, "r3"))
        assert_matches(
            resent.finished,
            {"outcome": {"type": "interrupt", "interrupts": [{"reason": "tool_approval"}]}},
        )
        archive_id = resent.interrupts[0]
        archive = await w.record(archive_id)
        assert archive is not None
        self.assertEqual(
            (archive.tool_name, archive.status, archive.assignees),
            ("archive", "pending", ("editor",)),
        )
        self.assertEqual(w.assigned[-1], {"actor": "editor", "requests": [archive_id]})
        self.assertEqual(w.log.started, ["publish"])
        self.assertEqual(unused.requests, ())

        b.next(text_turn("Archived."))
        resumed = await frames_of(await b.resume([resolved(archive_id)], "r4"))
        assert_matches(resumed.finished, {"outcome": {"type": "success"}})
        self.assertEqual([ran.name for ran in w.log.ran], ["publish", "archive"])
