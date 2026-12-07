// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C

export type TranscriptionRequest = {
  readonly audio: Blob | Uint8Array
  readonly mediaType: string
  readonly language?: string
  readonly signal: AbortSignal
}

/** A timed piece of a transcript, in seconds. */
export type TranscriptionSegment = {
  readonly start: number
  readonly end: number
  readonly text: string
}

export type TranscriptionResponse = {
  readonly text: string
  readonly segments: readonly TranscriptionSegment[]
  readonly language?: string
}

/** A speech-to-text model, implemented by an adapter. */
export interface TranscriptionPort {
  readonly id: string
  transcribe(request: TranscriptionRequest): Promise<TranscriptionResponse>
}
