// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG41 (ADR 0018, section 8), Python part: the blocks of the Python READMEs tagged
// `python runnable` run in py-test, each as a program of its own with the environment's
// interpreter, from the README's folder; a block that exits non-zero fails, naming its README and
// the line of its opening fence. Untagged `python` blocks are excerpts and never run.
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** A `python runnable` block: the README relative to the root, its fence line and its code. */
export type PythonBlock = { readme: string; line: number; code: string }

const FENCE = /^```(.*)$/

/** The `python runnable` blocks of one Markdown text. */
function blocksOf(readme: string, markdown: string): PythonBlock[] {
  const blocks: PythonBlock[] = []
  let open: { line: number; runnable: boolean; code: string[] } | null = null
  for (const [index, text] of markdown.split('\n').entries()) {
    const fence = FENCE.exec(text)
    if (open === null) {
      if (!fence) continue
      const [language, ...tags] = (fence[1] ?? '').trim().split(/\s+/)
      const runnable = language === 'python' && tags.includes('runnable')
      open = { line: index + 1, runnable, code: [] }
    } else if (fence && fence[1]?.trim() === '') {
      if (open.runnable) {
        blocks.push({ readme, line: open.line, code: open.code.map((l) => `${l}\n`).join('') })
      }
      open = null
    } else open.code.push(text)
  }
  return blocks
}

/** The `python runnable` blocks of `python/README.md` and of each `python/<package>/README.md`. */
export function pythonBlocks(root: string): PythonBlock[] {
  const base = join(root, 'python')
  if (!existsSync(base)) return []
  const readmes = [
    'python/README.md',
    ...readdirSync(base, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => `python/${entry.name}/README.md`)
      .sort(),
  ]
  return readmes
    .filter((readme) => existsSync(join(root, readme)))
    .flatMap((readme) => blocksOf(readme, readFileSync(join(root, readme), 'utf8')))
}

/** Runs each block with `python`; one failure per block that exits non-zero, naming it. */
export function runPythonBlocks(root: string, python: string): string[] {
  const failures: string[] = []
  for (const block of pythonBlocks(root)) {
    console.log(`py-test: ${block.readme}:${block.line} (python runnable)`)
    const result = spawnSync(python, ['-c', block.code], {
      cwd: join(root, dirname(block.readme)),
      stdio: 'inherit',
    })
    if (result.status !== 0) {
      failures.push(
        `${block.readme}:${block.line}: the python runnable block failed (exit ${result.status})`,
      )
    }
  }
  return failures
}
