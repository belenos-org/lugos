// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Vendored task-state enums, quoted verbatim from their sources (fetched 2026-11-30, ADR 0008,
// sections 7 and Sources). The tests read the values from the quotes as each source writes them,
// so a change of source is a change of these quotes, never of the tests.

/** MCP Tasks extension `io.modelcontextprotocol/tasks`, `modelcontextprotocol/ext-tasks` at `cc9aaac`. */
export const mcpTaskStatusSources = [
  {
    repository: 'modelcontextprotocol/ext-tasks',
    revision: 'cc9aaac',
    path: 'specification/2026-07-28/tasks.md',
    lines: '114',
    quote: `  status: "working" | "input_required" | "completed" | "cancelled" | "failed";`,
  },
  {
    repository: 'modelcontextprotocol/ext-tasks',
    revision: 'cc9aaac',
    path: 'packages/ext-tasks/schema/v2/schema.ts',
    lines: '31-36',
    quote: `export type TaskStatus =
  | "working" // The request is currently being processed
  | "input_required" // The task is waiting for input (e.g., elicitation or sampling)
  | "completed" // The request completed successfully and results are available
  | "failed" // The associated request failed due to a JSON-RPC error during execution
  | "cancelled"; // The request was cancelled before completion`,
  },
] as const

/** A2A `TaskState`, `a2aproject/A2A` at tag `v1.0.1` (commit `3303592`). */
export const a2aTaskStateSource = {
  repository: 'a2aproject/A2A',
  revision: 'v1.0.1 (3303592)',
  path: 'specification/a2a.proto',
  lines: '187-208',
  quote: `enum TaskState {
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
}`,
} as const

/** The values an MCP source declares, in its order. */
export function mcpValues(quote: string): string[] {
  return [...quote.matchAll(/"([a-z_]+)"/g)].map((match) => match[1] ?? '')
}

/**
 * The A2A names, with the terminal and interrupted sets as the proto's comments class them: each
 * value's comment block says "This is a terminal state." or "This is an interrupted state.".
 */
export function a2aStates(quote: string): {
  names: string[]
  terminal: string[]
  interrupted: string[]
} {
  const names: string[] = []
  const terminal: string[] = []
  const interrupted: string[] = []
  let comment = ''
  for (const line of quote.split('\n')) {
    const value = /^\s*(TASK_STATE_[A-Z_]+) = \d+;$/.exec(line)?.[1]
    if (value === undefined) {
      comment += line
      continue
    }
    names.push(value)
    if (comment.includes('This is a terminal state.')) terminal.push(value)
    if (comment.includes('This is an interrupted state.')) interrupted.push(value)
    comment = ''
  }
  return { names, terminal, interrupted }
}
