// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The rounds of an input-required tool call (ADR 0010, section 4): each server question becomes
// a returned ask, and its answers, gathered in the ask's carry, go back with the retry.
import {
  type Elicitation,
  type JsonValue,
  type ToolElicitation,
  type ToolError,
  toolElicitation,
  toolError,
} from '@lugos/core'
import { checkElicitation, parseElicitation } from '@lugos/hitl'
import { failed, isJsonSchema, isObject } from './tools.ts'

/** A server question: its key in the server's `inputRequests`, and its form. */
type Question = Elicitation & { readonly key: string }

/**
 * What a returned ask carries to the call's next run, kept in the run state as JSON. The first
 * `pending` question is the one being asked; `round` counts the server's input-required results.
 */
type Carry = {
  readonly requestState?: string
  readonly pending: readonly [Question, ...Question[]]
  readonly collected: { readonly [key: string]: JsonValue }
  readonly round: number
}

/** What a `tools/call` sends: the answers and the state of the server's latest result, if any. */
export type Send = {
  readonly round: number
  readonly inputResponses?: { readonly [key: string]: { action: 'accept'; content: JsonValue } }
  readonly requestState?: string
}

/** The next `tools/call` to send, or the call's end: an ask, or an error for the model. */
export type Step =
  | { readonly kind: 'send'; readonly send: Send }
  | { readonly kind: 'done'; readonly value: ToolElicitation | ToolError }

const done = (value: ToolElicitation | ToolError): Step => ({ kind: 'done', value })

const ask = ({ message, requestedSchema }: Question, carry: Carry): Step =>
  done(toolElicitation({ message, requestedSchema }, carry))

function questionOf(value: JsonValue): Question | undefined {
  if (!isJsonSchema(value)) return undefined
  const { key, message, requestedSchema } = value
  if (typeof key !== 'string' || typeof message !== 'string') return undefined
  return isJsonSchema(requestedSchema) ? { key, message, requestedSchema } : undefined
}

function carryOf(value: JsonValue): Carry | undefined {
  if (!isJsonSchema(value)) return undefined
  const { requestState, pending, collected, round } = value
  const questions = Array.isArray(pending) ? pending.map(questionOf) : []
  const [first, ...others] = questions.flatMap((question) => (question ? [question] : []))
  if (typeof round !== 'number' || !isJsonSchema(collected) || first === undefined) return undefined
  if (others.length + 1 < questions.length) return undefined
  if (requestState !== undefined && typeof requestState !== 'string') return undefined
  const state = requestState === undefined ? {} : { requestState }
  return { ...state, pending: [first, ...others], collected, round }
}

/**
 * Where a call starts: a first `tools/call`, or, when it runs again with the user's `answer`,
 * the next question of the same result, or the retry with every answer, checked again first.
 */
export function startOf(carried: JsonValue | undefined, answer: JsonValue | undefined): Step {
  if (carried === undefined) return { kind: 'send', send: { round: 0 } }
  const carry = carryOf(carried)
  if (carry === undefined) return done(failed('the MCP call’s carry is not one lugos wrote'))
  const [asked, next, ...rest] = carry.pending
  const issues = checkElicitation(asked.requestedSchema, answer)
  if (!isJsonSchema(answer) || issues.length > 0) {
    return done(
      toolError('input_invalid', `the answer does not fit the form: ${issues.join('; ')}`),
    )
  }
  const collected = { ...carry.collected, [asked.key]: answer }
  if (next !== undefined) return ask(next, { ...carry, pending: [next, ...rest], collected })
  const inputResponses = Object.fromEntries(
    Object.entries(collected).map(([key, content]) => [
      key,
      { action: 'accept' as const, content },
    ]),
  )
  const { requestState, round } = carry
  return {
    kind: 'send',
    send: { round, inputResponses, ...(requestState !== undefined && { requestState }) },
  }
}

/** A server request as a form question, or why lugos does not answer it. */
function questionFrom(key: string, request: unknown): Question | string {
  const { method, params }: Readonly<Record<string, unknown>> = isObject(request) ? request : {}
  if (method !== 'elicitation/create' || !isObject(params)) {
    return `the MCP server asked for ${String(method)} (${key}), which lugos does not answer`
  }
  const { mode, message, requestedSchema } = params
  const parsed = parseElicitation({ ...(mode !== undefined && { mode }), message, requestedSchema })
  if ('issues' in parsed) return `the MCP server's form is invalid: ${parsed.issues.join('; ')}`
  return { key, ...parsed.value }
}

/**
 * What follows the server's input-required result in round `round`: an immediate retry when it
 * asks nothing, else an ask for its first question in key order; past `maxRounds`, an error.
 */
export function nextOf(
  result: {
    readonly inputRequests?: Readonly<Record<string, unknown>> | undefined
    readonly requestState?: string | undefined
  },
  round: number,
  maxRounds: number,
): Step {
  const { inputRequests = {}, requestState } = result
  const state = requestState === undefined ? {} : { requestState }
  if (round + 1 > maxRounds) {
    return done(failed(`the MCP server asked for input more than ${maxRounds} times`))
  }
  const questions: Question[] = []
  for (const key of Object.keys(inputRequests).sort()) {
    const question = questionFrom(key, inputRequests[key])
    if (typeof question === 'string') return done(failed(question))
    questions.push(question)
  }
  const [first, ...others] = questions
  if (first === undefined) return { kind: 'send', send: { round: round + 1, ...state } }
  return ask(first, { ...state, pending: [first, ...others], collected: {}, round: round + 1 })
}
