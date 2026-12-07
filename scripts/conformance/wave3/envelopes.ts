// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The envelope fixture `governance/envelopes.json` (ADR 0021, section 3; FR-PRT4, FR-PRT12).
// `keys` are fixed AES-256 keys by key id, in hex. Each `sealed` case is the envelope the
// reference's cipher writes for `plaintext` (the `JSON.stringify` of the value) under the key
// `kid`, with the fixed 12-byte `iv` (hex) and the associated data `aad`, the UTF-8 of
// `JSON.stringify([1, kid, kind, tenant, id, field])` for its `place`; `tenant` null is a call
// without a tenant, and `""` the empty-string tenant, which the memory stores refuse but the
// cipher binds. `envelope` is the envelope's JSON text: a slot that holds a string (a
// conversation `input:<runId>`, an approval `reason` or `requestReason`) holds that text, any
// other slot the object it parses to. A journal field `journal:<key>` holds a `returned` value.
// `d9` marks the one object whose keys are not sorted (D-9). Each `lenient` case is an envelope
// the reference opens although it would write `written`: padded, spaced or in the standard
// alphabet (its `atob`, ADR 0021 fact 10). Each `tampered` case is refused with `code`.
//
// The generator seals through WebCrypto with the fixed IVs; then every case is opened through
// the reference's own `encrypted` over the memory stores, so a generator that drifted from the
// library fails, and `--check` does the same for the file on disk (`envelopeProblems`).
import { createHash } from 'node:crypto'
import type { JsonValue, RunRecord, SerializedRunState } from '@lugos/core'
import { encrypted, type KeyRing, type Scope } from '@lugos/governance'
import { memoryApprovalStore, memoryRunStore } from '@lugos/hitl'
import { fixedClock, memoryConversationStore } from '@lugos/testing'

const ENCRYPTED = 'packages/governance/test/acceptance/encrypted.test.ts'
const TITLE =
  'FR-GOV19: given two sealed records of each kind, when a ciphertext byte changes, a sealed value moves to another record, tenant, field or store kind, a key id names no key, a clear value stands where a sealed one is expected, and a durable run’s key ring rejects at a save point, then each read rejects store_decrypt_failed, or store_key_unavailable for the unknown key, and the run ends run_store_failed'

export type EnvelopePlace = {
  readonly kind: 'run' | 'approval' | 'conversation'
  readonly tenant: string | null
  readonly id: string
  readonly field: string
}
export type SealedCase = {
  readonly name: string
  readonly kid: string
  readonly iv: string
  readonly place: EnvelopePlace
  readonly aad: string
  readonly plaintext: string
  readonly envelope: string
  readonly d9?: true
}
export type LenientCase = {
  readonly name: string
  readonly place: EnvelopePlace
  readonly plaintext: string
  readonly envelope: string
  readonly written: string
}
export type TamperedCase = {
  readonly name: string
  readonly place: EnvelopePlace
  readonly envelope: string
  readonly code: 'store_decrypt_failed' | 'store_key_unavailable'
}
export type EnvelopeFile = {
  readonly fixture: 'envelopes'
  readonly version: 1
  readonly pin: string
  readonly source: string
  readonly title: string
  readonly keys: readonly { readonly kid: string; readonly key: string }[]
  readonly sealed: readonly SealedCase[]
  readonly lenient: readonly LenientCase[]
  readonly tampered: readonly TamperedCase[]
}

const utf8 = new TextEncoder()
const digest = (label: string) => createHash('sha256').update(label, 'utf8').digest()
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex')
const bytesOf = (text: string) => Uint8Array.from(Buffer.from(text, 'hex'))
const base64url = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url')

/** A key id with non-ASCII and control characters. */
const AWKWARD_KID = 'clé\u0001🔑'
/** The fixed keys: the SHA-256 of a label, so the file shows them and nothing draws them. */
const KEYS: readonly [string, Uint8Array][] = [
  ['k1', digest('lugos wave-3 key k1')],
  ['k2', digest('lugos wave-3 key k2')],
  [AWKWARD_KID, digest('lugos wave-3 key 3')],
  // The same key as k1 under another id: only the associated data tells them apart.
  ['k1-again', digest('lugos wave-3 key k1')],
]
/** An IV whose base64url holds `-` and `_`, so the standard alphabet differs from it. */
const URL_IV = '----____AAECAwQF'

