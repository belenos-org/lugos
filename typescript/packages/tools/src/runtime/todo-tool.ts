// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// todoTool (ADR 0016, section 10): an opt-in planning tool whose list lives only in its tool
// results, and a middleware that denies parallel calls, whose order would be ambiguous.
import type { Decision, Middleware, Tool } from '@lugos/core'
import type { ToolValidator } from '../domain/schema.ts'
import { readTodos, TODOS_SCHEMA, type Todo } from '../domain/todos.ts'

const GUIDANCE = [
  'Write your plan as a todo list and keep it up to date as you work.',
  'Send the whole list each time: it replaces the previous one.',
  'Each item has a content and a status: pending, in_progress or completed.',
  'Keep one item in_progress at a time, and mark an item completed as soon as it is done.',
  'Call this tool at most once per reply.',
].join(' ')

const PROCEED: Decision = { kind: 'proceed' }

/**
 * Returns the todo tool, `effect: 'read'` and idempotent, named `write_todos` by default, and the
 * middleware that denies every call to it when one reply holds more than one. The tool keeps no
 * state: its result is the validated list, so the list survives an interrupt, a resume and a
 * recovery with the transcript, and it never reaches the system role.
 */
export function todoTool(options: { readonly name?: string; readonly description?: string } = {}): {
  readonly tool: Tool
  readonly middleware: Middleware
} {
  const { name = 'write_todos', description = GUIDANCE } = options
  const validate: ToolValidator<{ readonly todos: readonly Todo[] }> = {
    '~standard': {
      version: 1,
      vendor: 'lugos',
      validate(value) {
        const todos = readTodos(value)
        return typeof todos === 'string' ? { issues: [{ message: todos }] } : { value: { todos } }
      },
    },
  }
  const tool: Tool<{ readonly todos: readonly Todo[] }> = {
    name,
    description,
    inputSchema: TODOS_SCHEMA,
    validate,
    effect: 'read',
    idempotent: true,
    execute: ({ todos }) => todos,
  }
  const middleware: Middleware = {
    beforeTool(ctx, call) {
      if (call.name !== name) return PROCEED
      const reply = ctx.messages.findLast((message) => message.role === 'assistant')
      const parts = reply?.content ?? []
      const count = parts.filter((part) => part.type === 'tool-call' && part.name === name).length
      if (count < 2) return PROCEED
      return {
        kind: 'deny',
        reason: `${name} was called ${count} times in one reply: call it once`,
      }
    },
  }
  return { tool, middleware }
}
