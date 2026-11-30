// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// M3 D-3: records the golden set once against the real provider. It reaches the network, so
// only `scripts/ci-local.sh record-golden` runs it, with bunfig.live.toml and SCW_SECRET_KEY
// passed by name from the caller's environment. It is a script, not a test file, so no suite
// ever picks it up. Usage: bun examples/golden-live/record.live.ts [output folder]
// (default: this folder). It writes `cassettes/index/` (corpus embeddings), `cassettes/<id>/`
// (one folder per question: chat and query embeddings) and `report.json`, then renames any
// project id in the cassette names to the placeholder and checks that no written file holds the
// key, the project id or a key-like string. Exit status: 0, 1 when a check fails, 2 without a key.
import { readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type Fetch, findKeyLike, recordReplay } from '@lugos/testing'
import { PROJECT_PLACEHOLDER, PROJECT_TOKEN, runLiveGoldenSet } from './harness.ts'

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
/** The longest a single request may take; the provider retries a timed-out one. */
const REQUEST_TIMEOUT_MS = 120_000

if (process.env.SCW_SECRET_KEY === undefined || process.env.SCW_SECRET_KEY === '') {
  console.error(
    'record-golden: SCW_SECRET_KEY is not set. Run scripts/ci-local.sh record-golden and paste the key at its prompt',
  )
  process.exit(2)
}

const outDir = resolve(process.argv[2] ?? fileURLToPath(new URL('.', import.meta.url)))
const cassettes = join(outDir, 'cassettes')
const projectId = process.env.SCW_PROJECT_ID ?? ''
const baseURL =
  process.env.LUGOS_LIVE_BASE_URL ||
  (projectId === '' ? 'https://api.scaleway.ai/v1' : `https://api.scaleway.ai/${projectId}/v1`)

/** Read at each request, never stored: the key stays in the environment of this process. */
function apiKey(): string {
  const key = process.env.SCW_SECRET_KEY
  if (key === undefined || key === '') throw new Error('record-golden: SCW_SECRET_KEY is not set')
  return key
}

/** The real fetch, with a time limit on each request on top of the run's own signal. */
const realFetch: Fetch = (input, init) => {
  const request = new Request(input, init)
  return globalThis.fetch(request, {
    signal: AbortSignal.any([request.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
  })
}

async function files(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
  const nested = await Promise.all(
    entries.map((entry) =>
      entry.isDirectory()
        ? files(join(directory, entry.name))
        : Promise.resolve([join(directory, entry.name)]),
    ),
  )
  return nested.flat()
}

await rm(cassettes, { recursive: true, force: true })
console.log(`[record-golden] recording into ${cassettes}`)
const report = await runLiveGoldenSet({
  baseURL,
  endpoint: baseURL.replace(UUID, PROJECT_TOKEN),
  apiKey,
  fetchFor: (scope) =>
    recordReplay({ dir: join(cassettes, scope), mode: 'record', fetch: realFetch }),
})
const reportFile = join(outDir, 'report.json')
await writeFile(reportFile, `${JSON.stringify(report, null, 2)}\n`)

// The recorder already redacts project ids in URLs and bodies; only file names keep them.
for (const file of await files(cassettes)) {
  const name = file.slice(cassettes.length)
  const renamed = name.replace(UUID, PROJECT_PLACEHOLDER)
  if (renamed !== name) await rename(file, join(cassettes, renamed))
}

// No written file may hold the key, the project id or a key-like string: only names are printed.
const key = apiKey()
const leaks: string[] = []
for (const file of [...(await files(cassettes)), reportFile]) {
  const text = await readFile(file, 'utf8')
  const shown = file.slice(outDir.length + 1)
  if (text.includes(key)) leaks.push(`${shown}: the key`)
  if (projectId !== '' && text.includes(projectId)) leaks.push(`${shown}: the project id`)
  if (file.endsWith('.json') && file !== reportFile && findKeyLike(text).length > 0) {
    leaks.push(`${shown}: a key-like string`)
  }
}

const { outOfCorpus, inCorpus, draftCitations, requests, usage, cost, goldenSet } = report
console.log(
  `[record-golden] ${JSON.stringify({ outOfCorpus, inCorpus, draftCitations, requests, usage, cost, scorers: goldenSet.scorers }, null, 2)}`,
)
const failures = report.cases.flatMap((item) =>
  item.failure === null && item.error === null
    ? []
    : [`${item.id}: ${item.error ?? ''} ${item.failure ?? ''}`.trim()],
)
if (failures.length > 0) console.log(`[record-golden] runs with errors:\n${failures.join('\n')}`)
console.log(`[record-golden] report written to ${reportFile}`)
if (leaks.length > 0) {
  console.error(`[record-golden] do not commit; secret check failed:\n${leaks.join('\n')}`)
  process.exitCode = 1
}
