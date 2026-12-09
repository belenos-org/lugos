// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/interop-corpus.ts <reference|python|rust> — the data corpus of the `interop`
// stage (ADR 0023, Q5): the run records and sealed stores each published release wrote, under
// `conformance/corpus/<release>/` (`scripts/corpus-write.ts` writes them once), read by the
// current code of one language. `reference` reads them in process (`scripts/conformance/corpus.ts`);
// `python` and `rust` run their readers, found by name: `tests/conformance/test_corpus_runs.py` of
// Python's testing package and `tests/conformance/test_corpus_sealed.py` of its governance
// package, `tests/conformance_corpus_runs.rs` of the Rust testing crate and
// `tests/conformance_corpus_sealed.rs` of its governance crate. Exits 1 on any problem, or if a
// language has no reader.
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { LANGUAGES, type Language, type Writer } from './lib/interop.ts'

/** Each language's corpus readers, with the commands that run them. */
export function corpusReadersOf(root: string, language: Language): Writer[] {
  const readers: Writer[] =
    language === 'python'
      ? [
          ['testing', 'test_corpus_runs.py'],
          ['governance', 'test_corpus_sealed.py'],
        ].map(([name = '', file = '']) => ({
          file: `python/${name}/tests/conformance/${file}`,
          cwd: `python/${name}`,
          command: [
            join(root, 'python/.venv/bin/python'),
            ...['-m', 'unittest', 'discover', '-s', 'tests', '-t', '.', '-p', file],
          ],
        }))
      : [
          ['testing', 'conformance_corpus_runs'],
          ['governance', 'conformance_corpus_sealed'],
        ].map(([name = '', test = '']) => ({
          file: `rust/${name}/tests/${test}.rs`,
          cwd: '.',
          command: [
            ...['cargo', 'test', '--offline', '--locked', '--manifest-path', 'rust/Cargo.toml'],
            ...['-p', `lugos-${name}`, '--test', test],
          ],
        }))
  return readers.filter((reader) => existsSync(join(root, reader.file)))
}

if (import.meta.main) {
  const root = process.cwd()
  const party = process.argv[2]
  const language = LANGUAGES.find((known) => known === party)
  if (party === 'reference') {
    const { checkCorpus } = await import('./conformance/corpus.ts')
    const { problems, read } = await checkCorpus(root)
    for (const problem of problems) console.error(`interop-corpus: ${problem}`)
    if (problems.length === 0) {
      console.log(
        `interop-corpus: the reference reads the ${read.length} records and stores of the corpus`,
      )
    }
    process.exitCode = problems.length === 0 ? 0 : 1
  } else if (language !== undefined) {
    const readers = corpusReadersOf(root, language)
    let failures = readers.length === 2 ? 0 : 1
    if (failures > 0) console.error(`interop-corpus: the ${language} corpus readers are missing`)
    for (const { file, cwd, command } of readers) {
      console.log(`interop-corpus: ${file}`)
      const [program = '', ...args] = command
      const result = spawnSync(program, args, { cwd: join(root, cwd), stdio: 'inherit' })
      if (result.status !== 0) {
        console.error(`interop-corpus: ${file} failed (exit ${result.status})`)
        failures++
      }
    }
    process.exitCode = failures === 0 ? 0 : 1
  } else {
    console.error(`interop-corpus: name reference, ${LANGUAGES.join(' or ')}`)
    process.exitCode = 2
  }
}
