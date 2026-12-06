// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The wire fixtures (ADR 0018, sections 3 and 4): canonical JSON values of every type that crosses
// a boundary, which each implementation parses into its own type and writes back unchanged. The
// events come from runs of the reference through `@lugos/core`, the cassettes are files the
// reference recorded; the other values are typed with the reference's own types, so that a shape
// the reference does not accept does not compile. The absent-or-`null` scan reads the committed
// `api/*.d.ts` snapshots with the token lexer and checks the list of section 3.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  type AgentEvent,
  type ApprovalAnswer,
  type ApprovalRecord,
  type ApprovalRequest,
  type AssistantMessage,
  defineAgent,
  type JournalEntry,
  type Message,
  type ModelPort,
  type ModelStreamPart,
  type RunEnd,
  type RunRecord,
  type SerializableError,
  type SerializedRunState,
  type Tool,
  type ToolCall,
  type ToolResult,
  toolError,
  type Usage,
} from '@lugos/core'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import { layoutOf, type Root } from '../lib/layout.ts'
import { type SpannedToken, tokenizeWithSpans } from '../lib/lexer.ts'
import { canonicalize } from './canonical.ts'

export type WireCase = { readonly name: string; readonly json: string }
export type WireFile = { readonly source: string; readonly cases: readonly WireCase[] }

/**
 * The fields where the reference tells an absent value from `null` on the wire (ADR 0018, section
 * 3), as the scan names them: `Type[discriminant].field` for a union member, `a.b` for a field of
 * an optional object.
 */
export const ABSENT_OR_NULL: readonly string[] = [
  'AgentEvent[run.finished].output',
  'ApprovalAnswer[approved].content',
  'ApprovalAnswer[approved].input',
  'ApprovalRecord.content',
  'ApprovalRecord.editedInput',
  'ApprovalRecord.input',
  'ApprovalRequest.carry',
  'RunEnd.output',
  'SerializedRunState.endOutput.value',
]

/**
 * The wire types the scan reads, by snapshot, each with a wire fixture below. `ToolOutcome` is read
 * only through the members a journal entry holds (`Extract<ToolOutcome, …>`).
 */
export const WIRE_TYPES: Readonly<Record<string, readonly string[]>> = {
  'core.d.ts': [
    'AgentEvent',
    'ApprovalAnswer',
    'ApprovalRecord',
    'ApprovalRequest',
    'AssistantMessage',
    'ConversationExchange',
    'Decision',
    'Elicitation',
    'FinishReason',
    'JournalEntry',
    'ModelStreamPart',
    'ProviderDataPart',
    'RunEnd',
    'RunRecord',
    'SerializableError',
    'SerializedRunState',
    'SystemMessage',
    'TextPart',
    'ToolCall',
    'ToolCallPart',
    'ToolMessage',
    'ToolOutcome[returned,coded,threw]',
    'ToolResult',
    'ToolResultPart',
    'Usage',
    'UserMessage',
  ],
  'testing.d.ts': ['Cassette', 'CassetteBody', 'CassetteFormField'],
}

const isPunctuator = (token: SpannedToken | undefined, value: string) =>
  token?.kind === 'punctuator' && token.value === value
const OPEN = new Set(['(', '[', '{', '<', '${'])
const CLOSE = new Set([')', ']', '}', '>'])
const JSON_TYPES = new Set(['JsonValue', 'unknown'])

/** The index of the first `stop` punctuator at depth 0 from `from`, or `to`. */
function findAtDepth(tokens: readonly SpannedToken[], from: number, to: number, stop: string) {
  let depth = 0
  for (let index = from; index < to; index += 1) {
    const token = tokens[index]
    if (token?.kind !== 'punctuator') continue
    if (depth === 0 && token.value === stop) return index
    if (OPEN.has(token.value)) depth += 1
    else if (CLOSE.has(token.value)) depth -= 1
    else if (token.value === '=>') continue
  }
  return to
}

