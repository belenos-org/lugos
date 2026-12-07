// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// An in-memory prompt source for offline tests and examples (ADR 0015, sections 2 and 8). Its
// types are local copies of @lugos/models's prompt port, since testing imports only the core; a
// type test in packages/models checks that the two shapes stay mutually assignable.
import { LugosConfigError, LugosError } from '@lugos/core'

/** One prompt of a fixture: a version of a name, and the labels that point to it. */
export type PromptEntry = {
  readonly name: string
  readonly version: string
  readonly text: string
  readonly labels?: readonly string[]
}

/** A prompt source, structurally the same as @lugos/models's `PromptSource`. */
export type PromptSourceShape = {
  get(
    ref:
      | { readonly name: string; readonly version?: string; readonly label?: undefined }
      | { readonly name: string; readonly label: string; readonly version?: undefined },
    options?: { readonly signal?: AbortSignal },
  ): Promise<Omit<PromptEntry, 'labels'> & { readonly label?: string }>
}

/**
 * A prompt source held in memory, over `{ name, version, text, labels? }` entries. A bare name
 * resolves to the last entry listed for it, a label to the last entry listing it. A missing
 * name, version or label rejects with a `LugosError` coded `prompt_not_found`.
 */
export function memoryPromptSource(prompts: readonly PromptEntry[]): PromptSourceShape {
  return {
    async get(ref, options) {
      options?.signal?.throwIfAborted()
      if (ref.version !== undefined && ref.label !== undefined) {
        throw new LugosConfigError('memoryPromptSource: version and label are exclusive')
      }
      const found = prompts.findLast(
        (entry) =>
          entry.name === ref.name &&
          (ref.version === undefined || entry.version === ref.version) &&
          (ref.label === undefined || (entry.labels ?? []).includes(ref.label)),
      )
      if (found === undefined) {
        throw new LugosError('prompt_not_found', `memoryPromptSource: no ${JSON.stringify(ref)}`)
      }
      const { name, version, text } = found
      return ref.label === undefined
        ? { name, version, text }
        : { name, version, text, label: ref.label }
    },
  }
}
