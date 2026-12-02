// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Annotations map to effects, and only the caller's trust relaxes a safeguard (ADR 0010,
// section 3): FR-MCP2, against the official server SDK behind the caller's `fetch`.
import { type Effect, LugosConfigError, type Tool } from '@lugos/core'
import type { Tool as McpTool, ToolAnnotations } from '@modelcontextprotocol/server'
import { describe, expect, it } from 'vitest'
import { connectMcp, type McpOptions, type McpToolInfo } from '../../src/index.ts'
import { MCP_URL, scenarioServer, textResult } from '../conformance/in-process-server.ts'

const annotated = (name: string, annotations: ToolAnnotations): McpTool => ({
  name,
  description: `The ${name} tool.`,
  inputSchema: { type: 'object' },
  annotations,
})

/** Every row of ADR 0010, section 3's table, and a tool without annotations. */
const LISTED: readonly McpTool[] = [
  annotated('ro', { readOnlyHint: true }),
  annotated('ro_idem', { readOnlyHint: true, idempotentHint: true }),
  annotated('closed', { readOnlyHint: false, openWorldHint: false }),
  annotated('closed_idem', { openWorldHint: false, idempotentHint: true }),
  annotated('open', { title: 'Open', openWorldHint: true, destructiveHint: false }),
  annotated('open_idem', { idempotentHint: true }),
  { name: 'bare', title: 'Bare', description: 'No annotations.', inputSchema: { type: 'object' } },
]

/** What the caller's options see of each listed tool. */
const INFOS: readonly McpToolInfo[] = [
  { name: 'ro', description: 'The ro tool.', annotations: { readOnlyHint: true } },
  {
    name: 'ro_idem',
    description: 'The ro_idem tool.',
    annotations: { readOnlyHint: true, idempotentHint: true },
  },
  {
    name: 'closed',
    description: 'The closed tool.',
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  {
    name: 'closed_idem',
    description: 'The closed_idem tool.',
    annotations: { openWorldHint: false, idempotentHint: true },
  },
  {
    name: 'open',
    description: 'The open tool.',
    annotations: { title: 'Open', openWorldHint: true, destructiveHint: false },
  },
  { name: 'open_idem', description: 'The open_idem tool.', annotations: { idempotentHint: true } },
  { name: 'bare', title: 'Bare', description: 'No annotations.', annotations: {} },
]

/** Each tool's name, effect and `idempotent`, `-` when absent. */
const effects = (tools: readonly Tool[]) =>
  tools.map(({ name, effect, idempotent }) => [name, effect, idempotent ?? '-'])

const server = scenarioServer({ name: 'annotated', tools: LISTED, call: () => textResult('ok') })

async function listed(options: Omit<McpOptions, 'url' | 'fetch'>) {
  const connection = await connectMcp({ url: MCP_URL, fetch: server.fetch, ...options })
  await connection.close()
  return connection.tools
}

const untrusted: readonly (readonly [string, Effect, true | '-'])[] = LISTED.map(({ name }) => [
  name,
  'external',
  '-',
])

describe('annotations and effects', () => {
  it('FR-MCP2: given servers declaring each annotation combination of ADR 0010, section 3, and none; trust false, true and a predicate; effects naming one tool; effects naming no listed tool, when connectMcp lists them, then effects and idempotent follow the table, untrusted and absent alike giving external and not idempotent; the predicate receives each tool’s McpToolInfo and decides per tool; effects wins whatever the trust; the unknown effects key rejects with LugosConfigError; needsApproval comes from the caller’s option with the tool’s McpToolInfo; with include dropping one tool, that tool is absent and include saw every listed tool’s McpToolInfo', async () => {
    expect(effects(await listed({}))).toEqual(untrusted)
    expect(effects(await listed({ trust: false }))).toEqual(untrusted)
    expect(effects(await listed({ trust: true }))).toEqual([
      ['ro', 'read', '-'],
      ['ro_idem', 'read', '-'],
      ['closed', 'write', '-'],
      ['closed_idem', 'write', true],
      ['open', 'external', '-'],
      ['open_idem', 'external', true],
      ['bare', 'external', '-'],
    ])

    const trustSaw: McpToolInfo[] = []
    const byTool = await listed({
      trust: (tool) => {
        trustSaw.push(tool)
        return tool.name.startsWith('closed')
      },
    })
    expect(trustSaw).toEqual(INFOS)
    expect(effects(byTool)).toEqual([
      ['ro', 'external', '-'],
      ['ro_idem', 'external', '-'],
      ['closed', 'write', '-'],
      ['closed_idem', 'write', true],
      ['open', 'external', '-'],
      ['open_idem', 'external', '-'],
      ['bare', 'external', '-'],
    ])

    // `effects` names tools by their MCP name, whatever the prefix.
    const prefixed = await listed({ prefix: 's_', effects: { bare: 'read' } })
    expect(effects(prefixed).filter(([name]) => name === 's_bare')).toEqual([
      ['s_bare', 'read', '-'],
    ])

    const pinned = { ro: 'external', bare: 'read' } as const
    const pinnedEffects = (tools: readonly Tool[]) =>
      effects(tools).filter(([name]) => name === 'ro' || name === 'bare')
    expect(pinnedEffects(await listed({ trust: true, effects: pinned }))).toEqual([
      ['ro', 'external', '-'],
      ['bare', 'read', '-'],
    ])
    expect(pinnedEffects(await listed({ effects: pinned }))).toEqual([
      ['ro', 'external', '-'],
      ['bare', 'read', '-'],
    ])

    const unknown = await connectMcp({
      url: MCP_URL,
      fetch: server.fetch,
      effects: { nope: 'read' },
    }).then(
      () => undefined,
      (error: unknown) => error,
    )
    expect(unknown).toBeInstanceOf(LugosConfigError)
    expect(unknown instanceof Error ? unknown.message : '').toContain('nope')

    const approvalSaw: McpToolInfo[] = []
    const gated = await listed({
      needsApproval: (tool) => {
        approvalSaw.push(tool)
        return tool.annotations.destructiveHint !== false
      },
    })
    expect(approvalSaw).toEqual(INFOS)
    expect(gated.map(({ name, needsApproval }) => [name, needsApproval])).toEqual(
      INFOS.map(({ name }) => [name, name !== 'open']),
    )
    expect((await listed({})).map(({ needsApproval }) => needsApproval)).toEqual(
      INFOS.map(() => undefined),
    )

    const includeSaw: McpToolInfo[] = []
    const included = await listed({
      include: (tool) => {
        includeSaw.push(tool)
        return tool.name !== 'bare'
      },
    })
    expect(includeSaw).toEqual(INFOS)
    expect(included.map(({ name }) => name)).toEqual(INFOS.slice(0, -1).map(({ name }) => name))
  })
})
