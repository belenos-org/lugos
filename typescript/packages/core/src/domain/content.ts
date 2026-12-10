// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The syntax rules of content parts (ADR 0025 §6): lugos checks syntax only. It never decodes the
// bytes, sniffs them, caps their size or fetches a URL: limits are the provider's.
import type { ContentPart, RunInput } from './messages.ts'

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
/** Padded base64 of RFC 4648 §4: no whitespace, no URL-safe alphabet, no data URL prefix. */
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/

/** The parts of a user message for a run input: a text is one text part. */
export const inputParts = (input: RunInput): readonly ContentPart[] =>
  typeof input === 'string' ? [{ type: 'text', text: input }] : input

/**
 * The first problem of a run input's parts or of tool content, naming the part and its rule, or
 * `undefined`. Tool content is inline only: a URL there is one the provider would fetch for a tool.
 */
export function partsProblem(
  parts: unknown,
  where: 'run input' | 'tool content',
): string | undefined {
  if (!Array.isArray(parts) || parts.length === 0) {
    return `${where}: a list of parts must not be empty`
  }
  for (const [index, part] of parts.entries()) {
    if (where === 'tool content' && Reflect.get(Object(part), 'url') !== undefined) {
      return `tool content is inline only: part ${index} holds a url`
    }
    const rule = partRule(part)
    if (rule !== undefined) return `${where} part ${index}: ${rule}`
  }
  return undefined
}

function partRule(part: unknown): string | undefined {
  const field = (key: string): unknown => Reflect.get(Object(part), key)
  const [type, mediaType] = [field('type'), field('mediaType')]
  if (type === 'text') {
    return typeof field('text') === 'string' ? undefined : "a text part's text must be a string"
  }
  if (type === 'image' && !IMAGE_TYPES.includes(String(mediaType))) {
    return `an image's mediaType must be image/png, image/jpeg, image/gif or image/webp, not ${String(mediaType)}`
  }
  if (type === 'file' && mediaType !== 'application/pdf') {
    return `a file's mediaType must be application/pdf, not ${String(mediaType)}`
  }
  if (type !== 'image' && type !== 'file') return 'type must be text, image or file'
  const filename = field('filename')
  if (filename !== undefined && (typeof filename !== 'string' || filename === '')) {
    return 'filename must not be empty'
  }
  const [data, url] = [field('data'), field('url')]
  if ((data === undefined) === (url === undefined)) {
    return `a part holds exactly one of data and url, not ${data === undefined ? 'neither' : 'both'}`
  }
  if (data !== undefined) {
    return typeof data === 'string' && data !== '' && BASE64.test(data)
      ? undefined
      : 'data must be padded base64 (RFC 4648 §4) with no whitespace and no data: prefix'
  }
  return urlRule(url)
}

/** An absolute `https:` URL without userinfo, which would persist and travel with the request. */
function urlRule(url: unknown): string | undefined {
  if (typeof url !== 'string' || !URL.canParse(url) || new URL(url).protocol !== 'https:') {
    return 'url must be an absolute https: URL'
  }
  const { username, password } = new URL(url)
  return username === '' && password === '' ? undefined : 'url must hold no user or password'
}
