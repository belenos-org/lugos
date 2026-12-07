// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import type { ModelRequest, ModelStreamPart } from '../domain/model-call.ts'

/**
 * A chat model, implemented by an adapter. `stream` always streams. When `request.signal` is
 * aborted, iteration rejects with `signal.reason`, unwrapped, and no further part follows.
 */
export interface ModelPort {
  /** `provider:model`: names the model in a per-run check and in the caller's own policies. */
  readonly id: string
  stream(request: ModelRequest): AsyncIterable<ModelStreamPart>
}
