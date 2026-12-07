// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Tool selection (ADR 0016, section 8): the caller's `select` names the tools a step offers;
// the agent's order is kept, so that the tool list changes as little as possible.
import type { Middleware, PrepareContext, ToolSpec } from '@lugos/core'

/**
 * `select` returns the names of the tools to offer at this step; names not in the request are
 * ignored. `always` names tools offered at every step. `endOn` names the agent's end tool, which
 * is always offered: give it the agent's own `endOn`, which the hook cannot see. A tool chosen
 * by the agent's `toolChoice` goes in `always`.
 */
export type ToolSelectionOptions<Context = unknown> = {
  readonly select: (
    ctx: PrepareContext<Context>,
    tools: readonly ToolSpec[],
  ) => readonly string[] | Promise<readonly string[]>
  readonly always?: readonly string[]
  readonly endOn?: string
}

/** A middleware whose `prepareModel` hides the tools `select` does not name at each step. */
export function toolSelection<Context = unknown>(
  options: ToolSelectionOptions<Context>,
): Middleware<Context> {
  const { select, always = [], endOn } = options
  return {
    async prepareModel(ctx, request) {
      const offered = new Set([...(await select(ctx, request.tools)), ...always])
      if (endOn !== undefined) offered.add(endOn)
      return { ...request, tools: request.tools.filter((spec) => offered.has(spec.name)) }
    },
  }
}
