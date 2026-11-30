// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-A4: the ModelPort contract, run against chat over cassettes written for its scenarios.
import { fileURLToPath } from 'node:url'
import { recordReplay } from '@lugos/testing'
import { modelPortContract } from '@lugos/testing/contracts'
import { describe, it } from 'vitest'
import { openAICompatible } from '../../src/index.ts'

const dirOf = (scenario: string) =>
  fileURLToPath(new URL(`../cassettes/contract/${scenario.replaceAll(' ', '-')}`, import.meta.url))

describe('openAICompatible chat contract', () => {
  for (const { name, run } of modelPortContract((scenario) =>
    openAICompatible({
      name: 'scaleway',
      baseURL: 'https://api.example.invalid/v1',
      apiKey: () => 'test-key',
      fetch: recordReplay({ dir: dirOf(scenario.name), mode: 'replay' }),
    }).chat('mistral-small-3.2-24b-instruct-2506'),
  )) {
    it(
      `FR-A4: given the provider over contract cassettes, when the contract case "${name}" runs, then it passes`,
      run,
    )
  }
})
