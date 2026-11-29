// SPDX-License-Identifier: CECILL-C
import type { ModelRequest, ModelStreamPart } from '../domain/model-call.ts'

/**
 * A chat model, implemented by an adapter. `stream` always streams. When `request.signal` is
 * aborted, iteration rejects with `signal.reason`, unwrapped, and no further part follows.
 */
export interface ModelPort {
  /** `provider:model`, the key of the price table. */
  readonly id: string
  stream(request: ModelRequest): AsyncIterable<ModelStreamPart>
}
