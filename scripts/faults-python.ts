// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/faults-python.ts <name> [--check] [--only <id,id>] [--out <report.json>]
//        bun scripts/faults-python.ts --summary <report.md> <report.json>...
// FR-LANG39 (Python part; ADR 0018, section 10): plants each fault of
// scripts/faults/python/<name>.json alone, runs the package's unittest suite, records which tests
// failed, and restores the source. The faults are planted in a copy of `python/<name>/src` in the
// container's temporary folder, which PYTHONPATH puts before the editable install, so the tree is
// never edited, holds no second copy of a package for pyright to find, and runs of different
// packages may proceed side by side. With `--check`, it only checks
// the catalogue (`scripts/lib/faults-python.ts`). `--summary` writes the Markdown report from the
// JSON reports. Run it in the uv 3.11 image (`scripts/ci-local.sh faults python <name>`).
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { catalogueProblems, type PythonFault, parseUnittestFailures } from './lib/faults-python.ts'

const root = process.cwd()
const option = (name: string) => {
  const at = process.argv.indexOf(name)
  return at === -1 ? undefined : process.argv[at + 1]
}

type Report = {
  id: string
  translates: string
  guarantee: string
  outcome: 'caught' | 'survived'
  failures: string[]
}
type ReportFile = {
  package: string
  language: 'python'
  reports: Report[]
  reasons: { translates: string; reason: string }[]
}

if (process.argv[2] === '--summary') {
  const [out, ...inputs] = process.argv.slice(3)
  if (out === undefined || inputs.length === 0) {
    console.error('faults-python: usage: --summary <report.md> <report.json>...')
    process.exit(2)
  }
  const files: ReportFile[] = inputs.map((path) => JSON.parse(readFileSync(path, 'utf8')))
  const lines = [
    '# M15 — the Python fault catalogues (FR-LANG39)',
    '',
    "Each catalogue `scripts/faults/python/<name>.json` translates the reference catalogue `scripts/faults/<name>.json` (M10): every reference fault that the reference tests catch has a planted Python fault that names it, or a reason why Python has no counterpart. `scripts/ci-local.sh faults python <name>` plants each fault alone in a copy of the package source, runs the package's `unittest` suite on 3.11 against it, and never edits the tree. This report is written by `bun scripts/faults-python.ts --summary` from the JSON reports next to it.",
    '',
    '| Package | Planted | Caught | Survived | Reference faults with a reason |',
    '|---|---|---|---|---|',
  ]
  for (const file of files) {
    const count = (outcome: string) => file.reports.filter((r) => r.outcome === outcome).length
    lines.push(
      `| \`lugos-${file.package}\` | ${file.reports.length} | ${count('caught')} | ${count('survived')} | ${file.reasons.length} |`,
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
      lines.push('', '| Reference fault | Why it has no Python counterpart |', '|---|---|')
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
    'faults-python: usage: bun scripts/faults-python.ts <name> [--check] [--only <ids>] [--out <file>]',
  )
  process.exit(2)
}
const catalogue: PythonFault[] = JSON.parse(
  readFileSync(join(root, 'scripts/faults/python', `${name}.json`), 'utf8'),
)
const problems = catalogueProblems(root, name, catalogue)
for (const problem of problems) console.error(`faults-python: ${name}: ${problem}`)
if (problems.length > 0) process.exit(1)
const planted = catalogue.filter((fault) => fault.reason === undefined)
const reasons = catalogue.flatMap((fault) =>
  fault.reason === undefined ? [] : [{ translates: fault.translates, reason: fault.reason }],
)
console.log(`faults-python: ${name}: ${planted.length} planted faults, ${reasons.length} reasons`)
if (process.argv.includes('--check')) process.exit(0)

const only = option('--only')
const selected =
  only === undefined ? planted : planted.filter((fault) => only.split(',').includes(fault.id ?? ''))

// The copy of the package source, private to this process.
const source = join(root, 'python', name, 'src')
const copy = mkdtempSync(join(tmpdir(), `lugos-faults-${name}-`))
cpSync(source, copy, { recursive: true, filter: (path) => !path.includes('__pycache__') })
const removeCopy = () => rmSync(copy, { recursive: true, force: true })
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    removeCopy()
    process.exit(130)
  })
}
const module = `lugos.${name.replaceAll('-', '_')}`
const python = join(root, 'python', '.venv', 'bin', 'python')
const env = { ...process.env, PYTHONPATH: copy, PYTHONDONTWRITEBYTECODE: '1' }

const test = () => {
  const result = spawnSync(python, ['-m', 'unittest', 'discover', '-s', 'tests', '-t', '.'], {
    cwd: join(root, 'python', name),
    env,
    encoding: 'utf8',
    timeout: 180_000,
    maxBuffer: 256 * 1024 * 1024,
  })
  const failures = parseUnittestFailures(`${result.stdout ?? ''}\n${result.stderr ?? ''}`)
  if (result.status === null) failures.push('(timeout after 180 s)')
  return { status: result.status ?? 1, failures }
}

let exitCode = 0
try {
  const where = spawnSync(python, ['-c', `import ${module}; print(${module}.__file__)`], {
    cwd: join(root, 'python', name),
    env,
    encoding: 'utf8',
  })
  if (!where.stdout.startsWith(copy)) {
    console.error(
      `faults-python: ${name}: ${module} is not imported from the copy: ${where.stdout}`,
    )
    process.exit(1)
  }
  const clean = test()
  if (clean.status !== 0) {
    console.error(
      `faults-python: ${name}: the suite fails before any fault is planted: ${clean.failures.join('; ')}`,
    )
    process.exit(1)
  }
  const reports: Report[] = []
  for (const fault of selected) {
    const file = fault.file ?? ''
    const path = join(copy, file.slice(`python/${name}/src/`.length))
    const original = readFileSync(path, 'utf8')
    let report: Report
    try {
      writeFileSync(
        path,
        original.replace(fault.find ?? '', () => fault.replace ?? ''),
      )
      const result = test()
      report = {
        id: fault.id ?? '',
        translates: fault.translates,
        guarantee: fault.guarantee ?? '',
        outcome: result.status === 0 ? 'survived' : 'caught',
        failures: result.failures,
      }
    } finally {
      writeFileSync(path, original)
    }
    reports.push(report)
    console.log(
      `faults-python: ${name}: ${report.id}: ${report.outcome}${report.failures.length > 0 ? ` (${report.failures.length} failing test(s))` : ''}`,
    )
  }
  const count = (outcome: string) => reports.filter((report) => report.outcome === outcome).length
  console.log(
    `faults-python: ${name}: ${reports.length} fault(s): ${count('caught')} caught, ${count('survived')} survived`,
  )
  const out = option('--out')
  if (out !== undefined) {
    const file: ReportFile = { package: name, language: 'python', reports, reasons }
    writeFileSync(out, `${JSON.stringify(file, null, 2)}\n`)
  }
  exitCode = count('caught') === reports.length ? 0 : 1
} finally {
  removeCopy()
}
process.exitCode = exitCode