const place = (
  kind: EnvelopePlace['kind'],
  tenant: string | null,
  id: string,
  field: string,
): EnvelopePlace => ({ kind, tenant, id, field })

/** The sealed values, each at its place under a key: sorted-key objects but the D-9 one. */
const SEALED: readonly {
  readonly name: string
  readonly kid: string
  readonly place: EnvelopePlace
  readonly value: JsonValue
  readonly d9?: true
}[] = [
  {
    name: 'a run state, sorted keys, tenant acme',
    kid: 'k1',
    place: place('run', 'acme', 'run-1', 'state'),
    value: { messages: [{ content: 'Hello', role: 'user' }], runId: 'run-1', step: 1 },
  },
  {
    name: 'a journal value, a number, no tenant',
    kid: 'k1',
    place: place('run', null, 'run-1', 'journal:run-1:1:0'),
    value: 42,
  },
  {
    name: 'a run end output, null, the empty-string tenant',
    kid: 'k2',
    place: place('run', '', 'run-2', 'end'),
    value: null,
  },
  {
    name: 'a run end output, a number ECMAScript writes with an exponent, tenant globex',
    kid: 'k2',
    place: place('run', 'globex', 'run-3', 'end'),
    value: 1e21,
  },
  {
    name: 'an approval input, sorted keys, tenant acme',
    kid: 'k1',
    place: place('approval', 'acme', 'req-1', 'input'),
    value: { amount: 12.5, to: 'ana@example.org', urgent: true },
  },
  {
    name: 'an approval reason, a string with non-ASCII, a line feed and U+2028, no tenant',
    kid: 'k2',
    place: place('approval', null, 'req-2', 'reason'),
    value: 'Refusé : hors budget ✓\n fin',
  },
  {
    name: 'an approval elicitation, sorted keys, tenant acme',
    kid: 'k1',
    place: place('approval', 'acme', 'req-3', 'elicitation'),
    value: {
      message: 'Pick one',
      requestedSchema: { properties: { pick: { type: 'string' } }, type: 'object' },
    },
  },
  {
    name: 'an approval stored run state under a non-ASCII kid, with an id holding control characters',
    kid: AWKWARD_KID,
    place: place('approval', 'acme', 'requête\t\u001f\u007f😀', 'state'),
    value: 'sealed under an awkward kid',
  },
  {
    name: 'a conversation input, a string, tenant acme',
    kid: 'k1',
    place: place('conversation', 'acme', 'conv-1', 'input:run-7'),
    value: 'What is the weather in Lyon?',
  },
  {
    name: 'a conversation output, sorted keys, no tenant',
    kid: 'k2',
    place: place('conversation', null, 'conv-1', 'output:run-7'),
    value: { answer: 'Sunny', sources: ['a', 'b'] },
  },
  {
    name: 'an approval content, keys not sorted (D-9)',
    kid: 'k1',
    place: place('approval', 'acme', 'req-4', 'content'),
    value: { zeta: 1, alpha: { b: 2, a: 1 } },
    d9: true,
  },
]

const aadOf = (kid: string, at: EnvelopePlace) =>
  JSON.stringify([1, kid, at.kind, at.tenant, at.id, at.field])

const keyBytes = (kid: string) => {
  const found = KEYS.find(([id]) => id === kid)?.[1]
  if (found === undefined) throw new Error(`no fixed key ${kid}`)
  return found
}

/** Seals `plaintext` at `at` through WebCrypto with `iv`: the envelope's JSON text. */
async function sealWith(
  kid: string,
  key: Uint8Array,
  iv: Uint8Array,
  at: EnvelopePlace,
  plaintext: string,
) {
  const cryptoKey = await crypto.subtle.importKey('raw', Uint8Array.from(key), 'AES-GCM', false, [
    'encrypt',
  ])
  const params = {
    name: 'AES-GCM',
    iv: Uint8Array.from(iv),
    tagLength: 128,
    additionalData: utf8.encode(aadOf(kid, at)),
  }
  const ct = new Uint8Array(await crypto.subtle.encrypt(params, cryptoKey, utf8.encode(plaintext)))
  return {
    iv: base64url(iv),
    ct: base64url(ct),
    text: JSON.stringify({ v: 1, kid, iv: base64url(iv), ct: base64url(ct) }),
  }
}

