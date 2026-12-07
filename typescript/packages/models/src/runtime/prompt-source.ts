// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The prompt source port (ADR 0015, sections 2 and 8). Types only: lugos ships no prompt store.

/**
 * A prompt by name, and by an immutable `version` or a movable `label`, never both. With neither,
 * the source decides what the name resolves to.
 */
export type PromptRef =
  | { readonly name: string; readonly version?: string; readonly label?: undefined }
  | { readonly name: string; readonly label: string; readonly version?: undefined }

/** A resolved prompt: always a concrete immutable `version`, with the `label` it was resolved through. */
export type Prompt = {
  readonly name: string
  readonly version: string
  readonly text: string
  readonly label?: string
}

/** The caller's store of prompts, which hold only the application's own trusted text. */
export interface PromptSource {
  /**
   * Resolves `ref`. A missing name, version or label rejects with a `LugosError` coded
   * `prompt_not_found`; a reference with both `version` and `label` with a `LugosConfigError`;
   * an aborted `signal` with `signal.reason`, unwrapped.
   */
  get(ref: PromptRef, options?: { readonly signal?: AbortSignal }): Promise<Prompt>
}
