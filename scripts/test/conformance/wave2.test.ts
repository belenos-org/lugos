// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG30: the wave-2 fixtures the reference generates (ADR 0018, section 13): the memory
// approval store's JSON form and approval records along a desk's steps, hashEmbedder vectors and
// retrieval results, JSONL datasets and Markdown reports of golden sets, and the span trees and
// metric records of traced runs; canonical and stable under --check; the absent-or-null scan
// covers the wire types of packages/hitl/src.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { formatCases, formatReport, type GoldenSetReport, readCases } from '@lugos/evals'
import { memoryApprovalStore } from '@lugos/hitl'
import { hashEmbedder } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { canonicalize } from '../../conformance/canonical.ts'
import { compareFiles, generateFiles } from '../../conformance/fixtures.ts'
import { WAVE2_ABSENT_OR_NULL, WAVE2_WIRE_TYPES } from '../../conformance/wave2/index.ts'
import { checkAbsentOrNull, scanAbsentOrNull } from '../../conformance/wire.ts'
import { referenceFile } from '../../lib/layout.ts'

const root = join(import.meta.dirname, '../../..')
const read = (path: string) => readFileSync(referenceFile(root, path), 'utf8')
const files = await generateFiles(root)
const under = (prefix: string) => [...files.keys()].filter((path) => path.startsWith(prefix))
const parse = (path: string) => JSON.parse(files.get(path) ?? 'null')

type SuiteFile = { path: string; entries: { title?: string; source?: string }[] }
const suite: { files: SuiteFile[] } = JSON.parse(read('conformance/spec-suite.json'))
/** Fails unless `title` is an entry of the snapshot under `source`. */
function isEntry(source: string, title: string) {
  const file = suite.files.find((each) => each.path === source)
  expect(
    file?.entries.map((entry) => entry.title ?? entry.source),
    source,
  ).toContain(title)
}
/** Fails unless every string at `keys` of `value` is canonical JSON text. */
function canonicalAt(value: Record<string, unknown>, keys: readonly string[], where: string) {
  for (const key of keys) {
    const text = value[key]
    expect(typeof text, `${where}: ${key}`).toBe('string')
    expect(canonicalize(JSON.parse(text as string)), `${where}: ${key}`).toBe(text)
  }
}

