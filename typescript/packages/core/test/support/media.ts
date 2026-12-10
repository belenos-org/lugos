// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The media parts of the core's tests (M20, ADR 0025): a real 1×1 PNG, base64-encoded.
import type { ImagePart } from '../../src/index.ts'

export const PNG_DATA =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
export const png: ImagePart = { type: 'image', mediaType: 'image/png', data: PNG_DATA }
