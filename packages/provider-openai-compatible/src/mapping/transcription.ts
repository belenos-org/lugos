// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A TranscriptionRequest as a multipart form, and the verbose_json response as a transcript.
import type { TranscriptionRequest, TranscriptionResponse, TranscriptionSegment } from '@lugos/core'
import { isRecord, ProviderError } from './errors.ts'

const EXTENSIONS: ReadonlyMap<string, string> = new Map([
  ['mpeg', 'mp3'],
  ['wave', 'wav'],
])

/**
 * The file name sent for `mediaType`: `audio.<extension>`, since endpoints read the format from
 * the extension. The extension is the subtype without `x-`, except `mpeg` (mp3) and `wave` (wav).
 */
export function fileNameOf(mediaType: string): string {
  const subtype = /^[\w.+-]+\/(?:x-)?([\w.+-]+)/.exec(mediaType.trim().toLowerCase())?.[1]
  return subtype === undefined ? 'audio' : `audio.${EXTENSIONS.get(subtype) ?? subtype}`
}

/**
 * The form for `modelId`: `file`, `model`, `language` when set, and `response_format`, always
 * `verbose_json` so that segments come back when the endpoint has them.
 */
export function transcriptionForm(
  modelId: string,
  request: Omit<TranscriptionRequest, 'signal'>,
): FormData {
  const { audio, mediaType, language } = request
  const form = new FormData()
  const blob = new Blob([audio instanceof Blob ? audio : audio.slice()], { type: mediaType })
  form.append('file', blob, fileNameOf(mediaType))
  form.append('model', modelId)
  if (language !== undefined) form.append('language', language)
  form.append('response_format', 'verbose_json')
  return form
}

function segmentOf(value: unknown): TranscriptionSegment | undefined {
  if (!isRecord(value)) return undefined
  const { start, end, text } = value
  return typeof start === 'number' && typeof end === 'number' && typeof text === 'string'
    ? { start, end, text }
    : undefined
}

/**
 * The transcript of a 2xx response body: `text`, `language` when sent, and the start, end and
 * text of each segment, or no segments when none are returned. A ProviderError without a text
 * or with a malformed segment.
 */
export function transcriptionResponseOf(
  status: number,
  value: unknown,
): TranscriptionResponse | ProviderError {
  const invalid = (reason: string) =>
    new ProviderError({ status, message: `Invalid transcription response: ${reason}` })
  if (!isRecord(value) || typeof value.text !== 'string') return invalid('no text')
  const raw: readonly unknown[] = Array.isArray(value.segments) ? value.segments : []
  const segments = raw.map(segmentOf).filter((segment) => segment !== undefined)
  if (segments.length !== raw.length) return invalid('a segment lacks start, end or text')
  const { text, language } = value
  return typeof language === 'string' && language !== ''
    ? { text, segments, language }
    : { text, segments }
}