/** The fixed IV of the case `name`, `length` bytes long (12 unless a test plants another). */
const ivOf = (name: string, length: number) =>
  Uint8Array.from({ length }, (_, index) => digest(`lugos wave-3 iv ${name}`)[index % 32] ?? 0)

/** Whether a slot holds a string (sealed as the envelope's text) rather than a JSON value. */
const isTextSlot = (at: EnvelopePlace) =>
  (at.kind === 'conversation' && at.field.startsWith('input:')) ||
  (at.kind === 'approval' && (at.field === 'reason' || at.field === 'requestReason'))

/** The key type of a key ring: a WebCrypto key. */
type RingKey = Awaited<ReturnType<KeyRing['current']>>['key']

/** A key ring over the fixed keys of `keys`; the current key is k1. */
async function ringOf(keys: readonly { readonly kid: string; readonly key: string }[]) {
  const imported = new Map<string, RingKey>()
  for (const { kid, key } of keys) {
    imported.set(
      kid,
      await crypto.subtle.importKey('raw', bytesOf(key), 'AES-GCM', false, ['encrypt', 'decrypt']),
    )
  }
  const ring: KeyRing = {
    current() {
      const key = imported.get('k1')
      if (key === undefined) throw new Error('no key k1')
      return { id: 'k1', key }
    },
    byId: (id) => imported.get(id),
  }
  return ring
}

/** The empty tenant, kept apart by `rescoped`: the memory stores refuse `""` (ADR 0017). */
const EMPTY_TENANT = '\u0000the empty tenant'
const isEmptyScope = (value: unknown): value is Scope =>
  typeof value === 'object' && value !== null && 'tenant' in value && value.tenant === ''

/** `store` with the empty tenant stored under `EMPTY_TENANT`; `encrypted` still binds `""`. */
function rescoped<Store extends object>(store: Store): Store {
  return new Proxy(store, {
    get(target, property) {
      const member: unknown = Reflect.get(target, property)
      if (typeof member !== 'function') return member
      return (...args: unknown[]) =>
        member.apply(
          target,
          args.map((arg) => (isEmptyScope(arg) ? { ...arg, tenant: EMPTY_TENANT } : arg)),
        )
    },
  })
}

const FAR = 10 ** 12
const companionState = (runId: string): SerializedRunState => ({
  version: 1,
  runId,
  agent: 'assistant',
  messages: [{ role: 'user', content: [{ type: 'text', text: 'companion' }] }],
  step: 1,
  usage: { inputTokens: 1, outputTokens: 0 },
  pendingToolCalls: [],
  toolResults: [],
  approvals: [],
})

/**
 * Opens `envelope` at `at` through the reference's `encrypted` over the memory stores, as a
 * store holds it: the slot's opened value as JSON text. Its companion slots are sealed by
 * `encrypted` itself, then the slot is replaced in the inner store.
 */