/** The fields typed `JsonValue` or `unknown` that may be absent, in one object type literal. */
function scanObject(
  tokens: readonly SpannedToken[],
  open: number,
  close: number,
  path: string,
  optionalAbove: boolean,
  found: string[],
) {
  let at = open + 1
  while (at < close) {
    let end = findAtDepth(tokens, at, close, ';')
    if (end === close) end = findAtDepth(tokens, at, close, ',')
    let key = at
    if (tokens[key]?.value === 'readonly' && tokens[key + 1]?.kind !== 'punctuator') key += 1
    const name = tokens[key]
    const optional = isPunctuator(tokens[key + 1], '?')
    const colon = optional ? key + 2 : key + 1
    if (
      (name?.kind === 'identifier' || name?.kind === 'string') &&
      isPunctuator(tokens[colon], ':')
    ) {
      const type = tokens.slice(colon + 1, end)
      const field = `${path}.${name.value}`
      const single = type.length === 1 ? type[0] : undefined
      if (
        single?.kind === 'identifier' &&
        JSON_TYPES.has(single.value) &&
        (optional || optionalAbove)
      ) {
        found.push(field)
      } else if (isPunctuator(type[0], '{')) {
        scanObject(tokens, colon + 1, colon + type.length, field, optional || optionalAbove, found)
      }
    }
    at = end + 1
  }
}

/** The discriminant of an object type literal: its first property typed by one string literal. */
function discriminant(tokens: readonly SpannedToken[], open: number, close: number) {
  for (let index = open + 1; index + 3 < close; index += 1) {
    if (
      tokens[index]?.kind === 'identifier' &&
      isPunctuator(tokens[index + 1], ':') &&
      tokens[index + 2]?.kind === 'string' &&
      (isPunctuator(tokens[index + 3], ';') || isPunctuator(tokens[index + 3], '}'))
    ) {
      return tokens[index + 2]?.value
    }
  }
  return undefined
}

/**
 * The optional fields typed `JsonValue` or `unknown` of the named wire types in one `.d.ts`
 * snapshot, object type literals inside unions and intersections included. A name may restrict
 * the union members read: `ToolOutcome[returned,coded,threw]`.
 */
export function scanAbsentOrNull(snapshot: string, wireTypes: readonly string[]): string[] {
  const tokens = tokenizeWithSpans(snapshot)
  const found: string[] = []
  for (const spec of wireTypes) {
    const [name = '', members] = spec.split(/[[\]]/)
    const only = members ? new Set(members.split(',')) : undefined
    const at = tokens.findIndex(
      (token, index) => token.value === name && tokens[index - 1]?.value === 'type',
    )
    // A generic type's parameters, `<State = …, Ask = …>`, sit between its name and its `=`.
    const equals = isPunctuator(tokens[at + 1], '<')
      ? findAtDepth(tokens, at + 2, tokens.length, '>') + 1
      : at + 1
    if (at === -1 || !isPunctuator(tokens[equals], '=')) {
      throw new Error(`wire types: ${name} is not declared in the snapshot`)
    }
    const end = findAtDepth(tokens, equals + 1, tokens.length, ';')
    for (let index = equals + 1; index < end; index += 1) {
      if (!isPunctuator(tokens[index], '{')) continue
      const close = findAtDepth(tokens, index + 1, end, '}')
      const tag = discriminant(tokens, index, close)
      if (only === undefined || (tag !== undefined && only.has(tag))) {
        scanObject(tokens, index, close, tag === undefined ? name : `${name}[${tag}]`, false, found)
      }
      index = close
    }
  }
  return found.sort()
}

/**
 * Fails unless the scan of the snapshots finds exactly the list of section 3: by default the wave-1
 * wire types and `ABSENT_OR_NULL`, or the given ones (the wave-2 types of `wave2/index.ts`).
 */
