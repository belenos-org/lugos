// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The vendored conventions fixture of FR-OT1 (ADR 0010, section 5): the span names, kinds and
// required and conditionally required attributes of the three spans lugos records, copied from
// `open-telemetry/semantic-conventions-genai` at the tag `v0.1.0` (2026-11-21), with the file and
// line of each row. Every GenAI attribute there has the Development status. Each conditionally
// required attribute is marked: `set` (lugos sets it on every such span of a run that has the
// value), `on error` (set only when the operation ended in an error, so absent from a successful
// run) or `omitted`, with the reason.

/** What lugos does with one attribute of the conventions. */
export type Mark =
  | { readonly lugos: 'set' }
  | { readonly lugos: 'on error' }
  | { readonly lugos: 'omitted'; readonly reason: string }

export type ConventionAttribute = Mark & {
  readonly name: string
  readonly requirement: 'Required' | 'Conditionally Required'
  readonly line: number
}

export type ConventionSpan = {
  /** The span type of the conventions' registry. */
  readonly type: string
  readonly file: string
  /** The name pattern and the line that states it. */
  readonly name: { readonly pattern: string; readonly line: number }
  readonly kind: { readonly value: 'INTERNAL' | 'CLIENT'; readonly line: number }
  readonly attributes: readonly ConventionAttribute[]
}

export const SOURCE = {
  repository: 'https://github.com/open-telemetry/semantic-conventions-genai',
  tag: 'v0.1.0',
  status: 'Development',
} as const

const notInLugos = 'not in lugos\u2019s model request or events'

export const INVOKE_AGENT: ConventionSpan = {
  type: 'gen_ai.invoke_agent.internal',
  file: 'docs/gen-ai/gen-ai-agent-spans.md',
  name: { pattern: '{gen_ai.operation.name} {gen_ai.agent.name}', line: 213 },
  kind: { value: 'INTERNAL', line: 219 },
  attributes: [
    { name: 'gen_ai.operation.name', requirement: 'Required', line: 233, lugos: 'set' },
    { name: 'error.type', requirement: 'Conditionally Required', line: 234, lugos: 'on error' },
    {
      name: 'gen_ai.agent.description',
      requirement: 'Conditionally Required',
      line: 235,
      lugos: 'omitted',
      reason: 'lugos agents have no description',
    },
    { name: 'gen_ai.agent.name', requirement: 'Conditionally Required', line: 236, lugos: 'set' },
    {
      name: 'gen_ai.conversation.id',
      requirement: 'Conditionally Required',
      line: 237,
      lugos: 'set',
    },
    {
      name: 'gen_ai.data_source.id',
      requirement: 'Conditionally Required',
      line: 238,
      lugos: 'omitted',
      reason: notInLugos,
    },
    {
      name: 'gen_ai.output.type',
      requirement: 'Conditionally Required',
      line: 239,
      lugos: 'omitted',
      reason: 'deferred: lugos does not tell text from JSON output in events',
    },
    {
      name: 'gen_ai.request.choice.count',
      requirement: 'Conditionally Required',
      line: 240,
      lugos: 'omitted',
      reason: notInLugos,
    },
    {
      name: 'gen_ai.request.seed',
      requirement: 'Conditionally Required',
      line: 241,
      lugos: 'omitted',
      reason: notInLugos,
    },
  ],
}

export const CHAT: ConventionSpan = {
  type: 'gen_ai.client.inference',
  file: 'docs/gen-ai/client-inference.md',
  name: { pattern: '{gen_ai.operation.name} {gen_ai.request.model}', line: 65 },
  kind: { value: 'CLIENT', line: 53 },
  attributes: [
    { name: 'gen_ai.operation.name', requirement: 'Required', line: 77, lugos: 'set' },
    { name: 'gen_ai.provider.name', requirement: 'Required', line: 78, lugos: 'set' },
    { name: 'error.type', requirement: 'Conditionally Required', line: 79, lugos: 'on error' },
    {
      name: 'gen_ai.conversation.id',
      requirement: 'Conditionally Required',
      line: 80,
      lugos: 'set',
    },
    {
      name: 'gen_ai.output.type',
      requirement: 'Conditionally Required',
      line: 81,
      lugos: 'omitted',
      reason: 'deferred: lugos does not tell text from JSON output in events',
    },
    {
      name: 'gen_ai.prompt.name',
      requirement: 'Conditionally Required',
      line: 82,
      lugos: 'omitted',
      reason: 'lugos has no named prompt templates',
    },
    {
      name: 'gen_ai.prompt.version',
      requirement: 'Conditionally Required',
      line: 83,
      lugos: 'omitted',
      reason: 'required only with gen_ai.prompt.name, which lugos does not set',
    },
    {
      name: 'gen_ai.request.choice.count',
      requirement: 'Conditionally Required',
      line: 84,
      lugos: 'omitted',
      reason: notInLugos,
    },
    { name: 'gen_ai.request.model', requirement: 'Conditionally Required', line: 85, lugos: 'set' },
    {
      name: 'gen_ai.request.seed',
      requirement: 'Conditionally Required',
      line: 86,
      lugos: 'omitted',
      reason: notInLugos,
    },
    {
      name: 'gen_ai.request.stream',
      requirement: 'Conditionally Required',
      line: 87,
      lugos: 'set',
    },
    {
      name: 'gen_ai.request.top_k',
      requirement: 'Conditionally Required',
      line: 88,
      lugos: 'omitted',
      reason: notInLugos,
    },
    {
      name: 'server.port',
      requirement: 'Conditionally Required',
      line: 89,
      lugos: 'omitted',
      reason: 'required only with server.address; the model port\u2019s endpoint is not in events',
    },
  ],
}

export const EXECUTE_TOOL: ConventionSpan = {
  type: 'gen_ai.execute_tool',
  file: 'docs/gen-ai/execute-tool.md',
  name: { pattern: 'execute_tool {gen_ai.tool.name}', line: 58 },
  kind: { value: 'INTERNAL', line: 60 },
  attributes: [
    { name: 'gen_ai.operation.name', requirement: 'Required', line: 74, lugos: 'set' },
    { name: 'gen_ai.tool.name', requirement: 'Required', line: 75, lugos: 'set' },
    { name: 'error.type', requirement: 'Conditionally Required', line: 76, lugos: 'on error' },
    { name: 'gen_ai.agent.name', requirement: 'Conditionally Required', line: 77, lugos: 'set' },
    {
      name: 'gen_ai.conversation.id',
      requirement: 'Conditionally Required',
      line: 78,
      lugos: 'set',
    },
    { name: 'gen_ai.tool.call.id', requirement: 'Conditionally Required', line: 79, lugos: 'set' },
  ],
}

/** The content attributes the option governs (`gen-ai-spans.md`, "Content capture"). */
export const CONTENT_KEYS = [
  'gen_ai.input.messages',
  'gen_ai.output.messages',
  'gen_ai.system_instructions',
  'gen_ai.tool.call.arguments',
  'gen_ai.tool.call.result',
] as const
