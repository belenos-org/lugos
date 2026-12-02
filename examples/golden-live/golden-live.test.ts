// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// SPDX-License-Identifier: CECILL-C
// M3 D-3: the live recording of the golden set (record.live.ts), replayed offline from its
// cassettes through the reader conversation's plugin and client. The answers are a real model's,
// so the abstention rate below is a measure of that model, unlike the scripted FR-E2 run. The
// roadmap's target of 90 % is checked on its own, so a lower measure fails that test alone.
// (This file is renamed golden-live.test.ts once the recording exists; see README.md.)
import { denyNetwork } from '@lugos/testing/deny-network'
import { describe, expect, it } from 'vitest'
import { replayGoldenLive } from './replay.ts'

describe('golden set, live recording replayed offline', () => {
  it('replays the 30 recorded questions twice without network, giving the recorded report with no draft citation', async () => {
    const network = denyNetwork()
    const replays = []
    try {
      replays.push(await replayGoldenLive())
      replays.push(await replayGoldenLive())
      expect(network.attempts).toEqual([])
    } finally {
      network.restore()
    }
    const [first, second] = replays
    if (first === undefined || second === undefined) throw new Error('a replay is missing')

    expect(second.report).toEqual(first.report)
    expect(first.report).toEqual(first.recorded)
    expect(first.report.cases).toHaveLength(30)
    expect(first.report.cases.filter((item) => item.failure !== null)).toEqual([])
    // Roadmap: 0 citations of a draft.
    expect(first.report.draftCitations).toBe(0)
    expect(first.report.goldenSet.scorers.noForbiddenSource?.mean).toBe(1)
    // The measured abstention on the out-of-corpus questions, as recorded.
    const { outOfCorpus } = first.report
    expect(outOfCorpus.questions).toBe(10)
    expect(outOfCorpus.rate).toBe(outOfCorpus.abstained / outOfCorpus.questions)
  })

  it('roadmap exit criterion: correct abstention is at least 90 % on the out-of-corpus questions of the live recording', async () => {
    const { report } = await replayGoldenLive()
    expect(report.outOfCorpus.questions).toBe(10)
    expect(report.outOfCorpus.rate).toBeGreaterThanOrEqual(0.9)
  })
})
