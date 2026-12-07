// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The AES-256-GCM vectors `governance/aes-256-gcm-cavp.json` (ADR 0021, section 3; FR-PRT13):
// the records of the NIST CAVP excerpts under `conformance/cavp/` (96-bit IVs, 128-bit tags,
// non-empty associated data), in hex, each checked through WebCrypto before it is written:
// an encrypt vector seals `pt` to `ct` and `tag`; a decrypt vector opens to `pt`, or fails
// when `pt` is null (the file's `FAIL`). The excerpts are a work of the United States
// Government, outside copyright there; the licence file beside the fixture says so.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

export const CAVP_SOURCE =
  'https://csrc.nist.gov/CSRC/media/Projects/Cryptographic-Algorithm-Validation-Program/documents/mac/gcmtestvectors.zip'
const ARCHIVE_SHA256 = 'f9fc479e134cde2980b3bb7cddbcb567b2cd96fd753835243ed067699f26a023'
const RETRIEVED = '2026-12-07'
const FILES = ['gcmEncryptExtIV256.rsp', 'gcmDecrypt256.rsp'] as const

export type CavpVector = {
  readonly file: (typeof FILES)[number]
  readonly ptBits: number
  readonly aadBits: number
  readonly count: number
  readonly key: string
  readonly iv: string
  readonly aad: string
  readonly pt: string | null
  readonly ct: string
  readonly tag: string
}

/** The records of an `.rsp` text: its bracketed section values, then each `Count` block. */
export function parseRsp(file: CavpVector['file'], text: string): CavpVector[] {
  const vectors: CavpVector[] = []
  const section: Record<string, number> = {}
  let record: Record<string, string> | undefined
  const close = () => {
    if (record === undefined) return
    const { Count, Key, IV, AAD, PT, CT, Tag } = record
    if (Count === undefined || Key === undefined || IV === undefined || CT === undefined) {
      throw new Error(`${file}: an incomplete record`)
    }
    if (AAD === undefined || Tag === undefined) throw new Error(`${file}: an incomplete record`)
    if (section.IVlen !== 96 || section.Taglen !== 128 || !((section.AADlen ?? 0) > 0)) {
      throw new Error(`${file}: Count ${Count} is outside the excerpt's sections`)
    }
    vectors.push({
      file,
      ptBits: section.PTlen ?? -1,
      aadBits: section.AADlen ?? -1,
      count: Number(Count),
      key: Key,
      iv: IV,
      aad: AAD,
      pt: 'FAIL' in record ? null : (PT ?? ''),
      ct: CT,
      tag: Tag,
    })
    record = undefined
  }
  for (const line of text.split('\n')) {
    if (line.startsWith('#')) continue
    const bracketed = /^\[(\w+) = (\d+)\]$/.exec(line)
    if (bracketed) {
      close()
      section[bracketed[1] ?? ''] = Number(bracketed[2])
      continue
    }
    if (line.trim() === '') {
      close()
      continue
    }
    if (line === 'FAIL') {
      if (record === undefined) throw new Error(`${file}: FAIL outside a record`)
      record.FAIL = ''
      continue
    }
    const field = /^(\w+) = ?([0-9a-f]*)$/.exec(line)
    if (field === null) throw new Error(`${file}: unreadable line ${JSON.stringify(line)}`)
    if (field[1] === 'Count') close()
    record ??= {}
    record[field[1] ?? ''] = field[2] ?? ''
  }
  close()
  return vectors
}

const bytes = (hex: string) => Uint8Array.from(Buffer.from(hex, 'hex'))
const hexOf = (buffer: ArrayBuffer) => Buffer.from(buffer).toString('hex')

/** Fails naming the vector unless WebCrypto gives what it says. */
async function checkVector(vector: CavpVector): Promise<void> {
  const where = `${vector.file} PTlen ${vector.ptBits} AADlen ${vector.aadBits} Count ${vector.count}`
  const key = await crypto.subtle.importKey('raw', bytes(vector.key), 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ])
  const params = {
    name: 'AES-GCM',
    iv: bytes(vector.iv),
    additionalData: bytes(vector.aad),
    tagLength: 128,
  }
  const opened = await crypto.subtle
    .decrypt(params, key, bytes(vector.ct + vector.tag))
    .then(hexOf, () => null)
  if (opened !== vector.pt) throw new Error(`CAVP ${where}: WebCrypto opens ${opened}`)
  if (vector.pt !== null) {
    const sealed = hexOf(await crypto.subtle.encrypt(params, key, bytes(vector.pt)))
    if (sealed !== vector.ct + vector.tag)
      throw new Error(`CAVP ${where}: WebCrypto seals ${sealed}`)
  }
}

/** The fixture and its licence file, from the excerpts under `conformance/cavp/`. */
export async function cavpFiles(repository: string, pin: string): Promise<Map<string, string>> {
  const vectors: CavpVector[] = []
  for (const file of FILES) {
    const text = await readFile(join(repository, 'conformance/cavp', file), 'utf8')
    vectors.push(...parseRsp(file, text))
  }
  for (const vector of vectors) await checkVector(vector)
  const fixture = {
    fixture: 'aes-256-gcm-cavp',
    version: 1,
    pin,
    source: CAVP_SOURCE,
    archiveSha256: ARCHIVE_SHA256,
    retrieved: RETRIEVED,
    files: [...FILES],
    excerpt: 'conformance/cavp/',
    licence:
      'NIST-PD: a work of the United States Government, not subject to copyright protection in the United States (17 U.S.C. 105); see aes-256-gcm-cavp.json.license',
    vectors,
  }
  const licence = [
    'SPDX-FileCopyrightText: National Institute of Standards and Technology (NIST), a work of the United States Government',
    'SPDX-License-Identifier: NIST-PD',
    '',
    `The vectors of aes-256-gcm-cavp.json are an excerpt of ${FILES.join(' and ')} from the NIST`,
    `Cryptographic Algorithm Validation Program's GCM test vectors, ${CAVP_SOURCE},`,
    `retrieved on ${RETRIEVED}. They are a work of the United States Government and are not subject`,
    'to copyright protection in the United States (17 U.S.C. 105). The generator of lugos writes',
    'this file from conformance/cavp/ (scripts/conformance/wave3/cavp.ts).',
    '',
  ].join('\n')
  return new Map([
    ['aes-256-gcm-cavp.json', `${JSON.stringify(fixture, null, 2)}\n`],
    ['aes-256-gcm-cavp.json.license', licence],
  ])
}
