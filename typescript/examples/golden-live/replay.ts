// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Replays the live recording of the golden set offline (M3 D-3): the same harness as
// record.live.ts, with recordReplay in replay mode over the recorded cassettes, passed to the
// provider as its fetch. The global fetch is never used, so under denyNetwork it records 0
// attempts. No side effect on import.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { recordReplay } from '@lugos/testing'
import { type LiveReport, PROJECT_PLACEHOLDER, PROJECT_TOKEN, runLiveGoldenSet } from './harness.ts'

/** This folder: where `cassettes/` and `report.json` are recorded. */
export const GOLDEN_LIVE_DIR = fileURLToPath(new URL('.', import.meta.url))

const isRecord = (value: unknown): value is { readonly [key: string]: unknown } =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The report the recording wrote, as parsed JSON. */
export async function recordedReport(root: string = GOLDEN_LIVE_DIR): Promise<unknown> {
  return JSON.parse(await readFile(join(root, 'report.json'), 'utf8'))
}

/**
 * Replays every question from the cassettes under `root` and returns the report it gives, with
 * the recorded one. The base URL is the recorded `endpoint`, its project id the placeholder: the
 * recorder redacted project ids from the cassette URLs, and replay compares URLs redacted.
 */
export async function replayGoldenLive(
  root: string = GOLDEN_LIVE_DIR,
): Promise<{ readonly report: LiveReport; readonly recorded: unknown }> {
  const recorded = await recordedReport(root)
  const endpoint = isRecord(recorded) ? recorded.endpoint : undefined
  if (typeof endpoint !== 'string') throw new Error(`${root}/report.json has no endpoint`)
  const report = await runLiveGoldenSet({
    baseURL: endpoint.replace(PROJECT_TOKEN, PROJECT_PLACEHOLDER),
    endpoint,
    apiKey: () => 'replay',
    fetchFor: (scope) => recordReplay({ dir: join(root, 'cassettes', scope), mode: 'replay' }),
    // A recorded retry is replayed at once.
    sleep: () => Promise.resolve(),
  })
  return { report, recorded }
}
