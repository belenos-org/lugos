// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The delay before a retry: the server's Retry-After, else exponential backoff with jitter.

const BASE_DELAY_MS = 500
const MAX_BACKOFF_MS = 8000
const MAX_RETRY_AFTER_MS = 60_000

/**
 * Milliseconds to wait before retry number `attempt` (0 for the first retry). A `Retry-After` in
 * seconds, up to 60 s, is honoured as is; otherwise the delay is 0.5 s doubled per attempt, capped
 * at 8 s, minus up to 25 % of jitter drawn from `random` (a number in [0, 1)).
 */
export function retryDelay(attempt: number, retryAfter: string | null, random: number): number {
  const seconds =
    retryAfter !== null && /^\d+(\.\d+)?$/.test(retryAfter.trim()) ? Number(retryAfter) : NaN
  if (seconds * 1000 <= MAX_RETRY_AFTER_MS) return Math.round(seconds * 1000)
  const backoff = Math.min(BASE_DELAY_MS * 2 ** attempt, MAX_BACKOFF_MS)
  return Math.round(backoff * (1 - 0.25 * random))
}