async function openThroughEncrypted(
  ring: KeyRing,
  at: EnvelopePlace,
  envelope: string,
): Promise<string> {
  const clock = fixedClock(1_000)
  const scope: Scope | undefined = at.tenant === null ? undefined : { tenant: at.tenant }
  const slot: JsonValue = isTextSlot(at) ? envelope : JSON.parse(envelope)
  if (at.kind === 'run') {
    const sealing = rescoped(memoryRunStore<JsonValue>({ clock }))
    const reading = rescoped(memoryRunStore<JsonValue>({ clock }))
    const key = at.field.startsWith('journal:') ? at.field.slice('journal:'.length) : 'companion'
    const record: RunRecord = {
      runId: at.id,
      state: companionState(at.id),
      status: 'ended',
      end: { stopReason: 'end', output: 'companion' },
      version: 0,
      journal: [{ key, outcome: { type: 'returned', value: 'companion' } }],
    }
    await encrypted(sealing, { keys: ring }).create(record, scope)
    const held = await sealing.load(at.id, scope)
    if (held === undefined) throw new Error(`run ${at.id} was not stored`)
    const fields = ['state', 'end', `journal:${key}`]
    if (!fields.includes(at.field)) throw new Error(`no run slot ${at.field}`)
    const replaced = {
      ...held,
      ...(at.field === 'state' && { state: slot }),
      ...(at.field === 'end' && { end: { stopReason: 'end' as const, output: slot } }),
      ...(at.field === `journal:${key}` && {
        journal: [{ key, outcome: { type: 'returned' as const, value: slot } }],
      }),
    }
    await reading.create(replaced, scope)
    const opened = await encrypted(reading, { keys: ring }).load(at.id, scope)
    if (at.field === 'state') return JSON.stringify(opened?.state)
    if (at.field === 'end') {
      const end = opened?.end
      return JSON.stringify(end !== undefined && 'output' in end ? end.output : undefined)
    }
    const outcome = opened?.journal[0]?.outcome
    return JSON.stringify(outcome?.type === 'returned' ? outcome.value : undefined)
  }
  if (at.kind === 'approval') {
    const reading = rescoped(memoryApprovalStore<JsonValue, JsonValue>({ clock }))
    const store = encrypted(reading, { keys: ring })
    if (at.field === 'state') {
      await reading.saveRun(at.id, slot, scope)
      return JSON.stringify((await store.loadRun(at.id, scope))?.state)
    }
    const fields = ['input', 'editedInput', 'content', 'reason', 'requestReason', 'elicitation']
    if (!fields.includes(at.field)) throw new Error(`no approval slot ${at.field}`)
    await reading.put(
      {
        requestId: at.id,
        runId: 'run-companion',
        assignees: [],
        createdAt: 0,
        expiresAt: FAR,
        status: 'pending',
        version: 0,
        [at.field]: slot,
      },
      scope,
    )
    const opened: Record<string, unknown> = { ...(await store.get(at.id, scope)) }
    return JSON.stringify(opened[at.field])
  }
  const [side, ...rest] = at.field.split(':')
  const runId = rest.join(':')
  if (side !== 'input' && side !== 'output') throw new Error(`no conversation slot ${at.field}`)
  const sealing = rescoped(memoryConversationStore({ clock }))
  const reading = rescoped(memoryConversationStore({ clock }))
  await encrypted(sealing, { keys: ring }).append(
    at.id,
    { runId, input: 'companion', output: 'companion' },
    scope,
  )
  const [held] = await sealing.load(at.id, { last: 1 }, scope)
  if (held === undefined) throw new Error(`conversation ${at.id} was not stored`)
  const replaced =
    side === 'input'
      ? { ...held, input: typeof slot === 'string' ? slot : envelope }
      : { ...held, output: slot }
  await reading.append(at.id, replaced, scope)
  const [opened] = await encrypted(reading, { keys: ring }).load(at.id, { last: 1 }, scope)
  return JSON.stringify(side === 'input' ? opened?.input : opened?.output)
}

/** What `encrypted` does with `envelope` at `at`: the opened JSON text, or its error code. */
async function attempt(ring: KeyRing, at: EnvelopePlace, envelope: string) {
  return openThroughEncrypted(ring, at, envelope).then(
    (opened) => ({ opened }),
    (error: unknown) => ({
      code:
        typeof error === 'object' && error !== null && 'code' in error
          ? String(error.code)
          : String(error),
    }),
  )
}

/**
 * The problems of `file`: each sealed and lenient case must open through the reference's
 * `encrypted` to its plaintext, and each tampered case be refused with its code.
 */
export async function envelopeProblems(file: EnvelopeFile): Promise<string[]> {
  const ring = await ringOf(file.keys)
  const problems: string[] = []
  const opens = async (group: string, each: SealedCase | LenientCase) => {
    const outcome = await attempt(ring, each.place, each.envelope)
    if ('code' in outcome) {
      problems.push(
        `${group} "${each.name}": the reference's encrypted refuses it (${outcome.code})`,
      )
    } else if (outcome.opened !== each.plaintext) {
      problems.push(`${group} "${each.name}": the reference's encrypted opens ${outcome.opened}`)
    }
  }
  for (const each of file.sealed) await opens('sealed', each)
  for (const each of file.lenient) await opens('lenient', each)
  for (const each of file.tampered) {
    const outcome = await attempt(ring, each.place, each.envelope)
    const got = 'code' in outcome ? outcome.code : `a plaintext, ${outcome.opened}`
    if (got !== each.code) {
      problems.push(
        `tampered "${each.name}": the reference's encrypted gives ${got}, not ${each.code}`,
      )
    }
  }
  return problems
}

