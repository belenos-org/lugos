// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Whether a history of the two stores is linearizable: whether some order of its operations, each
// inside its own start and end, explains every answer. This is the model the normal gate runs; the
// campaign asks Porcupine too, over a model written apart (scripts/porcupine/stores.go).

/** An operation of a history: `on` names the record it is about. */
export type Asked =
  | { readonly on: 'run'; readonly op: 'create'; readonly owner: string; readonly expires: number }
  | { readonly on: 'run' | 'state'; readonly op: 'load' }
  | {
      readonly on: 'run'
      readonly op: 'acquire'
      readonly version: number
      readonly owner: string
      readonly expires: number
      readonly now: number
    }
  | {
      readonly on: 'run'
      readonly op: 'write'
      readonly version: number
      readonly owner: string
      /** 0 releases the lease. */
      readonly expires: number
      /** The journal entry written, '' for none; its value is the writer's name. */
      readonly key: string
      /** The step of the state written, 0 for none. */
      readonly step: number
      readonly status: '' | 'running' | 'interrupted' | 'ended'
    }
  | { readonly on: 'approval'; readonly op: 'put' }
  | { readonly on: 'approval'; readonly op: 'get' }
  | {
      readonly on: 'approval'
      readonly op: 'answer'
      readonly version: number
      readonly status: 'approved' | 'denied'
    }
  | { readonly on: 'state'; readonly op: 'save'; readonly step: number }
  | { readonly on: 'state'; readonly op: 'claim'; readonly version: number }

/** A record as an answer shows it: the fields of its kind. */
export type Seen = {
  readonly version: number
  readonly status?: string
  readonly owner?: string
  readonly expires?: number
  readonly step?: number
  readonly journal?: Readonly<Record<string, string>>
  readonly by?: string
  readonly answeredBy?: string
  readonly claimed?: boolean
}
/** `unknown`: the change may be done, now or later. `busy`: it is not. */
export type Answer = { readonly kind: string; readonly held?: Seen }
type Operation = { who: string; asked: Asked; start: number; end: number; answer: Answer }

/** What the operation answers on `held`, and the record it leaves. */
function step(who: string, asked: Asked, held: Seen | undefined): readonly [Answer, Seen?] {
  if (asked.op === 'create') {
    if (held) return [{ kind: 'conflict' }]
    const { owner, expires } = asked
    return [{ kind: 'ok' }, { version: 0, status: 'running', owner, expires, step: 0, journal: {} }]
  }
  if (asked.op === 'put') {
    if (held) return [{ kind: 'conflict', held }]
    const next = { version: 0, status: 'pending', by: who, answeredBy: '' }
    return [{ kind: 'ok', held: next }, next]
  }
  if (asked.op === 'save') {
    return [{ kind: 'ok' }, { version: (held?.version ?? 0) + 1, claimed: false, step: asked.step }]
  }
  if (asked.op === 'write') {
    const { owner, version, expires, key, step: at, status } = asked
    if (held?.owner !== owner || held.version !== version || held.status === 'ended') {
      return [{ kind: 'lost' }]
    }
    const next = {
      ...held,
      owner: expires === 0 ? '' : owner,
      expires,
      step: at || held.step || 0,
      status: status || held.status || '',
      journal: key === '' ? (held.journal ?? {}) : { ...held.journal, [key]: who },
    }
    return [{ kind: 'ok' }, next]
  }
  if (held === undefined) return [{ kind: 'missing' }]
  if (asked.op === 'load' || asked.op === 'get') return [{ kind: 'ok', held }]
  let next: Seen
  if (asked.op === 'acquire') {
    if (held.status === 'ended' || (held.owner && asked.now < (held.expires ?? 0))) {
      return [{ kind: 'conflict', held }]
    }
    const { owner, expires } = asked
    next = { ...held, version: held.version + 1, status: 'running', owner, expires }
  } else if (asked.op === 'answer') {
    next = { ...held, version: held.version + 1, status: asked.status, answeredBy: who }
  } else {
    if (held.claimed) return [{ kind: 'conflict', held }]
    next = { ...held, claimed: true }
  }
  return held.version === asked.version
    ? [{ kind: 'ok', held: next }, next]
    : [{ kind: 'conflict', held }]
}

const sorted = (journal: Readonly<Record<string, string>> = {}) => Object.entries(journal).sort()
const text = ({ version, status, owner, expires, step, journal, by, answeredBy, claimed }: Seen) =>
  JSON.stringify([version, status, owner, expires, step, sorted(journal), by, answeredBy, claimed])
const same = (a: Answer, b: Answer) =>
  a.kind === b.kind && (a.held ? text(a.held) : '') === (b.held ? text(b.held) : '')

/** The records that `asked` can leave, given what it answered; none when the answer is wrong. */
function leaves({ who, asked, answer }: Operation, held: Seen | undefined): (Seen | undefined)[] {
  const [expected, next = held] = step(who, asked, held)
  if (answer.kind === 'busy') return [held]
  if (answer.kind === 'unknown') return next === held ? [held] : [held, next]
  return same(expected, answer) ? [next] : []
}

/** Tries every order that respects the starts and the ends, and no record twice. */
function explained(operations: readonly Operation[]): boolean {
  const tried = new Set<string>()
  const from = (done: ReadonlySet<Operation>, held: Seen | undefined): boolean => {
    const left = operations.filter((operation) => !done.has(operation))
    if (left.every(({ end }) => end === Number.POSITIVE_INFINITY)) return true
    const key = `${left.map(({ who }) => who)} ${held ? text(held) : ''}`
    if (tried.has(key)) return false
    tried.add(key)
    const first = Math.min(...left.map(({ end }) => end))
    return left.some(
      (operation) =>
        operation.start < first &&
        leaves(operation, held).some((next) => from(new Set([...done, operation]), next)),
    )
  }
  return from(new Set(), undefined)
}

/** Reads a common log, whose line numbers are the clock; names the records no order explains. */
export function unexplained(lines: readonly string[]): string[] {
  const operations = new Map<string, Operation>()
  for (const [line, json] of lines.entries()) {
    const event: { who: string } & Asked & Answer = JSON.parse(json)
    const started = operations.get(event.who)
    if (started === undefined) {
      const { who, ...asked } = event
      const never = { end: Number.POSITIVE_INFINITY, answer: { kind: 'unknown' } }
      operations.set(who, { who, asked, start: line, ...never })
    } else {
      started.answer = { kind: event.kind, ...(event.held && { held: event.held }) }
      if (event.kind !== 'unknown') started.end = line
    }
  }
  const all = [...operations.values()]
  return (['run', 'approval', 'state'] as const).filter(
    (on) => !explained(all.filter(({ asked }) => asked.on === on)),
  )
}
