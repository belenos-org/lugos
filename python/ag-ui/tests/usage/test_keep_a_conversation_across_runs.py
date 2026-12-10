# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/ag-ui/test/usage/keep-a-conversation-across-runs.test.ts
"""Task: keep a conversation across AG-UI runs.

Give the handler a `ConversationStore` and let `start` name the run's conversation with an id of
your own, derived from the signed-in user and the thread, never from the client's `threadId`
alone. A new run loads the last exchanges before its first step and appends its own when it ends;
a resume appends to the conversation of the run it resumes. The README describes it:
https://github.com/belenos-org/lugos/tree/main/python/ag-ui/README.md
"""

import json
from collections.abc import Sequence

from lugos.ag_ui import (
    AguiRequestContext,
    AguiResume,
    AguiStart,
    AguiStartContext,
    agui_handler,
)
from lugos.core import (
    AbortController,
    Approved,
    AssistantMessage,
    Budget,
    ConversationExchange,
    FinishPart,
    FinishReason,
    HttpRequest,
    HttpResponse,
    Interrupted,
    JsonValue,
    ModelRequest,
    ModelStreamPart,
    SystemMessage,
    TextDeltaPart,
    TextPart,
    Tool,
    ToolCall,
    UserMessage,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase, fake_model, memory_conversation_store

Call = tuple[str, str, object]


def answer(text: str) -> list[ModelStreamPart]:
    """Return a reply that says `text`."""
    return [TextDeltaPart(delta=text), FinishPart(finish_reason=FinishReason(unified="stop"))]


class LoggedStore:
    """A store that logs each load and append, over the in-memory store of lugos.testing."""

    def __init__(self) -> None:
        """Start with an empty store and an empty log."""
        self.inner = memory_conversation_store()
        self.calls: list[Call] = []

    async def load(self, conversation_id: str, last: int) -> Sequence[ConversationExchange]:
        """Log the load, then load."""
        self.calls.append(("load", conversation_id, last))
        return await self.inner.load(conversation_id, last)

    async def append(self, conversation_id: str, exchange: ConversationExchange) -> None:
        """Log the append, then append."""
        logged = {"input": exchange.input, "output": exchange.output}
        self.calls.append(("append", conversation_id, logged))
        await self.inner.append(conversation_id, exchange)


def conversation_of(user: str, thread_id: str) -> str:
    """Encode the conversation of `user` on `thread_id` without ambiguity."""
    return json.dumps([user, thread_id], separators=(",", ":"))


def posted(
    user: str | None, thread_id: str, run_id: str, text: str, resume: JsonValue = None
) -> HttpRequest:
    """Return a request from `user` on `thread_id`, with one user message."""
    body: dict[str, JsonValue] = {
        "threadId": thread_id,
        "runId": run_id,
        "messages": [{"id": f"m-{run_id}", "role": "user", "content": text}],
    }
    if resume is not None:
        body["resume"] = resume
    headers = {"content-type": "application/json", **({} if user is None else {"x-user": user})}
    return HttpRequest(
        url="http://localhost/agents/assistant/runs",
        method="POST",
        headers=headers,
        body=json.dumps(body).encode(),
    )


def start(ctx: AguiStartContext) -> AguiStart:
    """Start as an application writes it.

    The last user message is the input, and the conversation is this user's on this thread. An
    anonymous visitor gets no history.
    """
    last = ctx.body.messages[-1].fields.get("content") if ctx.body.messages else None
    user = ctx.request.headers.get("x-user")
    return AguiStart(
        input=last if isinstance(last, str) else "",
        conversation_id=None if user is None else conversation_of(user, ctx.body.thread_id),
    )


def transcript(request: ModelRequest) -> list[str]:
    """Return the role and text of each message a model call received."""
    lines: list[str] = []
    for message in request.messages:
        if isinstance(message, SystemMessage):
            lines.append(f"system: {message.content}")
        elif isinstance(message, UserMessage | AssistantMessage):
            role = "user" if isinstance(message, UserMessage) else "assistant"
            lines.extend(f"{role}: {p.text}" for p in message.content if isinstance(p, TextPart))
    return lines


async def text_of(response: HttpResponse) -> str:
    """Read the whole body as text."""
    return b"".join([chunk async for chunk in response.body]).decode()


class KeepAConversationAcrossRunsTest(OfflineAsyncTestCase):
    """Keeping a conversation across runs."""

    async def test_conversations(self) -> None:
        """given a handler with a conversation store and a start hook that names each user's
        conversation, when the same user asks twice on a thread, then the second model call sees
        the first exchange, and another thread or an anonymous visitor starts afresh
        """
        store = LoggedStore()
        model = fake_model(
            [answer("Lyon."), answer("About 520,000."), answer("Hi."), answer("Hi.")]
        )
        serve = agui_handler(
            agent=define_agent(name="assistant", model=model, budget=Budget(max_steps=2)),
            start=start,
            conversations=store,
        )
        ada = conversation_of("ada", "thread-1")

        for request in (
            posted("ada", "thread-1", "run-1", "Where is lugos from?"),
            posted("ada", "thread-1", "run-2", "How many people live there?"),
            posted("ada", "thread-2", "run-3", "Hello"),
            posted(None, "thread-1", "run-4", "Hello"),
        ):
            response = await serve(request, AbortController().signal)
            self.assertIn('"type":"RUN_FINISHED"', await text_of(response))

        self.assertEqual(
            transcript(model.requests[1]),
            [
                "user: Where is lugos from?",
                "assistant: Lyon.",
                "user: How many people live there?",
            ],
        )
        self.assertEqual(transcript(model.requests[2]), ["user: Hello"])
        self.assertEqual(transcript(model.requests[3]), ["user: Hello"])
        # Without a conversation_id the store is never called, whatever the client's threadId.
        self.assertEqual(
            store.calls,
            [
                ("load", ada, 10),
                ("append", ada, {"input": "Where is lugos from?", "output": "Lyon."}),
                ("load", ada, 10),
                (
                    "append",
                    ada,
                    {"input": "How many people live there?", "output": "About 520,000."},
                ),
                ("load", conversation_of("ada", "thread-2"), 10),
                ("append", conversation_of("ada", "thread-2"), {"input": "Hello", "output": "Hi."}),
            ],
        )

    async def test_resume(self) -> None:
        """given a run that paused on an approval, when a resume hook passes on start's answer
        with another conversation id, then the resumed run still appends to the conversation of
        the run it resumes and to no other
        """
        store = LoggedStore()
        publish = Tool[object](
            name="publish",
            description="Publishes the draft.",
            input_schema={"type": "object"},
            effect="write",
            needs_approval=True,
            execute=lambda _input, _ctx: {"published": True},
        )
        agent = define_agent(
            name="assistant",
            model=fake_model(
                [
                    [
                        ToolCall(call_id="call-1", name="publish", input="{}"),
                        FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                    ],
                    answer("Published."),
                ]
            ),
            tools=[publish],
            budget=Budget(max_steps=4),
        )
        paused: list[Interrupted] = []

        def interrupts(events: Sequence[Interrupted], _ctx: AguiRequestContext) -> dict[str, str]:
            paused.extend(events)
            return {}

        first = agui_handler(agent=agent, start=start, conversations=store, interrupts=interrupts)
        signal = AbortController().signal
        await text_of(await first(posted("ada", "thread-1", "run-1", "Publish"), signal))
        if not paused:
            raise AssertionError("the run did not pause")
        event = paused[0]

        # A resume never takes a conversation id: the stored run carries its conversation. Here
        # start names another one, which AguiResume has no field for.
        def resume(ctx: AguiRequestContext) -> AguiResume:
            started = start(AguiStartContext(request=ctx.request, body=ctx.body, resuming=True))
            self.assertEqual(started.conversation_id, conversation_of("ada", "thread-other"))
            return AguiResume(
                context=started.context,
                resume=event.state,
                approvals={event.request.request_id: Approved()},
            )

        serve = agui_handler(
            agent=agent, start=start, conversations=store, interrupts=interrupts, resume=resume
        )
        entry: JsonValue = {"interruptId": event.request.request_id, "status": "resolved"}
        resumed = await serve(posted("ada", "thread-other", "run-2", "Publish", [entry]), signal)

        self.assertIn('"result":"Published."', await text_of(resumed))
        ada = conversation_of("ada", "thread-1")
        self.assertEqual(
            store.calls,
            [
                ("load", ada, 10),
                ("append", ada, {"input": "Publish", "output": "Published."}),
            ],
        )
        self.assertEqual(await store.inner.load(conversation_of("ada", "thread-other"), 10), [])
