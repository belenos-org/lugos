// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Vendored task-state enums, quoted verbatim from their sources (fetched 2026-11-30, ADR 0008,
//! sections 7 and Sources), as the reference's `test/fixtures/task-states.ts`. The tests read the
//! values from the quotes as each source writes them.
#![allow(dead_code)]

/// MCP Tasks extension `io.modelcontextprotocol/tasks`, `modelcontextprotocol/ext-tasks` at
/// `cc9aaac`: `specification/2026-07-28/tasks.md` line 114, then
/// `packages/ext-tasks/schema/v2/schema.ts` lines 31 to 36.
pub const MCP_TASK_STATUS_SOURCES: [&str; 2] = [
    r#"  status: "working" | "input_required" | "completed" | "cancelled" | "failed";"#,
    r#"export type TaskStatus =
  | "working" // The request is currently being processed
  | "input_required" // The task is waiting for input (e.g., elicitation or sampling)
  | "completed" // The request completed successfully and results are available
  | "failed" // The associated request failed due to a JSON-RPC error during execution
  | "cancelled"; // The request was cancelled before completion"#,
];

/// A2A `TaskState`, `a2aproject/A2A` at tag `v1.0.1` (commit `3303592`),
/// `specification/a2a.proto` lines 187 to 208.
pub const A2A_TASK_STATE_SOURCE: &str = "enum TaskState {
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
}";

/// The values an MCP source declares, in its order: each double-quoted lower-case word.
pub fn mcp_values(quote: &str) -> Vec<String> {
    quote
        .split('"')
        .skip(1)
        .step_by(2)
        .filter(|word| !word.is_empty() && word.chars().all(|c| c.is_ascii_lowercase() || c == '_'))
        .map(str::to_owned)
        .collect()
}

/// The A2A names, with the terminal and interrupted sets as the proto's comments class them.
pub fn a2a_states(quote: &str) -> (Vec<String>, Vec<String>, Vec<String>) {
    let (mut names, mut terminal, mut interrupted) = (Vec::new(), Vec::new(), Vec::new());
    let mut comment = String::new();
    for line in quote.lines() {
        let trimmed = line.trim();
        let value = trimmed
            .strip_suffix(';')
            .and_then(|rest| rest.split_once(" = "))
            .filter(|(name, number)| {
                name.starts_with("TASK_STATE_") && number.chars().all(|c| c.is_ascii_digit())
            })
            .map(|(name, _)| name.to_owned());
        let Some(value) = value else {
            comment.push_str(line);
            continue;
        };
        if comment.contains("This is a terminal state.") {
            terminal.push(value.clone());
        }
        if comment.contains("This is an interrupted state.") {
            interrupted.push(value.clone());
        }
        names.push(value);
        comment.clear();
    }
    (names, terminal, interrupted)
}
