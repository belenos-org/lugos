// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-CF1: the vendored fixture of the official conformance suite's client scenarios for MCP
// 2026-07-28 (ADR 0010, section 8) lists the applicable scenarios, each with the criterion whose
// test ports it, and every other required scenario as not applicable, with its reason.
import { describe, expect, it } from 'vitest'
import { AUTH_REASON, REQUIRED_CLIENT_SCENARIOS, SCENARIOS, SOURCE } from './scenarios.ts'

/** The applicable scenarios and the criteria of the M6 specification that port them. */
const PORTED = {
  tools_call: 'FR-CF2',
  'request-metadata': 'FR-CF2',
  'sep-2322-client-request-state': 'FR-CF3',
  'http-standard-headers': 'FR-CF4',
  'http-custom-headers': 'FR-CF4',
  'http-invalid-tool-headers': 'FR-CF4',
  'json-schema-ref-no-deref': 'FR-CF5',
}

describe('the conformance fixture', () => {
  it('FR-CF1: given a vendored fixture of the 2026-07-28 client scenarios and their checks, with its source (@modelcontextprotocol/conformance 0.2.0-alpha.12, requirements/2026-07-28.yaml and each scenario’s checks), when the fixture is read, then it lists the seven non-auth scenarios as applicable, each with the criterion whose test ports it and its checks, and every other required scenario as not applicable with its reason', () => {
    expect(SOURCE).toMatchObject({
      package: '@modelcontextprotocol/conformance',
      version: '0.2.0-alpha.12',
      requirements: 'requirements/2026-07-28.yaml',
      specVersion: '2026-07-28',
    })
    expect(SCENARIOS.map((item) => item.name)).toEqual(REQUIRED_CLIENT_SCENARIOS)
    expect(new Set(REQUIRED_CLIENT_SCENARIOS).size).toBe(REQUIRED_CLIENT_SCENARIOS.length)
    SCENARIOS.forEach((item, index) => {
      expect(item.requirement).toEqual({ file: SOURCE.requirements, line: 78 + index })
    })

    const applicable = SCENARIOS.flatMap((item) => (item.applicable ? [item] : []))
    expect(Object.fromEntries(applicable.map((item) => [item.name, item.criterion]))).toEqual(
      PORTED,
    )
    for (const item of applicable) {
      expect(item.at.file).toBe(SOURCE.scenarios)
      expect(item.description).not.toBe('')
      expect(item.checks.some((check) => check.scope === 'asserted')).toBe(true)
      const names = item.checks.map((check) => check.name)
      expect(new Set(names).size, `${item.name}: check names are unique`).toBe(names.length)
      for (const check of item.checks) {
        expect(check.id, `${item.name} ${check.name}`).not.toBe('')
        expect(check.description, `${item.name} ${check.name}`).not.toBe('')
        if (check.scope === 'skipped') expect(check.reason).not.toBe('')
      }
    }

    const notApplicable = SCENARIOS.flatMap((item) => (item.applicable ? [] : [item]))
    expect(notApplicable).toHaveLength(REQUIRED_CLIENT_SCENARIOS.length - applicable.length)
    for (const item of notApplicable) {
      expect(item.name.startsWith('auth/'), item.name).toBe(true)
      expect(item.reason).toBe(AUTH_REASON)
    }
    expect(AUTH_REASON).toContain('no OAuth')
  })
})
