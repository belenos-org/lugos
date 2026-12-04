// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/faults-rust.ts <name> [--check] [--only <id,id>] [--out <report.json>]
//        bun scripts/faults-rust.ts --summary <report.md> <report.json>...
// FR-LANG39 (Rust part; ADR 0018, section 10): plants each fault of scripts/faults/rust/<name>.json
// alone in rust/<name>/src/, runs the crate's tests (`cargo test -p lugos-<name>`, offline and
// locked), records which tests failed, and restores the source, also on SIGINT and SIGTERM. With
// `--check`, it only checks the catalogue (`scripts/lib/faults-rust.ts`). `--summary` writes the
// Markdown report from the JSON reports. Run it in the Rust image
// (`scripts/ci-local.sh faults rust <name>`), alone in its tree: it edits the sources in place.
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { catalogueProblems, parseCargoFailures, type RustFault } from './lib/faults-rust.ts'

const root = process.cwd()
const option = (name: string) => {
  const at = process.argv.indexOf(name)
  return at === -1 ? undefined : process.argv[at + 1]
}

type Report = {
  id: string
  translates: string
  guarantee: string
  outcome: 'caught' | 'survived' | 'build-error'
  failures: string[]
}
type ReportFile = {
  package: string
  language: 'rust'
  reports: Report[]
  reasons: { translates: string; reason: string }[]
}

if (process.argv[2] === '--summary') {
  const [out, ...inputs] = process.argv.slice(3)
  if (out === undefined || inputs.length === 0) {
    console.error('faults-rust: usage: --summary <report.md> <report.json>...')
    process.exit(2)
  }
  const files: ReportFile[] = inputs.map((path) => JSON.parse(readFileSync(path, 'utf8')))
  const lines = [
    '# M15 — the Rust fault catalogues (FR-LANG39)',
    '',
    'Each catalogue `scripts/faults/rust/<name>.json` translates the reference catalogue `scripts/faults/<name>.json` (M10): every reference fault that the reference tests catch has a planted Rust fault that names it, or a reason why Rust has no counterpart. `scripts/ci-local.sh faults rust <name>` plants each fault alone in the crate source, runs `cargo test -p lugos-<name>` on the MSRV toolchain, and restores the source. This report is written by `bun scripts/faults-rust.ts --summary` from the JSON reports next to it.',
    '',
    '| Crate | Planted | Caught | Survived | Build errors | Reference faults with a reason |',
    '|---|---|---|---|---|---|',
  ]
  for (const file of files) {
    const count = (outcome: string) => file.reports.filter((r) => r.outcome === outcome).length
    lines.push(
      `| \`lugos-${file.package}\` | ${file.reports.length} | ${count('caught')} | ${count('survived')} | ${count('build-error')} | ${file.reasons.length} |`,
    )
  }
  for (const file of files) {
    lines.push('', `## \`lugos-${file.package}\``, '')
    const open = file.reports.filter((report) => report.outcome !== 'caught')
    lines.push(
      open.length === 0
        ? `Every planted fault is caught (${file.reports.length}).`
        : `Not caught: ${open.map((report) => `\`${report.id}\` (${report.outcome})`).join(', ')}.`,
    )
    if (file.reasons.length > 0) {
      lines.push('', '| Reference fault | Why it has no Rust counterpart |', '|---|---|')
      for (const { translates, reason } of file.reasons)
        lines.push(`| \`${translates}\` | ${reason.replace(/\|/g, '\\|')} |`)
    }
  }
  writeFileSync(out, `${lines.join('\n')}\n`)
  process.exit(0)
}

const name = process.argv[2]
if (name === undefined || name.startsWith('-')) {
  console.error(
    'faults-rust: usage: bun scripts/faults-rust.ts <name> [--check] [--only <ids>] [--out <file>]',
  )
  process.exit(2)
}
const catalogue: RustFault[] = JSON.parse(
  readFileSync(join(root, 'scripts/faults/rust', `${name}.json`), 'utf8'),
)
const problems = catalogueProblems(root, name, catalogue)
for (const problem of problems) console.error(`faults-rust: ${name}: ${problem}`)
if (problems.length > 0) process.exit(1)
const planted = catalogue.filter((fault) => fault.reason === undefined)
const reasons = catalogue.flatMap((fault) =>
  fault.reason === undefined ? [] : [{ translates: fault.translates, reason: fault.reason }],
)
console.log(`faults-rust: ${name}: ${planted.length} planted faults, ${reasons.length} reasons`)
if (process.argv.includes('--check')) process.exit(0)

const only = option('--only')
const selected =
  only === undefined ? planted : planted.filter((fault) => only.split(',').includes(fault.id ?? ''))

const test = () => {
  // One stream, so that each test result follows the `Running` line of its test binary.
  const command = `exec timeout -s KILL 600 cargo test --offline --locked --manifest-path rust/Cargo.toml -p lugos-${name} --no-fail-fast 2>&1`
  const result = spawnSync('sh', ['-c', command], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  })
  const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`
  const built = !/error(\[E\d+\])?: could not compile|^error\[E\d+\]/m.test(output)
  const failures = parseCargoFailures(output)
  if (result.status === 137) failures.push('(timeout after 600 s)')
  return { status: result.status, built, failures }
}

const originals = new Map(
  selected.map((fault) => [fault.file ?? '', readFileSync(join(root, fault.file ?? ''), 'utf8')]),
)
const restore = () => {
  for (const [file, text] of originals) writeFileSync(join(root, file), text)
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    restore()
    process.exit(130)
  })
}

const clean = test()
if (clean.status !== 0) {
  console.error(
    `faults-rust: ${name}: the suite fails before any fault is planted: ${clean.failures.join('; ')}`,
  )
  process.exit(1)
}
const reports: Report[] = []
try {
  for (const fault of selected) {
    const path = join(root, fault.file ?? '')
    const original = originals.get(fault.file ?? '') ?? ''
    let report: Report
    try {
      writeFileSync(
        path,
        original.replace(fault.find ?? '', () => fault.replace ?? ''),
      )
      const result = test()
      const outcome = !result.built ? 'build-error' : result.status === 0 ? 'survived' : 'caught'
      report = {
        id: fault.id ?? '',
        translates: fault.translates,
        guarantee: fault.guarantee ?? '',
        outcome,
        failures: result.failures,
      }
    } finally {
      writeFileSync(path, original)
    }
    reports.push(report)
    console.log(
      `faults-rust: ${name}: ${report.id}: ${report.outcome}${report.failures.length > 0 ? ` (${report.failures.length} failing test(s))` : ''}`,
    )
  }
} finally {
  restore()
}
const count = (outcome: string) => reports.filter((report) => report.outcome === outcome).length
console.log(
  `faults-rust: ${name}: ${reports.length} fault(s): ${count('caught')} caught, ${count('survived')} survived, ${count('build-error')} build error(s)`,
)
const out = option('--out')
if (out !== undefined) {
  const file: ReportFile = { package: name, language: 'rust', reports, reasons }
  writeFileSync(out, `${JSON.stringify(file, null, 2)}\n`)
}
process.exitCode = count('caught') === reports.length ? 0 : 1