export function checkAbsentOrNull(
  snapshots: Readonly<Record<string, string>>,
  wireTypes: Readonly<Record<string, readonly string[]>> = WIRE_TYPES,
  list: readonly string[] = ABSENT_OR_NULL,
): void {
  const found = Object.entries(wireTypes)
    .flatMap(([file, types]) => scanAbsentOrNull(snapshots[file] ?? '', types))
    .sort()
  const missing = found.filter((field) => !list.includes(field))
  const extra = list.filter((field) => !found.includes(field))
  if (missing.length > 0 || extra.length > 0) {
    throw new Error(
      `wire types: the absent-or-null list of ADR 0018 section 3 differs from the snapshots: ${[
        ...missing.map((field) => `${field} is missing from the list`),
        ...extra.map((field) => `${field} is listed but not found`),
      ].join('; ')}`,
    )
  }
}

const json = (name: string, value: unknown): WireCase => ({ name, json: canonicalize(value) })

/** The events of one run of the reference. */
async function runEvents(
  model: ModelPort,
  tools: readonly Tool[],
  options: { middleware?: Parameters<typeof defineAgent>[0]['middleware'] } = {},
): Promise<AgentEvent[]> {
  const agent = defineAgent({
    name: 'wire',
    instructions: 'Answer with the tools.',
    model,
    tools,
    budget: { maxSteps: 4 },
    clock: fixedClock(Date.UTC(2026, 0, 1), 1000),
    ids: sequentialIds('id-'),
    ...(options.middleware ? { middleware: options.middleware } : {}),
  })
  const events: AgentEvent[] = []
  for await (const event of agent.run('What is the status of order A-1?')) events.push(event)
  return events
}

const lookup: Tool = {
  name: 'lookup',
  description: 'Looks an order up.',
  inputSchema: { type: 'object', properties: { id: { type: 'string' } } },
  effect: 'read',
  execute: () => ({ status: 'shipped', items: [1, 2.5, null] }),
}
const failing: Tool = {
  ...lookup,
  name: 'failing',
  execute: () => toolError('tool_failed', 'no such order'),
}
const refund: Tool = {
  ...lookup,
  name: 'refund',
  description: 'Refunds an order.',
  effect: 'write',
  needsApproval: true,
  execute: () => ({ refunded: true }),
}
const callTurn = (name: string, input: string): ModelStreamPart[] => [
  { type: 'tool-call', callId: `call-${name}`, name, input },
  {
    type: 'finish',
    finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
    usage: { inputTokens: 40, outputTokens: 9 },
  },
]
const textTurn: ModelStreamPart[] = [
  { type: 'text-delta', delta: 'Shipped, ' },
  { type: 'text-delta', delta: 'arriving Thursday.' },
  {
    type: 'finish',
    finishReason: { unified: 'stop' },
    usage: { inputTokens: 80, outputTokens: 7, cachedInputTokens: 32, reasoningTokens: 3 },
  },
]

/** One event of each type, from runs of the reference; `object.delta`, which the core never emits, typed. */
async function eventCases(): Promise<{ cases: WireCase[]; state: SerializedRunState }> {
  const answered = await runEvents(
    fakeModel([callTurn('lookup', '{"id":"A-1"}'), callTurn('failing', '{"id":"B"}'), textTurn]),
    [lookup, failing],
  )
  const interrupted = await runEvents(fakeModel([callTurn('refund', '{"id":"A-1"}')]), [refund])
  const decided = await runEvents(
    fakeModel([callTurn('lookup', '{"id":"A-1"}'), textTurn]),
    [lookup],
    {
      middleware: [{ beforeTool: () => ({ kind: 'deny', reason: 'not on Sundays' }) }],
    },
  )
  const failed = await runEvents(
    fakeModel([[{ type: 'error', error: new Error('upstream unavailable'), requestSent: true }]]),
    [],
  )
  const all = [...answered, ...interrupted, ...decided, ...failed]
  const objectDelta: AgentEvent = {
    type: 'object.delta',
    messageId: 'id-9',
    partial: { status: 'ship', items: [1] },
  }
  const cases: WireCase[] = []
  const seen = new Set<string>()
  for (const event of [...all, objectDelta]) {
    const key = event.type === 'tool.result' ? `${event.type} ${event.result.kind}` : event.type
    if (seen.has(key)) continue
    seen.add(key)
    cases.push(json(key, event))
  }
  const end = answered.at(-1)
  const interrupt = interrupted.find((event) => event.type === 'interrupt')
  if (end?.type !== 'run.finished' || interrupt?.type !== 'interrupt') {
    throw new Error('wire: the reference runs did not end as the scenarios expect')
  }
  cases.push(json('run.finished.output: present', end))
  cases.push(json('run.finished.output: null', { ...end, output: null }))
  cases.push(json('run.finished.output: absent', interrupted.at(-1)))
  return { cases, state: interrupt.state }
}

