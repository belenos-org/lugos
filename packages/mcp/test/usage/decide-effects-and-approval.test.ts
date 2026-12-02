// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: decide what a server's tools may do: their effects, which wait for approval, which are
// kept. The guide's "A complete program" pins one effect with `effects` and gates the others with
// `needsApproval`; this file shows the whole table of annotations and the `trust` option.
import { LugosConfigError, type Tool } from '@lugos/core'
import { connectMcp, type Fetch, type McpOptions, type McpToolInfo } from '@lugos/mcp'
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server'
import { describe, expect, expectTypeOf, it } from 'vitest'

describe('decide what a server’s tools may do', () => {
  it('FR-MCP2: given a server declaring each combination of annotations and none, when connectMcp lists it with trust false, true or a predicate, effects and needsApproval, then an untrusted tool is external and not idempotent, a trusted one follows its hints, the predicate decides per tool, effects wins whatever the trust, an unknown effects key is refused while a key naming a tool include drops is accepted, and include, trust and needsApproval see each tool’s McpToolInfo with the server’s name, without the prefix', async () => {
    const handler = createMcpHandler(() => {
      const server = new McpServer({ name: 'ops', version: '1.0.0' })
      const tool = (name: string, annotations: Record<string, boolean | string>) =>
        server.registerTool(name, { description: `The ${name} tool.`, annotations }, () => ({
          content: [{ type: 'text', text: 'ok' }],
        }))
      tool('ro', { readOnlyHint: true })
      tool('ro_idem', { readOnlyHint: true, idempotentHint: true })
      tool('closed', { readOnlyHint: false, openWorldHint: false })
      tool('closed_idem', { openWorldHint: false, idempotentHint: true })
      tool('open', { title: 'Open', openWorldHint: true, destructiveHint: false })
      tool('open_idem', { idempotentHint: true })
      server.registerTool('bare', { title: 'Bare', description: 'No annotations.' }, () => ({
        content: [],
      }))
      return server
    })
    const fetch: Fetch = (input, init) => handler.fetch(new Request(input, init))
    const url = 'http://ops.test/mcp'
    /** Each tool as [name, effect, idempotent], `-` when not idempotent. */
    const effects = (tools: readonly Tool[]) =>
      tools.map(({ name, effect, idempotent }) => [name, effect, idempotent ?? '-'])
    const list = async (options: Omit<McpOptions, 'url' | 'fetch'>) => {
      const connection = await connectMcp({ url, fetch, ...options })
      await connection.close()
      return connection.tools
    }

    // trust defaults to false: whatever the server claims, its tools are external.
    const names = ['ro', 'ro_idem', 'closed', 'closed_idem', 'open', 'open_idem', 'bare']
    expect(effects(await list({}))).toEqual(names.map((name) => [name, 'external', '-']))
    expect(effects(await list({ trust: false }))).toEqual(
      names.map((name) => [name, 'external', '-']),
    )

    // A trusted server's hints decide: readOnlyHint gives read, openWorldHint: false gives write,
    // and idempotentHint makes a tool that is not read-only idempotent.
    expect(effects(await list({ trust: true }))).toEqual([
      ['ro', 'read', '-'],
      ['ro_idem', 'read', '-'],
      ['closed', 'write', '-'],
      ['closed_idem', 'write', true],
      ['open', 'external', '-'],
      ['open_idem', 'external', true],
      ['bare', 'external', '-'],
    ])

    // What the server declares about each tool, as include, trust and needsApproval receive it:
    // the MCP name, without the prefix, and the annotations (empty when there are none).
    const declared: McpToolInfo[] = [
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
      {
        name: 'open_idem',
        description: 'The open_idem tool.',
        annotations: { idempotentHint: true },
      },
      { name: 'bare', title: 'Bare', description: 'No annotations.', annotations: {} },
    ]

    // A predicate trusts some tools only; with a prefix, it still sees the server's names.
    const trustSaw: McpToolInfo[] = []
    const someTrusted = await list({
      prefix: 'ops_',
      trust: (tool) => {
        trustSaw.push(tool)
        return tool.name.startsWith('closed')
      },
    })
    expect(effects(someTrusted)).toEqual([
      ['ops_ro', 'external', '-'],
      ['ops_ro_idem', 'external', '-'],
      ['ops_closed', 'write', '-'],
      ['ops_closed_idem', 'write', true],
      ['ops_open', 'external', '-'],
      ['ops_open_idem', 'external', '-'],
      ['ops_bare', 'external', '-'],
    ])
    expect(trustSaw).toEqual(declared)

    // effects pins a tool you know, by its MCP name, whatever the trust and the prefix.
    for (const trust of [true, false]) {
      const pinned = await list({
        trust,
        prefix: 'ops_',
        effects: { ro: 'external', bare: 'read' },
      })
      expect(effects(pinned).filter(([name]) => name === 'ops_ro' || name === 'ops_bare')).toEqual([
        ['ops_ro', 'external', '-'],
        ['ops_bare', 'read', '-'],
      ])
    }
    const unknown = connectMcp({ url, fetch, effects: { nope: 'read' } })
    await expect(unknown).rejects.toBeInstanceOf(LugosConfigError)
    await expect(connectMcp({ url, fetch, effects: { nope: 'read' } })).rejects.toThrow(/nope/)

    // lugos sets no approval policy: needsApproval is yours, by the server's names or by its
    // declarations, as the guide's program does under a prefix.
    const approvalSaw: McpToolInfo[] = []
    const gated = await list({
      prefix: 'ops_',
      needsApproval: (tool) => {
        approvalSaw.push(tool)
        return tool.name !== 'ro' && tool.annotations.destructiveHint !== false
      },
    })
    expect(approvalSaw).toEqual(declared)
    expect(gated.map(({ name, needsApproval }) => [name, needsApproval])).toEqual(
      names.map((name) => [`ops_${name}`, name !== 'ro' && name !== 'open']),
    )
    expect((await list({})).every(({ needsApproval }) => needsApproval === undefined)).toBe(true)

    // include keeps the tools you want; it sees every listed tool, without the prefix.
    const includeSaw: McpToolInfo[] = []
    const kept = await list({
      prefix: 'ops_',
      include: (tool) => {
        includeSaw.push(tool)
        return tool.name !== 'bare'
      },
    })
    expect(includeSaw).toEqual(declared)
    expect(kept.map(({ name }) => name)).toEqual(
      names.filter((name) => name !== 'bare').map((name) => `ops_${name}`),
    )
    // An effects key names a listed tool, even one that include drops: it is accepted.
    const dropped = await list({
      include: (tool) => tool.name !== 'bare',
      effects: { bare: 'read' },
    })
    expect(dropped.map(({ name }) => name)).not.toContain('bare')
  })

  it('given the McpToolInfo type, when an option reads it, then the name is a string and the annotations are always present, possibly empty', () => {
    expectTypeOf<McpToolInfo['name']>().toEqualTypeOf<string>()
    expectTypeOf<McpToolInfo['annotations']['destructiveHint']>().toEqualTypeOf<
      boolean | undefined
    >()
    expectTypeOf<McpToolInfo['description']>().toEqualTypeOf<string | undefined>()
    const info: McpToolInfo = { name: 'wipe', annotations: {} }
    // @ts-expect-error annotations is required, even when the server declares none
    const missing: McpToolInfo = { name: 'wipe' }
    expect([info, missing]).toHaveLength(2)
  })
})