describe('FR-LANG30 wave-2 fixtures', () => {
  it('FR-LANG30: given the reference at the pin, when the generator runs twice and --check runs, then both runs write identical bytes and the tree is up to date', async () => {
    const again = await generateFiles(root)
    expect([...again]).toEqual([...files])
    expect(await compareFiles(root, files)).toEqual([])
  })

  it('FR-LANG30: given a desk over the memory approval store, when its steps are generated, then each step holds the time, the call, its outcome and the store JSON form after it, which fromJSON reads back unchanged, covering record, answer (approved, denied, expired, forbidden, invalid, an elicitation accepted), resumeOptions and a managed store with tenants, labels and times', () => {
    const paths = under('conformance/fixtures/hitl/steps/')
    expect(paths.length).toBeGreaterThanOrEqual(4)
    const methods = new Set<string>()
    const outcomes = new Set<string>()
    let tenants = false
    for (const path of paths) {
      const fixture = parse(path)
      isEntry(fixture.source, fixture.title)
      expect(['desk', 'store'], path).toContain(fixture.target)
      expect(fixture.steps.length, path).toBeGreaterThan(0)
      for (const [index, step] of fixture.steps.entries()) {
        const where = `${path} step ${index}`
        expect(Number.isInteger(step.now), where).toBe(true)
        canonicalAt(step, ['call', 'outcome', 'store'], where)
        const call = JSON.parse(step.call)
        methods.add(`${fixture.target}.${call.method}`)
        const outcome = JSON.parse(step.outcome)
        if (outcome?.kind) outcomes.add(outcome.kind)
        if (outcome?.ready !== undefined) outcomes.add(`ready:${outcome.ready}`)
        const json = JSON.parse(step.store)
        const store =
          fixture.target === 'store'
            ? memoryApprovalStore.fromJSON(json, { clock: { now: () => 0 } })
            : memoryApprovalStore.fromJSON(json)
        expect(canonicalize(store.toJSON()), where).toBe(step.store)
        tenants ||= json.records.some((record: { tenant?: string }) => record.tenant !== undefined)
      }
    }
    for (const method of [
      'desk.record',
      'desk.answer',
      'desk.get',
      'desk.queue',
      'desk.resumeOptions',
      'store.put',
      'store.saveRun',
      'store.answer',
    ]) {
      expect(methods, method).toContain(method)
    }
    for (const kind of [
      'ok',
      'conflict',
      'expired',
      'forbidden',
      'invalid',
      'ready:true',
      'ready:false',
    ]) {
      expect(outcomes, kind).toContain(kind)
    }
    expect(tenants).toBe(true)
  })

  it('FR-LANG30: given the wire types of packages/hitl/src, when the absent-or-null scan reads api/hitl.d.ts, and a field is planted in a copy of it, then the scan finds RunStatus[finished].output, hitl/run-status.json covers it present, null and absent, and the planted field fails naming it', () => {
    const snapshot = read('api/hitl.d.ts')
    expect(Object.keys(WAVE2_WIRE_TYPES)).toEqual(['hitl.d.ts'])
    expect(WAVE2_WIRE_TYPES['hitl.d.ts']).toEqual(
      expect.arrayContaining(['MemoryApprovalStoreJSON', 'RunStatus']),
    )
    expect(scanAbsentOrNull(snapshot, WAVE2_WIRE_TYPES['hitl.d.ts'] ?? [])).toEqual([
      'RunStatus[finished].output',
    ])
    expect(WAVE2_ABSENT_OR_NULL).toEqual(['RunStatus[finished].output'])
    expect(() =>
      checkAbsentOrNull({ 'hitl.d.ts': snapshot }, WAVE2_WIRE_TYPES, WAVE2_ABSENT_OR_NULL),
    ).not.toThrow()
    const planted = snapshot.replace(
      'export type MemoryApprovalStoreJSON<State = SerializedRunState, Ask = Elicitation> = {\n',
      'export type MemoryApprovalStoreJSON<State = SerializedRunState, Ask = Elicitation> = {\n    readonly note?: JsonValue;\n',
    )
    expect(planted).not.toBe(snapshot)
    expect(() =>
      checkAbsentOrNull({ 'hitl.d.ts': planted }, WAVE2_WIRE_TYPES, WAVE2_ABSENT_OR_NULL),
    ).toThrow('MemoryApprovalStoreJSON.note is missing from the list')

    const wire = parse('conformance/fixtures/hitl/run-status.json')
    const names: string[] = wire.cases.map((entry: { name: string }) => entry.name)
    for (const presence of ['present', 'null', 'absent']) {
      expect(names).toContain(`RunStatus[finished].output: ${presence}`)
    }
    for (const entry of wire.cases)
      canonicalAt(entry, ['json'], `hitl/run-status.json ${entry.name}`)
    const kinds = new Set(
      wire.cases.map((entry: { json: string }) => JSON.parse(entry.json).status?.kind),
    )
    for (const kind of ['running', 'stranded', 'interrupted', 'finished', 'failed'])
      expect(kinds, kind).toContain(kind)
  })

  it('FR-LANG30: given hashEmbedder and the rag package over a memory vector port, when the fixtures are generated, then the vectors equal what hashEmbedder gives for each text and size, zero vectors included, and the retrieval fixture holds the indexed chunks with their fingerprints, the index reports and the retrievals, abstentions included', async () => {
    expect(under('conformance/fixtures/rag/').sort()).toEqual([
      'conformance/fixtures/rag/hash-embedder.json',
      'conformance/fixtures/rag/retrieval.json',
    ])
    const embedder = parse('conformance/fixtures/rag/hash-embedder.json')
    isEntry(embedder.source, embedder.title)
    let zero = false
    for (const entry of embedder.cases) {
      canonicalAt(entry, ['json'], `hash-embedder ${entry.name}`)
      const { dimensions, request, embeddings, usage } = JSON.parse(entry.json)
      const port = hashEmbedder({ dimensions })
      const signal = new AbortController().signal
      const expected = await port.embed({ ...request, signal })
      expect(embeddings, entry.name).toEqual(expected.embeddings)
      expect(usage, entry.name).toEqual(expected.usage)
      zero ||= embeddings.some((vector: number[]) => vector.every((value) => value === 0))
    }
    expect(zero).toBe(true)

    const retrieval = parse('conformance/fixtures/rag/retrieval.json')
    isEntry(retrieval.source, retrieval.title)
    canonicalAt(retrieval, ['setup'], 'retrieval')
    expect(retrieval.indexing.length).toBeGreaterThanOrEqual(2)
    for (const [index, pass] of retrieval.indexing.entries()) {
      canonicalAt(pass, ['documents', 'report', 'writes'], `indexing ${index}`)
    }
    const reports = retrieval.indexing.map((pass: { report: string }) => JSON.parse(pass.report))
    expect(reports.some((report: { unchanged: string[] }) => report.unchanged.length > 0)).toBe(
      true,
    )
    const writes = JSON.parse(retrieval.indexing[0].writes)
    expect(writes[0].fingerprint).toMatch(/^[0-9a-f]{64}$/)
    expect(writes[0].chunks[0].id).toBe(`${writes[0].documentId}#0`)
    let abstained = false
    for (const [index, query] of retrieval.queries.entries()) {
      canonicalAt(query, ['retriever', 'query', 'result'], `query ${index}`)
      abstained ||= JSON.parse(query.result).abstain === true
    }
    expect(abstained).toBe(true)
  })

  it('FR-LANG30: given golden sets run through scripted agents, when the fixtures are generated, then each dataset.jsonl is what formatCases writes and readCases reads back, and each report.md is formatReport of report.json byte for byte, with suite statistics for trials', () => {
    const setups = under('conformance/fixtures/evals/').filter((path) =>
      path.endsWith('/setup.json'),
    )
    expect(setups.length).toBeGreaterThanOrEqual(2)
    let suiteStats = false
    for (const path of setups) {
      const folder = path.slice(0, -'setup.json'.length)
      const setup = parse(path)
      isEntry(setup.source, setup.title)
      canonicalAt(setup, ['setup'], path)
      const dataset = files.get(`${folder}dataset.jsonl`) ?? ''
      expect(formatCases(readCases(dataset)), folder).toBe(dataset)
      const reportFile = parse(`${folder}report.json`)
      canonicalAt(reportFile, ['report'], folder)
      const report: GoldenSetReport = JSON.parse(reportFile.report)
      expect(report.cases, folder).toBe(readCases(dataset).length)
      expect(files.get(`${folder}report.md`), folder).toBe(formatReport(report))
      suiteStats ||= report.suite !== undefined
    }
    expect(suiteStats).toBe(true)
  })

  it('FR-LANG30: given traced runs with a hand-written recording tracer and meter, when the fixtures are generated, then each holds the span tree (names, kinds, parent links, times, attributes, statuses) and the instruments and measurements, chat and tool spans children of the agent span, an ERROR status included', () => {
    const paths = under('conformance/fixtures/otel/')
    expect(paths.length).toBeGreaterThanOrEqual(3)
    let failed = false
    let measured = false
    for (const path of paths) {
      const fixture = parse(path)
      isEntry(fixture.source, fixture.title)
      canonicalAt(fixture, ['setup', 'spans', 'instruments', 'measurements'], path)
      const spans: { id: string; parent: string | null; name: string; status: string }[] =
        JSON.parse(fixture.spans)
      const agent = spans.find((span) => span.name.startsWith('invoke_agent'))
      expect(agent?.parent, path).toBeNull()
      for (const span of spans) {
        if (span !== agent) expect(span.parent, `${path} ${span.name}`).toBe(agent?.id)
      }
      failed ||= spans.some((span) => span.status === 'error')
      measured ||= JSON.parse(fixture.measurements).length > 0
      const instruments = JSON.parse(fixture.instruments)
      expect([0, 14], path).toContain(instruments.length)
    }
    expect(failed).toBe(true)
    expect(measured).toBe(true)
  })
})
