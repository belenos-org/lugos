// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The vendored fixture of the A2A client tests and requirements that M7 ports offline (ADR
// 0011, section 11; FR-ACF1). Its entries, golden payloads and requirement texts are quoted
// from the sources below, both Apache-2.0, without change; each adaptation lugos makes when it
// serves a payload is named on the payload's entry.
//
// - ACTS, the A2A Conformance Test Suite, a draft: `a2aproject/a2a-itk` at `604239c697`
//   (2026-11-19), `scenarios/acts/client-parsing.acts.yaml` and `multi-turn.acts.yaml`, a
//   byte-identical mirror of `tests/acts/` in `a2aproject/A2A` at `a8c99376`, branch
//   `conformance-spec-adjustments`, from the open pull requests #1882 and #2227.
// - The TCK: `a2aproject/a2a-tck` at `5e6f37c2d3` (2026-11-18), pinned to A2A 1.0.1,
//   `tck/requirements/versioning.py` and `tck/requirements/agent_card.py`.
import type { JsonObject } from '../support/server.ts'

export const SOURCES = {
  acts: {
    repository: 'a2aproject/a2a-itk',
    commit: '604239c697',
    clientParsing: 'scenarios/acts/client-parsing.acts.yaml',
    multiTurn: 'scenarios/acts/multi-turn.acts.yaml',
    mirrorOf: 'a2aproject/A2A tests/acts at a8c99376 (pull requests #1882 and #2227, open)',
    licence: 'Apache-2.0',
    status: 'draft',
  },
  tck: {
    repository: 'a2aproject/a2a-tck',
    commit: '5e6f37c2d3',
    versioning: 'tck/requirements/versioning.py',
    agentCard: 'tck/requirements/agent_card.py',
    specVersion: '1.0.1',
    licence: 'Apache-2.0',
    status: 'released',
  },
} as const

/** Every adaptation lugos may make to a golden payload, each named once. */
export const ADAPTATIONS = {
  jsonRpcId:
    'the JSON-RPC id (a string such as req-001 upstream) is replaced by the id the SDK sent',
  getTaskAsSendMessage:
    'the operation is get_task, which lugos never sends: the payload is served as the reply to SendMessage',
  wrapTask: 'the bare Task result is wrapped as { task }, the shape of a SendMessage result',
  servedPatchVersion:
    'the card is served with protocolVersion 1.0.1 while the SDK handler is built on the same card declaring 1.0, because the SDK server matches versions exactly (ADR 0011, section 11)',
} as const
export type Adaptation = keyof typeof ADAPTATIONS

type Where = { readonly file: string; readonly line: number }

/** A client test or requirement that lugos ports. */
export type Applicable = {
  readonly id: string
  readonly applicable: true
  readonly status: 'draft' | 'released'
  readonly level: 'must' | 'should'
  readonly title: string
  readonly at: Where
  /** The criterion of the M7 specification whose test ports it. */
  readonly criterion: string
  /** How lugos ports it, when that is not a golden payload. */
  readonly how?: string
  /** The golden payload, as upstream writes it. */
  readonly payload?: JsonObject
  readonly adaptations: readonly Adaptation[]
}

/** A client test that does not apply to lugos, with its reason. */
export type NotApplicable = {
  readonly id: string
  readonly applicable: false
  readonly status: 'draft' | 'released'
  readonly level: 'must' | 'should'
  readonly title: string
  readonly at: Where
  readonly reason: string
}

export type Entry = Applicable | NotApplicable

const parsing = (line: number): Where => ({ file: SOURCES.acts.clientParsing, line })

