# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/otel/test/usage/find-the-failed-model-call-in-spans.test.ts
"""Task: find, in your traces, the model call that made a run fail (`lugos-9tm.5`).

A run fails with run.error; when the model call itself failed (a stream cut before its finish,
or a provider error), its `chat` span ends with status ERROR and the same error.type as the
agent span, so a trace viewer shows which step failed. A run that fails after a complete reply
leaves the chat span UNSET. The recording tracer is the application's. It mirrors the reference's
new `find-the-failed-model-call-in-spans.test.ts`, which the pin does not hold yet.
"""

from lugos.core import (
    Agent,
    Budget,
    ErrorPart,
    LugosError,
    TextDeltaPart,
    define_agent,
)
from lugos.otel import traced_agent
from lugos.testing import OfflineAsyncTestCase, fake_model

from ..support.recording import RecordingTracer


async def outcomes(agent: Agent) -> dict[str, tuple[str, object]]:
    """Return the status and error.type of each span of one traced run of `agent`."""
    tracer = RecordingTracer()
    await traced_agent(agent, tracer=tracer).run("Go").result
    names = ("chat model", "invoke_agent support")
    return {
        name: (tracer.one(name).status, tracer.one(name).attributes.get("error.type"))
        for name in names
    }


class FindTheFailedModelCallInSpansTest(OfflineAsyncTestCase):
    """Find the failed model call in spans."""

    async def test_failed_model_call(self) -> None:
        """given a model stream cut before its finish, and a model call that fails with a
        provider error, when each traced run ends with run.error, then the chat span of the
        failed model call ends with status ERROR and the error code as error.type, as the agent
        span does
        """
        cut = define_agent(
            name="support",
            model=fake_model([[TextDeltaPart(delta="Half")]]),
            budget=Budget(max_steps=2),
        )
        self.assertEqual(
            await outcomes(cut),
            {
                "chat model": ("error", "model_incomplete"),
                "invoke_agent support": ("error", "model_incomplete"),
            },
        )

        error = LugosError("provider_unavailable", "the provider is down")
        down = define_agent(
            name="support",
            model=fake_model([[ErrorPart(error=error)]]),
            budget=Budget(max_steps=2),
        )
        self.assertEqual(
            await outcomes(down),
            {
                "chat model": ("error", "provider_unavailable"),
                "invoke_agent support": ("error", "provider_unavailable"),
            },
        )
