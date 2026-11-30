// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-9: the CI definition pins what it runs, never publishes and checks the DCO.
import { describe, expect, it } from 'vitest'
import { checkImagePins, checkWorkflow } from '../lib/workflow.ts'

const SHA = '3d3c42e5aac5ba805825da76410c181273ba90b1'
const DIGEST = `sha256:${'b'.repeat(64)}`
const workflow = `
on:
  push:
    branches: [main]
  pull_request:
jobs:
  dco:
    steps:
      - uses: actions/checkout@${SHA} # v7.0.1
      - run: scripts/ci-local.sh dco
`

describe('checkWorkflow', () => {
  it('accepts a pinned workflow with a DCO job on push and pull request', () => {
    expect(checkWorkflow(workflow)).toEqual([])
  })

  it('refuses an action that is not pinned by commit SHA', () => {
    expect(checkWorkflow(workflow.replace(`@${SHA}`, '@v7'))).toEqual([
      'action "actions/checkout@v7" is not pinned by a 40-character commit SHA',
    ])
  })

  it('refuses every publish command', () => {
    for (const command of [
      'npm publish',
      'bun publish --access public',
      'bunx changeset publish',
    ]) {
      expect(checkWorkflow(`${workflow}      - run: ${command}\n`), command).toEqual([
        `publish command found: "${command}"`,
      ])
    }
  })

  it('refuses a workflow that does not run on both push and pull_request', () => {
    expect(checkWorkflow(workflow.replace('  pull_request:\n', ''))).toEqual([
      'workflow must run on push and pull_request',
    ])
  })

  it('refuses a workflow without the DCO job', () => {
    expect(checkWorkflow(workflow.replace('scripts/ci-local.sh dco', 'echo'))).toEqual([
      'workflow must run "scripts/ci-local.sh dco"',
    ])
  })
})

describe('checkImagePins', () => {
  it('accepts an image pinned by tag and digest', () => {
    expect(checkImagePins(`IMAGE='docker.io/oven/bun:1.4.5-slim@${DIGEST}'`)).toEqual([])
  })

  it('refuses an unpinned image in a variable, a container, an image key or a docker action', () => {
    expect(checkImagePins("BUN_IMAGE='oven/bun:latest'")).toEqual([
      'image "oven/bun:latest" is not pinned by digest',
    ])
    expect(checkImagePins('    container: node:22')).toEqual([
      'image "node:22" is not pinned by digest',
    ])
    expect(checkImagePins('      image: postgres:17')).toEqual([
      'image "postgres:17" is not pinned by digest',
    ])
    expect(checkWorkflow(`${workflow}      - uses: docker://alpine:3\n`)).toEqual([
      'image "alpine:3" is not pinned by digest',
    ])
  })

  it('accepts a pinned image in a container block', () => {
    expect(checkImagePins(`    container:\n      image: node:22@${DIGEST}\n`)).toEqual([])
  })

  it('accepts a docker action pinned by digest', () => {
    expect(checkWorkflow(`${workflow}      - uses: docker://alpine:3@${DIGEST}\n`)).toEqual([])
  })

  it('refuses an image without a digest', () => {
    expect(checkImagePins("IMAGE='docker.io/oven/bun:1.4.5-slim'")).toEqual([
      'image "docker.io/oven/bun:1.4.5-slim" is not pinned by digest',
    ])
  })
})