/** Replaces each character of `text` at the given index with `by`. */
const changeAt = (text: string, index: number) =>
  `${text.slice(0, index)}${text[index] === 'A' ? 'B' : 'A'}${text.slice(index + 1)}`
const withFields = (envelope: string, fields: Record<string, unknown>) =>
  JSON.stringify({ ...JSON.parse(envelope), ...fields })

/**
 * The envelope fixture, checked through the reference's `encrypted`; it rejects naming each case
 * that does not open, or is not refused, as the fixture says. `ivLength` plants a drift.
 */
export async function envelopeFixture(
  options: { readonly ivLength?: number; readonly pin?: string } = {},
): Promise<EnvelopeFile> {
  const ivLength = options.ivLength ?? 12
  const sealed: SealedCase[] = []
  for (const { name, kid, place: at, value, d9 } of SEALED) {
    const iv = ivOf(name, ivLength)
    const plaintext = JSON.stringify(value)
    const { text } = await sealWith(kid, keyBytes(kid), iv, at, plaintext)
    sealed.push({
      name,
      kid,
      iv: hex(iv),
      place: at,
      aad: aadOf(kid, at),
      plaintext,
      envelope: text,
      ...(d9 && { d9 }),
    })
  }

  // Lenient: the reference's `atob` takes padding, ASCII whitespace and the standard alphabet.
  const lenient: LenientCase[] = []
  const lenientAt = place('approval', 'acme', 'req-5', 'input')
  const urlIv = Uint8Array.from(Buffer.from(URL_IV, 'base64url'))
  const base = async (value: string) => {
    const plaintext = JSON.stringify(value)
    return { plaintext, ...(await sealWith('k1', keyBytes('k1'), urlIv, lenientAt, plaintext)) }
  }
  const padded = (ct: string) => `${ct}${'='.repeat((4 - (ct.length % 4)) % 4)}`
  const standard = (text: string) => text.replaceAll('-', '+').replaceAll('_', '/')
  for (const [value, pad] of [
    ['pads!', '='],
    ['pads', '=='],
  ] as const) {
    const { plaintext, iv, ct, text: written } = await base(value)
    if (padded(ct) !== `${ct}${pad}`) throw new Error(`the ct of ${value} takes no ${pad}`)
    lenient.push({
      name: `padded: the ct ends with ${pad}`,
      place: lenientAt,
      plaintext,
      envelope: JSON.stringify({ v: 1, kid: 'k1', iv, ct: padded(ct) }),
      written,
    })
  }
  {
    const { plaintext, iv, ct, text: written } = await base('spaced')
    const spaced = (text: string) =>
      ` \t${text.slice(0, 4)} ${text.slice(4, 8)}\n${text.slice(8, 12)}\r\n${text.slice(12, 16)}\f${text.slice(16)} `
    lenient.push({
      name: 'whitespace: spaces, tabs, line feeds, carriage returns and form feeds in the iv and the ct',
      place: lenientAt,
      plaintext,
      envelope: JSON.stringify({ v: 1, kid: 'k1', iv: spaced(iv), ct: spaced(ct) }),
      written,
    })
  }
  {
    const { plaintext, iv, ct, text: written } = await base('standard')
    if (standard(iv) === iv) throw new Error('the standard alphabet changes nothing')
    lenient.push({
      name: 'standard alphabet: + and / for - and _ in the iv and the ct',
      place: lenientAt,
      plaintext,
      envelope: JSON.stringify({ v: 1, kid: 'k1', iv: standard(iv), ct: standard(ct) }),
      written,
    })
  }
  {
    const { plaintext, iv, ct, text: written } = await base('pads!')
    lenient.push({
      name: 'standard alphabet and padded together',
      place: lenientAt,
      plaintext,
      envelope: JSON.stringify({ v: 1, kid: 'k1', iv: standard(iv), ct: padded(standard(ct)) }),
      written,
    })
  }

  // Tampered: a value of 8 characters seals 24 bytes, whose ct has no padding (length 32).
  const tamperedAt = place('run', 'acme', 'run-9', 'state')
  const target = JSON.stringify('tamper')
  const good = await sealWith('k1', keyBytes('k1'), ivOf('tampered', 12), tamperedAt, target)
  if (good.ct.length % 4 !== 0) throw new Error('the tampered base ct is padded')
  const unscoped = place('run', null, 'run-9', 'state')
  const bare = await sealWith('k1', keyBytes('k1'), ivOf('tampered', 12), unscoped, target)
  const longIv = await sealWith('k1', keyBytes('k1'), ivOf('tampered', 16), tamperedAt, target)
  const failed = 'store_decrypt_failed' as const
  const tamper = (
    name: string,
    envelope: string,
    at = tamperedAt,
    code: TamperedCase['code'] = failed,
  ): TamperedCase => ({
    name,
    place: at,
    envelope,
    code,
  })
  const tampered: TamperedCase[] = [
    tamper('ct: one character changed', withFields(good.text, { ct: changeAt(good.ct, 5) })),
    tamper('ct: shorter than the tag', withFields(good.text, { ct: good.ct.slice(0, 12) })),
    tamper(
      'ct: one character too many (length 1 mod 4)',
      withFields(good.text, { ct: `${good.ct}A` }),
    ),
    tamper(
      'ct: padding inside the text',
      withFields(good.text, { ct: `${good.ct.slice(0, 2)}=${good.ct.slice(3)}` }),
    ),
    tamper('IV length: 8 bytes', withFields(good.text, { iv: good.iv.slice(0, 11) })),
    tamper('IV length: 16 bytes, which WebCrypto opens', longIv.text),
    tamper(
      'unknown kid: no key has this id',
      withFields(good.text, { kid: 'retired' }),
      tamperedAt,
      'store_key_unavailable',
    ),
    tamper(
      'kid relabelled: another id for the same key',
      withFields(good.text, { kid: 'k1-again' }),
    ),
    tamper('moved: another id', good.text, place('run', 'acme', 'run-8', 'state')),
    tamper('moved: another tenant', good.text, place('run', 'globex', 'run-9', 'state')),
    tamper('moved: no tenant', good.text, place('run', null, 'run-9', 'state')),
    tamper('moved: the empty-string tenant', good.text, place('run', '', 'run-9', 'state')),
    tamper(
      'moved: sealed without a tenant, read under the empty-string tenant',
      bare.text,
      place('run', '', 'run-9', 'state'),
    ),
    tamper('moved: another field', good.text, place('run', 'acme', 'run-9', 'end')),
    tamper('moved: another store kind', good.text, place('approval', 'acme', 'run-9', 'state')),
    tamper(
      'outside both alphabets: * in the ct',
      withFields(good.text, { ct: `${good.ct.slice(0, 4)}*${good.ct.slice(5)}` }),
    ),
    tamper(
      'outside both alphabets: . in the iv',
      withFields(good.text, { iv: `.${good.iv.slice(1)}` }),
    ),
    tamper('not an envelope: version 2', withFields(good.text, { v: 2 })),
    tamper('not an envelope: no ct', JSON.stringify({ v: 1, kid: 'k1', iv: good.iv })),
    tamper(
      'not an envelope: text that is not JSON, in a text slot',
      'not an envelope',
      place('conversation', 'acme', 'conv-9', 'input:run-9'),
    ),
  ]

  const file: EnvelopeFile = {
    fixture: 'envelopes',
    version: 1,
    pin: options.pin ?? '',
    source: ENCRYPTED,
    title: TITLE,
    keys: KEYS.map(([kid, key]) => ({ kid, key: hex(key) })),
    sealed,
    lenient,
    tampered,
  }
  const problems = await envelopeProblems(file)
  if (problems.length > 0) throw new Error(`envelopes: ${problems.join('; ')}`)
  return file
}
