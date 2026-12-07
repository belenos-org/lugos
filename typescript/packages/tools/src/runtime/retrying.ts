// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// retrying (ADR 0015, section 9): an idempotent tool runs again, with the very same context and
// so the same idempotency key, after a throw, `tool_failed` or `tool_timeout`.
import type { Tool, ToolContext } from '@lugos/core'
import { isToolError, LugosConfigError } from '@lugos/core'

/**
 * How `retrying` retries. `maxRetries` is an integer of at least 0; `delayMs(attempt)` gives the
 * wait before retry `attempt` (1 for the first), jitter included; `sleep(ms, signal)` waits it,
 * by default on a timer that rejects with `signal.reason` when the signal aborts.
 */
export type RetryPolicy = {
  readonly maxRetries: number
  delayMs(attempt: number): number
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>
}

type Outcome = { readonly value: unknown } | { readonly thrown: unknown }

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason)
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

async function attempt<Input, Context>(
  tool: Tool<Input, Context>,
  input: Input,
  ctx: ToolContext<Context>,
): Promise<Outcome> {
  try {
    return { value: await tool.execute(input, ctx) }
  } catch (thrown) {
    return { thrown }
  }
}

const retryable = (outcome: Outcome): boolean =>
  !('value' in outcome) ||
  (isToolError(outcome.value) &&
    (outcome.value.code === 'tool_failed' || outcome.value.code === 'tool_timeout'))

/**
 * Returns `tool` itself unless `tool.idempotent` is `true`; otherwise a copy whose `execute`
 * retries a throw, `tool_failed` or `tool_timeout` up to `maxRetries` times, stops once
 * `ctx.signal` is aborted, and returns or throws the last outcome. Throws `LugosConfigError`
 * for a `maxRetries` that is not an integer of at least 0.
 */
export function retrying<Input, Context>(
  tool: Tool<Input, Context>,
  policy: RetryPolicy,
): Tool<Input, Context> {
  const { maxRetries } = policy
  if (!(Number.isInteger(maxRetries) && maxRetries >= 0)) {
    throw new LugosConfigError(
      `maxRetries of ${tool.name} must be an integer of at least 0, not ${maxRetries}`,
    )
  }
  if (tool.idempotent !== true) return tool
  const sleep = policy.sleep ?? abortableSleep
  return {
    ...tool,
    async execute(input, ctx) {
      let outcome = await attempt(tool, input, ctx)
      for (let retry = 1; retry <= maxRetries; retry++) {
        if (!retryable(outcome) || ctx.signal.aborted) break
        await sleep(policy.delayMs(retry), ctx.signal)
        if (ctx.signal.aborted) break
        outcome = await attempt(tool, input, ctx)
      }
      if ('value' in outcome) return outcome.value
      throw outcome.thrown
    },
  }
}
