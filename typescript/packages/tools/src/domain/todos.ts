// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The todo list (ADR 0016, section 10): its JSON Schema and its validation. The list is the whole
// plan at each call; a content is non-empty, a status one of three.
import type { JsonSchema } from '@lugos/core'

const STATUSES = ['pending', 'in_progress', 'completed'] as const

/** One item of a todo list. */
export type Todo = { readonly content: string; readonly status: (typeof STATUSES)[number] }

/** The input the model sees: the whole list. */
export const TODOS_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    todos: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          content: { type: 'string', minLength: 1 },
          status: { type: 'string', enum: [...STATUSES] },
        },
        required: ['content', 'status'],
        additionalProperties: false,
      },
    },
  },
  required: ['todos'],
  additionalProperties: false,
}

/** A non-null, non-array object. */
export function isRecord(value: unknown): value is { readonly [key: string]: unknown } {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The validated list, or why the input is not one. */
export function readTodos(input: unknown): readonly Todo[] | string {
  if (!isRecord(input) || !Array.isArray(input.todos)) {
    return 'the input must be an object with a todos array'
  }
  const todos: Todo[] = []
  for (const [at, item] of input.todos.entries()) {
    if (!isRecord(item) || typeof item.content !== 'string' || item.content.trim() === '') {
      return `todos[${at}] needs a non-empty content`
    }
    const status = STATUSES.find((each) => each === item.status)
    if (status === undefined) {
      return `todos[${at}].status must be pending, in_progress or completed, not ${JSON.stringify(item.status)}`
    }
    todos.push({ content: item.content, status })
  }
  return todos
}
