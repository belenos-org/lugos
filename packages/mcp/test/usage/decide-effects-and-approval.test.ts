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
  it('FR-MCP2: given a server declaring each combination of annotations and none, when connectMcp lists it with trust false, true or a predicate, effects and needsApproval, then an untrusted tool is external and not idempotent, a trusted one follows its hints, the predicate decides per tool, effects wins whatever the trust, an unknown effects key is refused, and needsApproval and include see each tool’s McpToolInfo', async () => {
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

    // A predicate trusts some tools only; it receives what the server declares about each.
    const trustSaw: McpToolInfo[] = []
    const someTrusted = await list({
      trust: (tool) => {
        trustSaw.push(tool)
        return tool.name.startsWith('closed')
      },
    })
    expect(effects(someTrusted)).toEqual([
      ['ro', 'external', '-'],
      ['ro_idem', 'external', '-'],
      ['closed', 'write', '-'],
      ['closed_idem', 'write', true],
      ['open', 'external', '-'],
      ['open_idem', 'external', '-'],
      ['bare', 'external', '-'],
    ])
    expect(trustSaw.find(({ name }) => name === 'open')).toEqual({
      name: 'open',
      description: 'The open tool.',
      annotations: { title: 'Open', openWorldHint: true, destructiveHint: false },
    })
    expect(trustSaw.find(({ name }) => name === 'bare')).toEqual({
      name: 'bare',
      title: 'Bare',
      description: 'No annotations.',
      annotations: {},
    })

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

    // lugos sets no approval policy: needsApproval is yours, from the server's declarations.
    const gated = await list({
      needsApproval: (tool) => tool.annotations.destructiveHint !== false,
    })
    expect(gated.map(({ name, needsApproval }) => [name, needsApproval])).toEqual(
      names.map((name) => [name, name !== 'open']),
    )
    expect((await list({})).every(({ needsApproval }) => needsApproval === undefined)).toBe(true)

    // include keeps the tools you want; it sees every listed tool.
    const includeSaw: string[] = []
    const kept = await list({
      include: (tool) => {
        includeSaw.push(tool.name)
        return tool.name !== 'bare'
      },
    })
    expect(includeSaw).toEqual(names)
    expect(kept.map(({ name }) => name)).toEqual(names.filter((name) => name !== 'bare'))
  })

  it('given the McpToolInfo type, when an option reads it, then the name has no prefix and the annotations are always present, possibly empty', () => {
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
