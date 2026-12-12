// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Who asked, which agent acts and who approved (ADR 0030, section 5): the parties of a run beside
// its state, the approver and the authorization on the approval, and all three in the tool.
import { LugosConfigError, type PartyRef, type RunParties } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { rightsLab } from '../support/rights.ts'

const parties: RunParties = {
  agent: { kind: 'agent', subject: 'spiffe://example.org/agents/refunds' },
  user: { kind: 'user', issuer: 'https://id.example.org', subject: '00u1' },
}
const approver: PartyRef = { kind: 'user', issuer: 'https://id.example.org', subject: '00u2' }
const authorization = { type: 'grant', reference: 'grant-17' }
const base64url = (value: unknown) =>
  btoa(JSON.stringify(value)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
const token = `${base64url({ alg: 'ES256', typ: 'JWT' })}.${base64url({ sub: '00u2' })}.c2lnbmF0dXJl`

const spaced = btoa('{ "alg": "none" }').replaceAll('=', '')

describe('the parties of a run and of an approval', () => {
  it('FR-STO16: given a run with parties, when it is stored, reloaded and answered with an approver and an authorization, then the parties sit beside the state, the approval record holds the two others, and all three arrive in the tool and in authorize, after a crash too', async () => {
    const lab = rightsLab({ calls: [['c1', 'ticket']], parties })
    const [request] = lab.asked(await lab.start())
    const stored = JSON.parse(JSON.stringify(await lab.records.load('id-1')))
    expect(stored.parties).toEqual(parties)
    expect(stored.state).not.toHaveProperty('parties')

    expect(await lab.answer({ answer: 'approved', approver, authorization })).toEqual(['ok'])
    const requestId = request?.requestId ?? ''
    expect(await lab.desk.get(requestId)).toMatchObject({
      answeredBy: 'u',
      approver,
      authorization,
    })
    await lab.resume('before authorize c1')
    await lab.resume()
    const approval = { requestId, approver, authorization, parties }
    expect(lab.checks.map((check) => check.request.approval)).toEqual([approval])
    expect(lab.effects.map((effect) => effect.approval)).toEqual([approval])
    expect((await lab.records.load('id-1'))?.parties).toEqual(parties)
  })

  it('given a denial with an approver, when it is recorded, then the record names who denied', async () => {
    const lab = rightsLab({ calls: [['c1', 'ticket']] })
    const [request] = lab.asked(await lab.start())
    await lab.answer({ answer: 'denied', approver })
    expect(await lab.desk.get(request?.requestId ?? '')).toMatchObject({
      status: 'denied',
      approver,
    })
  })

  it('given a denial with an approver, when the run resumes, then the answers it resumes with name who denied', async () => {
    const lab = rightsLab({ calls: [['c1', 'ticket']] })
    const [request] = lab.asked(await lab.start())
    await lab.answer({ answer: 'denied', reason: 'no', approver })
    expect(await lab.desk.resumeOptions('id-1')).toMatchObject({
      approvals: { [request?.requestId ?? '']: { answer: 'denied', reason: 'no', approver } },
    })
  })

  it('given no agent rights function, no parties and no approver, when an approved call runs, then ctx.approval still names the request', async () => {
    const lab = rightsLab({ calls: [['c1', 'ticket']], authorizes: false })
    const [request] = lab.asked(await lab.start())
    await lab.answer()
    await lab.resume()
    expect(lab.effects.map((effect) => effect.approval)).toEqual([
      { requestId: request?.requestId },
    ])
  })

  it('given a value shaped like a signed token, when it is given as a party, an approver or an authorization, then it is refused before anything is written; a host name or an opaque reference is not', async () => {
    const padded = [btoa('{"typ":"JWT","alg":"none"}'), btoa('{"sub":"00u2"}'), ''].join('.')
    expect(padded).toContain('=.')
    const bad = [
      ...[token, `Bearer ${token}`, `urn:x:${token}`],
      ...[`ghs_${token}`, `Bearer%20${token}`, padded],
      // Five parts (JWE), with no encrypted key, and a header with spaces.
      ...[`${base64url({ alg: 'dir', enc: 'A256GCM' })}..aXY.Y3Q.dGFn`, `${spaced}.e30.c2ln`],
    ]
    for (const subject of bad) {
      const agent: PartyRef = { kind: 'agent', subject }
      await expect(
        rightsLab({ calls: [['c1', 'ticket']], parties: { agent } }).start(),
      ).rejects.toThrow(LugosConfigError)
      await expect(
        rightsLab({ calls: [['c1', 'ticket']], parties: { ...parties, user: agent } }).start(),
      ).rejects.toThrow('a party holds a signed token, not a reference')
      const lab = rightsLab({ calls: [['c1', 'ticket']] })
      await lab.start()
      expect(
        await lab.answer({ answer: 'approved', approver: { ...approver, issuer: subject } }),
      ).toEqual(['invalid'])
      expect(await lab.answer({ answer: 'denied', approver: agent })).toEqual(['invalid'])
      expect(
        await lab.answer({
          answer: 'approved',
          authorization: { type: 'jwt', reference: subject },
        }),
      ).toEqual(['invalid'])
      expect(await lab.desk.queue({ assignee: 'u' })).toHaveLength(1)
    }
    const harmless = [
      ...['eyewitness-news.example.org.', 'eyJhbGciOi.cut.short', 'a.b.c'],
      ...[
        'urn:uuid:6ba7b810-9dad-11d1-80b4-00c04fd430c8',
        'spiffe://eu.prod.example.org/ns/eyes/sa/pay',
      ],
      // Base64 of JSON that is not the header of a token: an object without `alg`, and no object.
      ...[`${base64url({ id: 7 })}.1.2`, `${btoa('null')}.1.2`, `${btoa('"alg"')}.1.2`],
    ]
    for (const reference of harmless) {
      const lab = rightsLab({ calls: [['c1', 'ticket']] })
      await lab.start()
      expect(
        await lab.answer({ answer: 'approved', authorization: { type: 'grant', reference } }),
      ).toEqual(['ok'])
    }
  })

  it('given an authorization that is already past, when it is given with an answer, then the desk refuses the answer and the request stays pending', async () => {
    const lab = rightsLab({ calls: [['c1', 'ticket']] })
    await lab.start()
    const past = { ...authorization, validUntil: lab.clock.now() }
    expect(await lab.answer({ answer: 'approved', authorization: past })).toEqual(['invalid'])
    expect(await lab.desk.queue({ assignee: 'u' })).toHaveLength(1)
    const valid = { ...authorization, validUntil: lab.clock.now() + 1 }
    expect(await lab.answer({ answer: 'approved', authorization: valid })).toEqual(['ok'])
  })

  it('given an answer whose authorization has lapsed since, when the same answer is given again, then the desk returns its record: only a pending request refuses a past authorization', async () => {
    const lab = rightsLab({ calls: [['c1', 'ticket']] })
    const [request] = lab.asked(await lab.start())
    const given = {
      answer: 'approved',
      actor: 'u',
      authorization: { ...authorization, validUntil: lab.clock.now() + 1 },
    } as const
    const first = await lab.desk.answer(request?.requestId ?? '', given)
    lab.clock.set(lab.clock.now() + 1)
    expect(await lab.desk.answer(request?.requestId ?? '', given)).toEqual(first)
    expect(first).toMatchObject({ kind: 'ok' })
    const other = { ...given, input: { n: 2 } }
    expect((await lab.desk.answer(request?.requestId ?? '', other)).kind).toBe('conflict')
  })

  it('given long references, whatever they repeat, when they are checked for a signed token, then the answer comes at once', async () => {
    let spent = 0
    for (const part of ['e-', 'ey', 'ew=', 'ey.', 'eyJ', 'e', `${base64url({ id: 7 })}.`]) {
      const lab = rightsLab({ calls: [['c1', 'ticket']] })
      await lab.start()
      const subject = part.repeat(Math.ceil(200_000 / part.length))
      const started = performance.now()
      const kinds = await lab.answer({ answer: 'denied', approver: { kind: 'user', subject } })
      spent += performance.now() - started
      expect(kinds, part).toEqual(['ok'])
    }
    // Under a second here; the pattern this one replaced takes ten.
    expect(spent).toBeLessThan(4_000)
  }, 30_000)
})
