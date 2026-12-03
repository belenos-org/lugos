// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Agreement between a judge and humans on nominal labels (ADR 0014, sections 5 and 7). Mapping
// numeric scores to labels is the caller's choice.
import { LugosConfigError } from '@lugos/core'
import { checkUnique } from './report.ts'

/** One item labelled by the judge and by a human. */
export type LabelPair = { readonly id: string; readonly judge: string; readonly human: string }

/** Observed agreement, and Cohen's kappa (`null` when chance agreement is 1). */
export type Agreement = { readonly agreement: number; readonly kappa: number | null }

function shares(labels: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1 / labels.length)
  return counts
}

/**
 * The share of pairs where judge and human agree (p_o), and Cohen's kappa
 * κ = (p_o − p_e) / (1 − p_e), where p_e is the agreement expected by chance from each rater's
 * label shares. A repeated id, or no pair, throws `LugosConfigError`.
 */
export function agreement(pairs: readonly LabelPair[]): Agreement {
  if (pairs.length === 0) throw new LugosConfigError('agreement needs at least one pair')
  checkUnique(
    'pair',
    pairs.map((pair) => pair.id),
  )
  const observed = pairs.filter((pair) => pair.judge === pair.human).length / pairs.length
  const human = shares(pairs.map((pair) => pair.human))
  let chance = 0
  for (const [label, share] of shares(pairs.map((pair) => pair.judge))) {
    chance += share * (human.get(label) ?? 0)
  }
  // Floating sums can land a hair away from 1; a chance agreement of 1 leaves kappa undefined.
  const kappa = Math.abs(1 - chance) < 1e-12 ? null : (observed - chance) / (1 - chance)
  return { agreement: observed, kappa }
}
