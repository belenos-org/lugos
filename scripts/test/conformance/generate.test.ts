// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG4: the generator writes the same bytes twice; the seeded and wire fixtures hold what the
// specification lists; `--check` names a stale file; a planted optional JsonValue field in a wire
// type fails the generator, naming the field.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { seededRandom } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { canonicalize } from '../../conformance/canonical.ts'
import { compareFiles, generateFiles, writeFiles } from '../../conformance/fixtures.ts'
import { checkAbsentOrNull, WIRE_TYPES } from '../../conformance/wire.ts'
import { referenceFile } from '../../lib/layout.ts'

const root = join(import.meta.dirname, '../../..')
const read = (path: string) => readFileSync(referenceFile(root, path), 'utf8')
type WireFile = { source: string; cases: { name: string; json: string }[] }

/** The `type` tags of `AgentEvent`, read from the snapshot with a regular expression. */
function eventTypes(): string[] {
  const snapshot = read('api/core.d.ts')
  const union = snapshot.slice(snapshot.indexOf('export type AgentEvent ='))
  const body = union.slice(0, union.indexOf('};') + 2)
  return [...body.matchAll(/readonly type: '([a-z.]+)'/g)].map((match) => match[1] ?? '')
}

describe('the generator', () => {
  it('FR-LANG4: given bun scripts/conformance/generate.ts, when it runs twice, then one wire fixture is edited and --check runs, then an optional JsonValue field is planted inside a union member of a wire type in a copy of an api/*.d.ts snapshot, then the two runs write identical bytes, fixtures/seeded.json holds the first 10,000 draws of seededRandom(1414), fixtures/wire/ holds the listed cases, --check fails naming the edited file, and the planted field fails the generator naming the field missing from the list', async () => {
    const first = await generateFiles(root)
    const second = await generateFiles(root)
    expect([...second]).toEqual([...first])
    expect(await compareFiles(root, first)).toEqual([])

    const seeded: { seed: number; draws: number[] } = JSON.parse(
      read('conformance/fixtures/seeded.json'),
    )
    const random = seededRandom(1414)
    expect(seeded.seed).toBe(1414)
    expect(seeded.draws).toHaveLength(10_000)
    expect(seeded.draws).toEqual(Array.from({ length: 10_000 }, () => random.next()))

    const wire = (name: string): WireFile => JSON.parse(read(`conformance/fixtures/wire/${name}`))
    const names = (name: string) => wire(name).cases.map((entry) => entry.name)
    for (const name of [
      'agent-event.json',
      'message.json',
      'model-stream-part.json',
      'tool-call.json',
      'tool-result.json',
      'usage.json',
      'serializable-error.json',
      'serialized-run-state.json',
      'run-record.json',
      'journal-entry.json',
      'approval.json',
      'cassette.json',
    ]) {
      for (const { name: title, json } of wire(name).cases) {
        expect(canonicalize(JSON.parse(json)), `${name}: ${title}`).toBe(json)
      }
    }
    const events = wire('agent-event.json').cases.map((entry) => JSON.parse(entry.json).type)
    expect(eventTypes()).toHaveLength(11)
    for (const type of eventTypes()) expect(events, type).toContain(type)
    for (const role of ['system', 'user', 'assistant', 'tool']) {
      expect(names('message.json')).toContain(`${role} message`)
    }
    for (const part of ['text part', 'tool-call part', 'tool-result part', 'provider-data part']) {
      expect(names('message.json')).toContain(part)
    }
    const streamTypes = new Set(
      wire('model-stream-part.json').cases.map((c) => JSON.parse(c.json).type),
    )
    expect([...streamTypes].sort()).toEqual([
      'error',
      'finish',
      'provider-data',
      'text-delta',
      'tool-call',
    ])
    expect(names('tool-result.json')).toEqual(['value', 'error', 'denied'])
    expect(names('usage.json')).toEqual(
      expect.arrayContaining(['without details', 'with every detail']),
    )
    expect(names('serialized-run-state.json')).toEqual(
      expect.arrayContaining(['every optional field absent', 'every optional field present']),
    )
    const statuses = new Set(wire('run-record.json').cases.map((c) => JSON.parse(c.json).status))
    expect([...statuses].sort()).toEqual(['ended', 'interrupted', 'running'])
    const kinds = wire('journal-entry.json').cases.map(
      (c) => JSON.parse(c.json).outcome?.type ?? 'begun',
    )
    expect([...new Set(kinds)].sort()).toEqual(['begun', 'coded', 'returned', 'threw'])
    expect(names('approval.json').some((name) => name.startsWith('ApprovalRecord'))).toBe(true)
    const bodies = wire('cassette.json').cases.map((c) => typeof JSON.parse(c.json).request.body)
    expect(bodies).toEqual(['string', 'object'])
    const all = [
      ...names('agent-event.json'),
      ...names('serialized-run-state.json'),
      ...names('run-record.json'),
      ...names('approval.json'),
    ]
    for (const field of [
      'run.finished.output',
      'RunEnd.output',
      'endOutput.value',
      'ApprovalRequest.carry',
      'ApprovalAnswer.input',
      'ApprovalAnswer.content',
      'ApprovalRecord.input',
      'ApprovalRecord.editedInput',
      'ApprovalRecord.content',
    ]) {
      for (const presence of ['present', 'null', 'absent']) {
        expect(all, `${field}: ${presence}`).toContain(`${field}: ${presence}`)
      }
    }

    const copy = mkdtempSync(join(tmpdir(), 'lugos-conformance-'))
    try {
      await writeFiles(copy, first)
      const edited = 'conformance/fixtures/wire/usage.json'
      writeFileSync(
        join(copy, edited),
        read(edited).replace('"inputTokens\\":12', '"inputTokens\\":13'),
      )
      const problems = await compareFiles(copy, first)
      expect(problems).toHaveLength(1)
      expect(problems[0]).toContain(edited)
    } finally {
      rmSync(copy, { recursive: true, force: true })
    }

    const snapshots = {
      'core.d.ts': read('api/core.d.ts'),
      'testing.d.ts': read('api/testing.d.ts'),
    }
    expect(() => checkAbsentOrNull(snapshots)).not.toThrow()
    const planted = snapshots['core.d.ts'].replace(
      "    readonly type: 'run.finished';\n",
      "    readonly type: 'run.finished';\n    readonly extra?: JsonValue;\n",
    )
    expect(planted).not.toBe(snapshots['core.d.ts'])
    expect(() => checkAbsentOrNull({ ...snapshots, 'core.d.ts': planted })).toThrow(
      'AgentEvent[run.finished].extra is missing from the list',
    )
    expect(WIRE_TYPES['core.d.ts']).toContain('AgentEvent')
  })
})