const usage = (value: Usage) => value
const call: ToolCall = { callId: 'call-1', name: 'lookup', input: '{"id":"A-1"}' }
/** The tool result of `call`, without its `input`: a `ToolResult` has none. */
const answer = { callId: call.callId, name: call.name }

function messageCases(): WireCase[] {
  const assistant: AssistantMessage = {
    role: 'assistant',
    content: [
      { type: 'provider-data', source: 'responses', data: { id: 'rs_1', encrypted: 'e30=' } },
      { type: 'text', text: 'Let me check.' },
      { type: 'tool-call', ...call },
    ],
  }
  const messages: Message[] = [
    { role: 'system', content: 'Answer with the tools.' },
    { role: 'user', content: [{ type: 'text', text: 'What is the status of order A-1?' }] },
    assistant,
    {
      role: 'tool',
      content: [
        { type: 'tool-result', callId: 'call-1', name: 'lookup', kind: 'value', output: { s: 1 } },
      ],
    },
  ]
  return [
    ...messages.map((message) => json(`${message.role} message`, message)),
    json('text part', { type: 'text', text: 'Hi' }),
    json('tool-call part', { type: 'tool-call', ...call }),
    json('tool-result part', { type: 'tool-result', ...answer, kind: 'error', output: null }),
    json('provider-data part', assistant.content[0]),
  ]
}

function streamPartCases(): WireCase[] {
  const parts: [string, ModelStreamPart][] = [
    ['provider-data', { type: 'provider-data', source: 'messages', data: [{ thinking: 'x' }] }],
    ['text-delta', { type: 'text-delta', delta: 'Hel' }],
    ['tool-call', { type: 'tool-call', callId: 'c1', name: 'lookup', input: '{"id":' }],
    ['finish without usage', { type: 'finish', finishReason: { unified: 'length' } }],
    [
      'finish with usage',
      {
        type: 'finish',
        finishReason: { unified: 'stop', raw: 'end_turn' },
        usage: { inputTokens: 10, cacheWriteInputTokens: 4 },
      },
    ],
    ['error', { type: 'error', error: { name: 'LugosError', message: 'x', code: 'rate_limited' } }],
    ['error, request sent', { type: 'error', error: 'refused', requestSent: false }],
  ]
  return parts.map(([name, part]) => json(name, part))
}

function toolResultCases(): WireCase[] {
  const results: ToolResult[] = [
    { ...answer, kind: 'value', output: { status: 'shipped', count: 2, ratio: 0.5 } },
    { ...answer, kind: 'error', output: { code: 'tool_failed', message: 'no such order' } },
    { ...answer, kind: 'denied', output: { code: 'denied', message: 'not on Sundays' } },
  ]
  return results.map((result) => json(result.kind, result))
}

const errors: [string, SerializableError][] = [
  ['with a code', { name: 'LugosError', message: 'the model call failed', code: 'model_failed' }],
  ['without a code', { name: 'TypeError', message: 'x is not a function' }],
]

function stateCases(state: SerializedRunState): WireCase[] {
  const minimal: SerializedRunState = {
    version: 1,
    runId: state.runId,
    agent: state.agent,
    messages: state.messages,
    step: state.step,
    usage: state.usage,
    pendingToolCalls: state.pendingToolCalls,
    toolResults: state.toolResults,
    approvals: state.approvals,
  }
  const full: SerializedRunState = {
    ...minimal,
    endOutput: { value: { done: true } },
    conversation: { id: 'conv-1', input: 'What is the status of order A-1?' },
    saved: { point: 'reply' },
  }
  return [
    json('an interrupt state, as the reference wrote it', state),
    json('every optional field absent', minimal),
    json('every optional field present', full),
    json('endOutput.value: present', { ...minimal, endOutput: { value: 'done' } }),
    json('endOutput.value: null', { ...minimal, endOutput: { value: null } }),
    json('endOutput.value: absent', minimal),
  ]
}

