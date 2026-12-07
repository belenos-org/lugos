// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-D2 (ADR 0002, section 10), FR-GD2 and FR-GD3 (ADR 0013, section 3): every `ts` block of the
// root README (since 7 Dec), of a package README and of a guide in docs/guides/ is type-checked,
// and the blocks tagged `ts runnable` are executed by examples/readme-blocks.test.ts.
import { spawnSync } from 'node:child_process'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, join, relative, sep } from 'node:path'
import { listPackages } from './dist.ts'
import { layoutOf, type Root, referenceFile } from './layout.ts'

export type CodeBlock = { line: number; runnable: boolean; code: string }
/** A block written to `file`; `readme` is the README path relative to the repository root. */
export type ExtractedBlock = CodeBlock & { readme: string; file: string }
export type ReadmeError = { readme: string; line: number; message: string }

const FENCE = /^```(.*)$/

/** Extracts the fenced `ts` blocks; `line` is the 1-based line of the opening fence. */
export function extractBlocks(markdown: string): CodeBlock[] {
  const blocks: CodeBlock[] = []
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  let open: { line: number; runnable: boolean; ts: boolean; code: string[] } | null = null
  for (const [index, text] of lines.entries()) {
    const fence = FENCE.exec(text)
    if (open === null) {
      if (!fence) continue
      const [language, ...tags] = (fence[1] ?? '').trim().split(/\s+/)
      open = {
        line: index + 1,
        runnable: tags.includes('runnable'),
        ts: language === 'ts',
        code: [],
      }
    } else if (fence && fence[1]?.trim() === '') {
      if (open.ts) {
        blocks.push({
          line: open.line,
          runnable: open.runnable,
          code: open.code.map((l) => `${l}\n`).join(''),
        })
      }
      open = null
    } else {
      open.code.push(text)
    }
  }
  return blocks
}

/**
 * Writes each `ts` block of one README to its own module in `outDir`. The code keeps its lines,
 * so a diagnostic at line N of the file is at line `block.line + N` of the README.
 */
export async function writeReadmeBlocks(
  readme: string,
  markdown: string,
  outDir: string,
): Promise<ExtractedBlock[]> {
  await mkdir(outDir, { recursive: true })
  const written: ExtractedBlock[] = []
  for (const block of extractBlocks(markdown)) {
    const name = `${readme.replace(/\.md$/i, '').replace(/[^A-Za-z0-9]+/g, '-')}-L${block.line}.ts`
    const file = join(outDir, name)
    await writeFile(file, `${block.code}export {}\n`)
    written.push({ ...block, readme, file })
  }
  return written
}

/** The guides, `docs/guides/*.md` under `root`, relative to it and sorted. */
export async function listGuides(root: string): Promise<string[]> {
  const entries = await readdir(join(root, 'docs/guides')).catch(() => [])
  return entries
    .filter((name) => name.endsWith('.md'))
    .sort()
    .map((name) => `docs/guides/${name}`)
}

/**
 * Writes the `ts` blocks of the root `README.md`, every `packages/*\/README.md` and every
 * `docs/guides/*.md` under `root` into `outDir`.
 */
export async function writeBlocks(root: Root, outDir: string): Promise<ExtractedBlock[]> {
  const layout = layoutOf(root)
  await rm(outDir, { recursive: true, force: true })
  const blocks: ExtractedBlock[] = []
  const readmes = (await listPackages(layout)).map((name) => `packages/${name}/README.md`)
  for (const readme of ['README.md', ...readmes, ...(await listGuides(layout.repository))]) {
    const markdown = await readFile(referenceFile(layout, readme), 'utf8').catch(() => null)
    if (markdown !== null) blocks.push(...(await writeReadmeBlocks(readme, markdown, outDir)))
  }
  return blocks
}

const DIAGNOSTIC = /^(.+?)\((\d+),\d+\): (.*)$/

/** Maps `tsc --pretty false` output to README lines. Output it cannot map is kept as is. */
export function mapDiagnostics(output: string, blocks: readonly ExtractedBlock[]): ReadmeError[] {
  const errors: ReadmeError[] = []
  for (const text of output.split('\n')) {
    if (text.trim() === '') continue
    const previous = errors.at(-1)
    if (/^\s/.test(text) && previous) {
      previous.message += `\n${text.trimEnd()}`
      continue
    }
    const match = DIAGNOSTIC.exec(text.trimEnd())
    const block =
      match && blocks.find((candidate) => basename(candidate.file) === basename(match[1] ?? ''))
    if (match && block) {
      errors.push({
        readme: block.readme,
        line: block.line + Number(match[2]),
        message: match[3] ?? '',
      })
    } else {
      errors.push({ readme: '(tsc)', line: 0, message: text.trimEnd() })
    }
  }
  return errors
}

/**
 * Type-checks every README `ts` block with `root/tsconfig.base.json` (strict) and Web-standard
 * globals. `tsc` is the path of TypeScript's `bin/tsc`. `outDir` should sit inside the
 * repository, for example `node_modules/.cache/readme-blocks`, so that `@lugos/*` resolve.
 */
export async function checkReadmes(
  at: Root,
  options: { outDir: string; tsc: string },
): Promise<ReadmeError[]> {
  const layout = layoutOf(at)
  const root = layout.repository
  const blocks = await writeBlocks(layout, options.outDir)
  if (blocks.length === 0) return []
  const config = {
    extends: relative(options.outDir, join(layout.typescript, 'tsconfig.base.json'))
      .split(sep)
      .join('/'),
    compilerOptions: { lib: ['ES2023', 'DOM'], types: [], noEmit: true },
    files: blocks.map((block) => basename(block.file)),
  }
  const project = join(options.outDir, 'tsconfig.json')
  await writeFile(project, `${JSON.stringify(config, null, 2)}\n`)
  const run = spawnSync(process.execPath, [options.tsc, '-p', project, '--pretty', 'false'], {
    cwd: root,
    encoding: 'utf8',
  })
  if (run.status === 0) return []
  const errors = mapDiagnostics(`${run.stdout ?? ''}\n${run.stderr ?? ''}`, blocks)
  return errors.length > 0
    ? errors
    : [{ readme: '(tsc)', line: 0, message: run.error?.message ?? `tsc exited with ${run.status}` }]
}
