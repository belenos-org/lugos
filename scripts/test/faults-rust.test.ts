// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG39 (Rust part; ADR 0018, section 10): a Rust fault catalogue translates the reference's.
// Each entry names the reference fault it translates (or `none`) and either plants a source
// replacement in the crate, or gives the reason the reference fault has no counterpart. The
// cargo runs themselves happen in the Rust image (`scripts/ci-local.sh faults rust <name>`).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { catalogueProblems, parseCargoFailures, type RustFault } from '../lib/faults-rust.ts'

let root = ''
afterEach(() => rmSync(root, { recursive: true, force: true }))

function plant(): string {
  root = mkdtempSync(join(tmpdir(), 'lugos-faults-rust-'))
  const put = (path: string, text: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  put(
    'rust/tools/src/lib.rs',
    'pub fn double(x: i32) -> i32 { x * 2 }\npub fn one() -> i32 { 1 }\n',
  )
  put('rust/core/src/lib.rs', 'pub fn double(x: i32) -> i32 { x * 2 }\n')
  put(
    'scripts/faults/tools.json',
    JSON.stringify([
      { id: 'caught-a', file: 'x', find: 'a', replace: 'b', guarantee: 'A.' },
      { id: 'caught-b', file: 'x', find: 'a', replace: 'b', guarantee: 'B.' },
      { id: 'survived-c', file: 'x', find: 'a', replace: 'b', guarantee: 'C.' },
    ]),
  )
  put(
    'docs/context/usage/tools.final.json',
    JSON.stringify({
      reports: [
        { id: 'caught-a', outcome: 'caught' },
        { id: 'caught-b', outcome: 'caught' },
        { id: 'survived-c', outcome: 'survived' },
      ],
    }),
  )
  return root
}

const planted: RustFault = {
  id: 'double-adds',
  translates: 'caught-a',
  file: 'rust/tools/src/lib.rs',
  find: 'x * 2',
  replace: 'x + 2',
  guarantee: 'double doubles.',
}

describe('catalogueProblems', () => {
  it('FR-LANG39: given a catalogue that translates or gives a reason for every caught reference fault, with each find text once in the crate source, when it is checked, then it has no problem', () => {
    const path = plant()
    const catalogue: RustFault[] = [
      planted,
      { translates: 'caught-b', reason: 'Rust has no such thing.' },
      { ...planted, id: 'one-is-two', translates: 'none', find: '{ 1 }', replace: '{ 2 }' },
    ]
    expect(catalogueProblems(path, 'tools', catalogue)).toEqual([])
  })

  it('FR-LANG39: given a caught reference fault neither translated nor given a reason, when the catalogue is checked, then it fails naming the reference fault; a survived reference fault needs neither', () => {
    const path = plant()
    expect(catalogueProblems(path, 'tools', [planted])).toEqual([
      'caught-b: a reference fault the reference tests catch has no translated fault and no reason',
    ])
  })

  it('FR-LANG39: given entries with a find text absent, repeated or outside the crate source, an unknown reference id, a reason with a find text, a duplicate id or an empty reason, when the catalogue is checked, then each fails naming the entry', () => {
    const path = plant()
    const catalogue: RustFault[] = [
      planted,
      { ...planted, id: 'absent', find: 'x * 3' },
      { ...planted, id: 'repeated', find: 'pub fn' },
      { ...planted, id: 'outside', file: 'rust/core/src/lib.rs' },
      { ...planted, id: 'unknown', translates: 'no-such-fault' },
      { ...planted, id: 'double-adds' },
      { translates: 'caught-b', reason: 'A reason.', find: 'x' } as RustFault,
      { translates: 'caught-b', reason: ' ' },
    ]
    expect(catalogueProblems(path, 'tools', catalogue)).toEqual([
      'absent: rust/tools/src/lib.rs does not contain its find text',
      'repeated: rust/tools/src/lib.rs contains its find text 2 times, expected once',
      'outside: rust/core/src/lib.rs is not under rust/tools/src/',
      'unknown: translates no-such-fault, which scripts/faults/tools.json does not list',
      'double-adds: the id is used twice',
      'caught-b: a reason entry plants nothing: it has no id, file, find or replace',
      'caught-b: a reason entry needs a reason',
      'caught-b: a reference fault the reference tests catch has no translated fault and no reason',
    ])
  })
})

describe('parseCargoFailures', () => {
  it('given cargo test output with failures in two test binaries, when it is parsed, then each failed test is named by its binary and its function', () => {
    const output = [
      '     Running tests/acceptance_budgets.rs (target/debug/deps/acceptance_budgets-1)',
      'test the_limit_holds ... ok',
      'test the_step_limit_ends_the_run ... FAILED',
      '     Running tests/usage_cancel_a_run.rs (target/debug/deps/usage_cancel_a_run-2)',
      'test an_abort_ends_the_run ... FAILED',
      'failures:',
      '    the_step_limit_ends_the_run',
    ].join('\n')
    expect(parseCargoFailures(output)).toEqual([
      'acceptance_budgets::the_step_limit_ends_the_run',
      'usage_cancel_a_run::an_abort_ends_the_run',
    ])
  })
})