const journal: [string, JournalEntry][] = [
  ['begun, outcome unknown', { key: 'run-1:1:0' }],
  ['attempt of an approved unknown outcome', { key: 'run-1:1:0', attempt: 'id-7' }],
  ['returned', { key: 'run-1:1:0', outcome: { type: 'returned', value: { ok: true } } }],
  [
    'returned, with usage',
    {
      key: 'run-1:1:1',
      outcome: { type: 'returned', value: null, usage: { inputTokens: 3, outputTokens: 1 } },
    },
  ],
  [
    'coded',
    { key: 'run-1:1:0', outcome: { type: 'coded', code: 'tool_timeout', message: 'late' } },
  ],
  [
    'threw',
    { key: 'run-1:1:0', outcome: { type: 'threw', error: { name: 'Error', message: 'boom' } } },
  ],
]

function recordCases(state: SerializedRunState): WireCase[] {
  const base: RunRecord = { runId: state.runId, state, status: 'running', version: 1, journal: [] }
  const ends: [string, RunEnd][] = [
    ['ended with end', { stopReason: 'end', output: 'Shipped.' }],
    ['ended, output null', { stopReason: 'end', output: null }],
    ['ended, output absent', { stopReason: 'max_steps' }],
    ['ended with an error', { error: errors[0]?.[1] ?? { name: 'Error', message: 'x' } }],
  ]
  return [
    json('running, with a lease and a journal', {
      ...base,
      lease: { owner: 'worker-1', expiresAt: 1767225660000 },
      journal: journal.map(([, entry]) => entry).slice(0, 3),
    }),
    json('interrupted', { ...base, status: 'interrupted', version: 2 }),
    ...ends.map(([name, end]) => json(name, { ...base, status: 'ended', end, version: 3 })),
    json('RunEnd.output: present', { stopReason: 'end', output: { total: 3 } }),
    json('RunEnd.output: null', { stopReason: 'end', output: null }),
    json('RunEnd.output: absent', { stopReason: 'end' }),
  ]
}

function approvalCases(): WireCase[] {
  const request: ApprovalRequest = {
    requestId: 'id-3',
    reason: 'refund needs approval',
    call: { callId: 'call-refund', name: 'refund', input: '{"id":"A-1"}' },
    effect: 'write',
  }
  const elicitation: ApprovalRequest = {
    requestId: 'id-4',
    reason: 'the tool asks the user',
    call,
    effect: 'read',
    elicitation: { message: 'Which address?', requestedSchema: { type: 'object' } },
    carry: { page: 2 },
  }
  const pending: ApprovalRecord = {
    requestId: 'id-3',
    runId: 'id-1',
    assignees: [],
    createdAt: 1767225600000,
    expiresAt: 1767229200000,
    status: 'pending',
    version: 0,
  }
  const answered: ApprovalRecord = {
    ...pending,
    callId: 'call-refund',
    toolName: 'refund',
    input: { id: 'A-1' },
    effect: 'write',
    assignees: ['ops'],
    status: 'edited',
    answeredBy: 'ana',
    answeredAt: 1767225700000,
    reason: 'partial refund',
    requestReason: 'refund needs approval',
    editedInput: { id: 'A-1', amount: 5 },
    elicitation: { message: 'Amount?', requestedSchema: { type: 'object' } },
    content: { amount: 5 },
    action: 'accept',
    outcomeUnknown: { key: 'id-1:1:0' },
    version: 1,
  }
  const answers: [string, ApprovalAnswer][] = [
    ['approved', { answer: 'approved' }],
    ['denied, with a reason and an action', { answer: 'denied', reason: 'no', action: 'decline' }],
  ]
  const presence = <T extends object>(type: string, field: string, value: T, present: unknown) => [
    json(`${type}.${field}: present`, { ...value, [field]: present }),
    json(`${type}.${field}: null`, { ...value, [field]: null }),
    json(`${type}.${field}: absent`, value),
  ]
  return [
    json('ApprovalRequest: a write tool call', request),
    json('ApprovalRequest: an elicitation with its carry', elicitation),
    json('ApprovalRequest: an unknown outcome', {
      ...request,
      outcomeUnknown: { key: 'id-1:1:0' },
    }),
    ...presence('ApprovalRequest', 'carry', request, { cursor: 'a' }),
    json('ApprovalRecord: pending, every optional field absent', pending),
    json('ApprovalRecord: answered, every optional field present', answered),
    ...presence('ApprovalRecord', 'input', pending, { id: 'A-1' }),
    ...presence('ApprovalRecord', 'editedInput', pending, [1, 2]),
    ...presence('ApprovalRecord', 'content', pending, 'yes'),
    ...answers.map(([name, answer]) => json(`ApprovalAnswer: ${name}`, answer)),
    ...presence('ApprovalAnswer', 'input', { answer: 'approved' }, { id: 'A-2' }),
    ...presence('ApprovalAnswer', 'content', { answer: 'approved' }, { address: 'Paris' }),
  ]
}