export const ENTRIES: readonly Entry[] = [
  {
    id: 'CLIENT-PARSE-001',
    applicable: true,
    status: 'draft',
    level: 'must',
    title: 'Parse SendMessage response with completed task',
    at: parsing(15),
    criterion: 'FR-ACF2',
    payload: {
      jsonrpc: '2.0',
      id: 'req-001',
      result: {
        task: {
          id: 'task-abc-123',
          contextId: 'ctx-001',
          status: { state: 'TASK_STATE_COMPLETED', timestamp: '2025-05-25T20:00:00Z' },
          artifacts: [{ artifactId: 'art-1', parts: [{ text: 'hello world' }] }],
        },
      },
    },
    adaptations: ['jsonRpcId'],
  },
  {
    id: 'CLIENT-PARSE-002',
    applicable: true,
    status: 'draft',
    level: 'must',
    title: 'Parse SendMessage response with message (no task)',
    at: parsing(49),
    criterion: 'FR-ACF2',
    payload: {
      jsonrpc: '2.0',
      id: 'req-002',
      result: {
        message: {
          messageId: 'msg-001',
          role: 'ROLE_AGENT',
          parts: [{ text: 'I can help with that' }],
        },
      },
    },
    adaptations: ['jsonRpcId'],
  },
  {
    id: 'CLIENT-PARSE-003',
    applicable: true,
    status: 'draft',
    level: 'must',
    title: 'Parse GetTask response',
    at: parsing(76),
    criterion: 'FR-ACF2',
    payload: {
      jsonrpc: '2.0',
      id: 'req-003',
      result: {
        id: 'task-xyz-789',
        contextId: 'ctx-002',
        status: { state: 'TASK_STATE_COMPLETED', timestamp: '2025-05-25T20:05:00Z' },
        artifacts: [
          { artifactId: 'art-1', parts: [{ text: 'result text' }] },
          { artifactId: 'art-2', parts: [{ data: { key: 'value' } }] },
        ],
        history: [
          { messageId: 'msg-hist-1', role: 'ROLE_USER', parts: [{ text: 'original request' }] },
          { messageId: 'msg-hist-2', role: 'ROLE_AGENT', parts: [{ text: 'processing...' }] },
        ],
      },
    },
    adaptations: ['jsonRpcId', 'getTaskAsSendMessage', 'wrapTask'],
  },
  {
    id: 'CLIENT-PARSE-004',
    applicable: true,
    status: 'draft',
    level: 'must',
    title: 'Parse error response',
    at: parsing(123),
    criterion: 'FR-ACF2',
    payload: {
      jsonrpc: '2.0',
      id: 'req-004',
      error: {
        code: -32001,
        message: 'Task not found',
        data: [
          {
            '@type': 'type.googleapis.com/google.rpc.ErrorInfo',
            reason: 'TASK_NOT_FOUND',
            domain: 'a2a-protocol.org',
            metadata: { taskId: 'nonexistent-task-id' },
          },
        ],
      },
    },
    adaptations: ['jsonRpcId', 'getTaskAsSendMessage'],
  },
  {
    id: 'CLIENT-PARSE-005',
    applicable: true,
    status: 'draft',
    level: 'must',
    title: 'Parse task with INPUT_REQUIRED state',
    at: parsing(152),
    criterion: 'FR-ACF2',
    payload: {
      jsonrpc: '2.0',
      id: 'req-005',
      result: {
        task: {
          id: 'task-multi-001',
          contextId: 'ctx-multi-001',
          status: {
            state: 'TASK_STATE_INPUT_REQUIRED',
            timestamp: '2025-05-25T20:10:00Z',
            message: {
              messageId: 'status-msg-001',
              role: 'ROLE_AGENT',
              parts: [{ text: 'Please provide more details' }],
            },
          },
        },
      },
    },
    adaptations: ['jsonRpcId'],
  },
  {
    id: 'CLIENT-PARSE-006',
    applicable: true,
    status: 'draft',
    level: 'should',
    title: 'Parse task with mixed artifact types',
    at: parsing(188),
    criterion: 'FR-ACF2',
    payload: {
      jsonrpc: '2.0',
      id: 'req-006',
      result: {
        id: 'task-mixed-001',
        contextId: 'ctx-mixed-001',
        status: { state: 'TASK_STATE_COMPLETED', timestamp: '2025-05-25T20:15:00Z' },
        artifacts: [
          { artifactId: 'art-text', parts: [{ text: 'Plain text result' }] },
          { artifactId: 'art-data', parts: [{ data: { temperature: 72.5, unit: 'fahrenheit' } }] },
          {
            artifactId: 'art-file',
            parts: [{ raw: 'JVBERi0xLjQ=', filename: 'report.pdf', mediaType: 'application/pdf' }],
          },
          {
            artifactId: 'art-url',
            parts: [
              {
                url: 'https://example.com/report.pdf',
                filename: 'report.pdf',
                mediaType: 'application/pdf',
              },
            ],
          },
        ],
      },
    },
    adaptations: ['jsonRpcId', 'getTaskAsSendMessage', 'wrapTask'],
  },
  {
    id: 'CLIENT-AUTH-001',
    applicable: false,
    status: 'draft',
    level: 'should',
    title: 'Client replaces cached public card with extended card',
    at: parsing(232),
    reason:
      'no extended card: lugos reads only the public card, once, at connection (ADR 0011, sections 7 and Non-goals)',
  },
  {
    id: 'CLIENT-CAP-001',
    applicable: true,
    status: 'draft',
    level: 'should',
    title: 'Client checks Agent Card before using optional capabilities',
    at: parsing(296),
    criterion: 'FR-ACF3',
    how: 'lugos calls no optional operation: the fetch of every A2A test refuses any JSON-RPC method other than SendMessage, and FR-ACF3 asserts the methods its runs sent',
    adaptations: [],
  },
  {
    id: 'CORE-MULTI-001',
    applicable: true,
    status: 'draft',
    level: 'must',
    title: 'Multi-turn with INPUT_REQUIRED',
    at: { file: SOURCES.acts.multiTurn, line: 11 },
    criterion: 'FR-A2A8',
    how: 'the tck-multi-turn behaviour of the in-process server: two asks, then completion, each ask resumed',
    adaptations: [],
  },
  {
    id: 'VER-CLIENT-001',
    applicable: true,
    status: 'released',
    level: 'must',
    title: 'Clients must send A2A-Version header with each request',
    at: { file: SOURCES.tck.versioning, line: 25 },
    criterion: 'FR-ACF3',
    how: 'every request the test fetch recorded, the card request and the resumed round included, carries A2A-Version 1.0',
    adaptations: [],
  },
  {
    id: 'VER-CLIENT-002',
    applicable: true,
    status: 'released',
    level: 'must',
    title: 'Patch version numbers must not affect negotiation',
    at: { file: SOURCES.tck.versioning, line: 77 },
    criterion: 'FR-ACF3',
    how: 'an interface declaring protocolVersion 1.0.1 is selected, and every request carries A2A-Version 1.0',
    adaptations: ['servedPatchVersion'],
  },
  {
    id: 'CARD-CLIENT-001',
    applicable: true,
    status: 'released',
    level: 'must',
    title: 'Clients use the selected interface tenant in every request',
    at: { file: SOURCES.tck.agentCard, line: 79 },
    criterion: 'FR-ACF3',
    how: 'with an interface tenant t1, every JSON-RPC request carries params.tenant t1; without one, none holds tenant',
    adaptations: [],
  },
]

/** The entry `id`, applicable, or a thrown error naming it. */
export function applicable(id: string): Applicable {
  const entry = ENTRIES.find((candidate) => candidate.id === id)
  if (entry === undefined || !entry.applicable) throw new Error(`no applicable entry ${id}`)
  return entry
}

/**
 * The payload of `entry` as lugos serves it, before the JSON-RPC id (which the wire fixture
 * replaces with the id the SDK sent): a bare `Task` result wrapped as `{ task }` when the entry
 * lists that adaptation. Nothing else changes.
 */
export function served(entry: Applicable): JsonObject {
  const payload = entry.payload
  if (payload === undefined) throw new Error(`${entry.id} has no golden payload`)
  return entry.adaptations.includes('wrapTask')
    ? { ...payload, result: { task: payload.result } }
    : payload
}
