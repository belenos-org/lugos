// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import type { ModelPort, ModelRequest } from '@lugos/core'

/**
 * A port that hands each model call to the port `choose(request)` returns, and yields its parts
 * unchanged. `choose` is called when the stream is first read; when it throws, the stream rejects
 * with its error and no port is called. `id` is the caller's.
 */
export function routedModel(
  choose: (request: ModelRequest) => ModelPort,
  options: { readonly id: string },
): ModelPort {
  return {
    id: options.id,
    async *stream(request) {
      yield* choose(request).stream(request)
    },
  }
}