/** Every wire fixture, by file name under `conformance/fixtures/wire/`. */
export async function wireFixtures(at: Root): Promise<Map<string, WireFile>> {
  const root = layoutOf(at).typescript
  const { cases: events, state } = await eventCases()
  const cassette = async (path: string) =>
    JSON.parse(await readFile(join(root, 'packages/provider-http/test/cassettes', path), 'utf8'))
  const files = new Map<string, WireFile>([
    ['agent-event.json', { source: 'api/core.d.ts AgentEvent', cases: events }],
    ['message.json', { source: 'api/core.d.ts Message and its parts', cases: messageCases() }],
    [
      'model-stream-part.json',
      { source: 'api/core.d.ts ModelStreamPart', cases: streamPartCases() },
    ],
    ['tool-call.json', { source: 'api/core.d.ts ToolCall', cases: [json('a tool call', call)] }],
    ['tool-result.json', { source: 'api/core.d.ts ToolResult', cases: toolResultCases() }],
    [
      'usage.json',
      {
        source: 'api/core.d.ts Usage',
        cases: [
          json('without details', usage({ inputTokens: 12, outputTokens: 3 })),
          json(
            'with every detail',
            usage({
              inputTokens: 120,
              outputTokens: 30,
              cachedInputTokens: 64,
              cacheWriteInputTokens: 8,
              reasoningTokens: 12,
            }),
          ),
          json('estimated', usage({ inputTokens: 4096, outputTokens: 512, estimated: true })),
        ],
      },
    ],
    [
      'serializable-error.json',
      {
        source: 'api/core.d.ts SerializableError',
        cases: errors.map(([name, e]) => json(name, e)),
      },
    ],
    [
      'serialized-run-state.json',
      { source: 'api/core.d.ts SerializedRunState', cases: stateCases(state) },
    ],
    [
      'run-record.json',
      { source: 'api/core.d.ts RunRecord and RunEnd', cases: recordCases(state) },
    ],
    [
      'journal-entry.json',
      { source: 'api/core.d.ts JournalEntry', cases: journal.map(([name, e]) => json(name, e)) },
    ],
    [
      'approval.json',
      {
        source: 'api/core.d.ts ApprovalRequest, ApprovalRecord and ApprovalAnswer',
        cases: approvalCases(),
      },
    ],
    [
      'cassette.json',
      {
        source: 'api/testing.d.ts Cassette, from cassettes the reference recorded',
        cases: [
          json(
            'text body',
            await cassette('contract/text-reply/001-post-v1-chat-completions.json'),
          ),
          json(
            'multipart body',
            await cassette('transcription-segments/001-post-v1-audio-transcriptions.json'),
          ),
        ],
      },
    ],
  ])
  return files
}
