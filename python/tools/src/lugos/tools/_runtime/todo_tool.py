# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""todo_tool (ADR 0016, section 10): an opt-in planning tool and its middleware.

The list lives only in the tool's results; the middleware denies parallel calls, whose order would
be ambiguous.
"""

from lugos.core import (
    AssistantMessage,
    Decision,
    Deny,
    Invalid,
    Issue,
    JsonValue,
    Middleware,
    Proceed,
    StepContext,
    Tool,
    ToolCall,
    ToolContext,
    Valid,
)

from .._domain.todos import TODOS_SCHEMA, read_todos

GUIDANCE = " ".join(
    (
        "Write your plan as a todo list and keep it up to date as you work.",
        "Send the whole list each time: it replaces the previous one.",
        "Each item has a content and a status: pending, in_progress or completed.",
        "Keep one item in_progress at a time, and mark an item completed as soon as it is done.",
        "Call this tool at most once per reply.",
    )
)


def _validate(value: JsonValue) -> Valid[list[JsonValue]] | Invalid:
    todos = read_todos(value)
    return Invalid(issues=(Issue(message=todos),)) if isinstance(todos, str) else Valid(value=todos)


def _execute(todos: list[JsonValue], _ctx: ToolContext) -> list[JsonValue]:
    return todos


def todo_tool(
    *, name: str = "write_todos", description: str = GUIDANCE
) -> tuple[Tool[list[JsonValue]], Middleware]:
    """Return the todo tool and the middleware that denies parallel calls to it.

    The tool is `read` and idempotent, named `write_todos` by default; the middleware denies every
    call to it when one reply holds more than one.
    The tool keeps no state: its result is the validated list, so the list survives an interrupt,
    a resume and a recovery with the transcript, and it never reaches the system role.
    """
    tool = Tool(
        name=name,
        description=description,
        input_schema=TODOS_SCHEMA,
        validate=_validate,
        effect="read",
        idempotent=True,
        execute=_execute,
    )

    def before_tool(ctx: StepContext, call: ToolCall) -> Decision:
        if call.name != name:
            return Proceed()
        replies = [each for each in ctx.messages if isinstance(each, AssistantMessage)]
        parts = replies[-1].content if replies else ()
        count = sum(1 for part in parts if isinstance(part, ToolCall) and part.name == name)
        if count < 2:
            return Proceed()
        return Deny(reason=f"{name} was called {count} times in one reply: call it once")

    return tool, Middleware(before_tool=before_tool)
