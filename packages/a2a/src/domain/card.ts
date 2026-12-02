// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The pure rules of the agent card (ADR 0011, section 7): what lugos reads from it, which
// interface it selects, which origin that interface may be on, and the tool's name.
import { LugosConfigError, LugosError } from '@lugos/core'

/** What the remote agent's card declares, as lugos read it at connection. */
export type A2aCardInfo = {
  readonly name: string
  readonly description?: string
  readonly version?: string
  /** The JSON-RPC 1.0 interface lugos selected: every message goes there. */
  readonly endpoint: {
    readonly url: string
    readonly protocolVersion: string
    readonly tenant?: string
  }
  /** The card's skills, untrusted text. */
  readonly skills: readonly { readonly name: string; readonly description?: string }[]
}

/** A JSON object, as read from the wire. */
export type JsonRecord = Readonly<Record<string, unknown>>

export const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** A non-empty string, else `undefined`. */
const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined

/** The names a model can call, the rule of MCP tool names. */
const NAME = /^[a-zA-Z0-9_-]{1,64}$/

export const unavailable = (message: string): LugosError =>
  new LugosError('a2a_unavailable', message)

/** A JSON-RPC interface at A2A 1.0; a patch number is ignored. */
const isJsonRpc10 = (entry: unknown): entry is JsonRecord =>
  isRecord(entry) &&
  entry.protocolBinding === 'JSONRPC' &&
  typeof entry.protocolVersion === 'string' &&
  /^1\.0(\.|$)/.test(entry.protocolVersion)

/** The card as lugos uses it; rejects with `a2a_unavailable` when it is not valid for lugos. */
export function readCard(card: unknown, at: string): A2aCardInfo {
  const name = isRecord(card) ? text(card.name) : undefined
  if (!isRecord(card) || name === undefined) {
    throw unavailable(`the agent card at ${at} is not a JSON object with a name`)
  }
  if (!Array.isArray(card.supportedInterfaces)) {
    throw unavailable(`the agent card at ${at} has no supportedInterfaces`)
  }
  const selected = card.supportedInterfaces.find(isJsonRpc10)
  if (selected === undefined) {
    throw unavailable(`the agent card at ${at} declares no JSON-RPC interface at A2A 1.0`)
  }
  const { url, protocolVersion, tenant } = selected
  if (typeof url !== 'string' || !URL.canParse(url)) {
    throw unavailable(`the agent card at ${at} declares an interface URL that is not absolute`)
  }
  const description = text(card.description)
  const version = text(card.version)
  const skills = (Array.isArray(card.skills) ? card.skills : []).flatMap((skill: unknown) => {
    const skillName = isRecord(skill) ? text(skill.name) : undefined
    if (!isRecord(skill) || skillName === undefined) return []
    const said = text(skill.description)
    return [{ name: skillName, ...(said !== undefined && { description: said }) }]
  })
  return {
    name,
    ...(description !== undefined && { description }),
    ...(version !== undefined && { version }),
    endpoint: {
      url,
      protocolVersion: String(protocolVersion),
      ...(text(tenant) !== undefined && { tenant: String(tenant) }),
    },
    skills,
  }
}

/** Refuses an endpoint off the card's origin that the caller did not list. */
export function checkOrigin(endpoint: string, base: URL, origins: readonly string[]): void {
  const { origin } = new URL(endpoint)
  if (origin !== base.origin && !origins.includes(origin)) {
    throw new LugosConfigError(
      `the agent card's endpoint is on ${origin}, not ${base.origin}: list it in origins to allow it`,
    )
  }
}

/** Refuses a tool name a model cannot call: lugos never rewrites a name. */
export function checkName(name: string): string {
  if (!NAME.test(name)) {
    throw new LugosConfigError(
      `the A2A tool name "${name}" does not match ${NAME.source}: give one with the name option`,
    )
  }
  return name
}

/** The card's description followed by each skill's name and description. */
export function describe({ description, skills }: A2aCardInfo): string {
  const lines = skills.map(
    (skill) => `- ${skill.name}${skill.description === undefined ? '' : `: ${skill.description}`}`,
  )
  return [description ?? '', ...(lines.length > 0 ? ['Skills:', ...lines] : [])].join('\n').trim()
}
