# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Vendored task-state enums, quoted verbatim from their sources (fetched 2026-11-30, ADR 0008,
sections 7 and Sources), as the reference's `test/fixtures/task-states.ts`.

The tests read the values from the quotes as each source writes them, so a change of source is a
change of these quotes, never of the tests.
"""

import re
from dataclasses import dataclass

MCP_TASK_STATUS_SOURCES = (
    # modelcontextprotocol/ext-tasks at cc9aaac, specification/2026-07-28/tasks.md, line 114.
    '  status: "working" | "input_required" | "completed" | "cancelled" | "failed";',
    # modelcontextprotocol/ext-tasks at cc9aaac, packages/ext-tasks/schema/v2/schema.ts, 31-36.
    """export type TaskStatus =
  | "working" // The request is currently being processed
  | "input_required" // The task is waiting for input (e.g., elicitation or sampling)
  | "completed" // The request completed successfully and results are available
  | "failed" // The associated request failed due to a JSON-RPC error during execution
  | "cancelled"; // The request was cancelled before completion""",
)

A2A_REVISION = "v1.0.1 (3303592)"
A2A_LINES = "187-208"
A2A_TASK_STATE_SOURCE = """enum TaskState {
  // The task is in an unknown or indeterminate state.
  TASK_STATE_UNSPECIFIED = 0;
  // Indicates that a task has been successfully submitted and acknowledged.
  TASK_STATE_SUBMITTED = 1;
  // Indicates that a task is actively being processed by the agent.
  TASK_STATE_WORKING = 2;
  // Indicates that a task has finished successfully. This is a terminal state.
  TASK_STATE_COMPLETED = 3;
  // Indicates that a task has finished with an error. This is a terminal state.
  TASK_STATE_FAILED = 4;
  // Indicates that a task was canceled before completion. This is a terminal state.
  TASK_STATE_CANCELED = 5;
  // Indicates that the agent requires additional user input to proceed. This is an interrupted state.
  TASK_STATE_INPUT_REQUIRED = 6;
  // Indicates that the agent has decided to not perform the task.
  // This may be done during initial task creation or later once an agent
  // has determined it can't or won't proceed. This is a terminal state.
  TASK_STATE_REJECTED = 7;
  // Indicates that authentication is required to proceed. This is an interrupted state.
  TASK_STATE_AUTH_REQUIRED = 8;
}"""  # noqa: E501 (a verbatim quote)


def mcp_values(quote: str) -> list[str]:
    """Return the values an MCP source declares, in its order."""
    return re.findall(r'"([a-z_]+)"', quote)


@dataclass(frozen=True, slots=True, kw_only=True)
class A2aStates:
    """The A2A names, with the terminal and interrupted sets as the proto's comments class them."""

    names: list[str]
    terminal: list[str]
    interrupted: list[str]


def a2a_states(quote: str) -> A2aStates:
    """Read each value's comment block: "This is a terminal state." or "an interrupted state."."""
    states = A2aStates(names=[], terminal=[], interrupted=[])
    comment = ""
    for line in quote.split("\n"):
        found = re.fullmatch(r"\s*(TASK_STATE_[A-Z_]+) = \d+;", line)
        if found is None:
            comment += line
            continue
        value = found.group(1)
        states.names.append(value)
        if "This is a terminal state." in comment:
            states.terminal.append(value)
        if "This is an interrupted state." in comment:
            states.interrupted.append(value)
        comment = ""
    return states
