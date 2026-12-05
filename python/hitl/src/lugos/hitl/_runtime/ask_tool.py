# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The `ask` tool (ADR 0007, section 4).

The model asks the user a question with an MCP form; the run interrupts, and a resume with the
user's answer runs the tool.
"""

from lugos.core import Elicitation, JsonSchema, JsonValue, Tool, ToolContext, ToolError, Unset

from .._domain.elicitation import check_elicitation, parse_elicitation

DESCRIPTION = (
    "Asks the user for information with a form and waits for the answer. `requestedSchema` is a"
    " flat object schema whose properties are each a string (optional `format`: email, uri, date"
    " or date-time), a number, an integer, a boolean, or a single- or multi-select enum. A"
    " `default` pre-fills the form the user reviews. Never ask for passwords, API keys, access"
    " tokens or payment credentials."
)

_INPUT_SCHEMA: JsonSchema = {
    "type": "object",
    "properties": {
        "mode": {"const": "form"},
        "message": {"type": "string", "description": "What to ask, shown to the user."},
        "requestedSchema": {
            "type": "object",
            "properties": {
                "$schema": {"type": "string"},
                "type": {"const": "object"},
                "properties": {"type": "object", "additionalProperties": {"type": "object"}},
                "required": {"type": "array", "items": {"type": "string"}},
            },
            "required": ["type", "properties"],
            "additionalProperties": False,
        },
    },
    "required": ["message", "requestedSchema"],
    "additionalProperties": False,
}


def _ask(input: Elicitation) -> Elicitation:
    return Elicitation(message=input.message, requested_schema=input.requested_schema)


def _execute(input: Elicitation, ctx: ToolContext) -> JsonValue | ToolError:
    answer = ctx.answer
    if isinstance(answer, Unset):
        return ToolError(code="input_invalid", message="Invalid answer: no answer")
    issues = check_elicitation(input.requested_schema, answer)
    if issues:
        return ToolError(code="input_invalid", message=f"Invalid answer: {'; '.join(issues)}")
    return {"action": "accept", "content": answer}


def ask_tool(*, name: str = "ask", description: str = DESCRIPTION) -> Tool[Elicitation]:
    """Return a tool that asks the user a question.

    Its input is MCP's form request `{ mode?: 'form', message, requestedSchema }`, checked by
    `parse_elicitation`, and a call always interrupts with that `elicitation`. Resumed with an
    accepted answer, it returns MCP's `{ action: 'accept', content }`; an answer its form refuses
    gives an `input_invalid` result. Name `ask` by default, effect `read`; the default
    description warns against asking for secrets.
    """
    return Tool(
        name=name,
        description=description,
        input_schema=_INPUT_SCHEMA,
        effect="read",
        execute=_execute,
        validate=parse_elicitation,
        elicitation=_ask,
    )
