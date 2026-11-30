// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// What a fingerprint covers, and the SHA-256 it is computed with.
import { describe, expect, it } from 'vitest'
import { fingerprintSource, normalizeText } from '../../src/domain/document.ts'
import { sha256 } from '../../src/runtime/fingerprint.ts'

describe('fingerprint', () => {
  it('computes SHA-256 in hexadecimal', async () => {
    expect(await sha256('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
  })

  it('normalizes to NFC and LF', () => {
    expect(normalizeText('Cafe\u0301\r\nbar\rbaz')).toBe('Café\nbar\nbaz')
  })

  it('changes with the text, the chunker options, the model id and the metadata, not with key order', () => {
    const chunking = { size: 100, overlap: 10 }
    const base = fingerprintSource(
      { documentId: 'd', text: 't', metadata: { a: 1, b: { c: [1, { e: 2, d: 3 }] } } },
      chunking,
      'm',
    )
    const reordered = fingerprintSource(
      { documentId: 'd', text: 't', metadata: { b: { c: [1, { d: 3, e: 2 }] }, a: 1 } },
      chunking,
      'm',
    )
    expect(reordered).toBe(base)
    const variants = [
      fingerprintSource({ documentId: 'd', text: 'u', metadata: { a: 1 } }, chunking, 'm'),
      fingerprintSource({ documentId: 'd', text: 't', metadata: { a: 2 } }, chunking, 'm'),
      fingerprintSource({ documentId: 'd', text: 't' }, chunking, 'm'),
      fingerprintSource({ documentId: 'd', text: 't' }, { size: 100, overlap: 11 }, 'm'),
      fingerprintSource({ documentId: 'd', text: 't' }, chunking, 'n'),
    ]
    expect(new Set([base, ...variants]).size).toBe(6)
  })
})
