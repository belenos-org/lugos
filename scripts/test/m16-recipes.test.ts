// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-FU15 (ADR 0020 §10): two follow-ups become guide recipes. The governance guide has a recipe
// that retires the current key before it seals 2^32 values (lugos-crz), and the rag guide one that
// indexes conversation exchanges into the caller's own vector port (lugos-j3n). Each recipe is a
// `### Recipe:` section with a `ts runnable` block, type-checked here with the README blocks'
// settings, then run, as examples/readme-blocks.test.ts runs every guide block.
import { spawnSync } from 'node:child_process'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { basename, join, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { REPOSITORY, repositoryLayout } from '../lib/layout.ts'
import { type ExtractedBlock, writeReadmeBlocks } from '../lib/readme.ts'

const layout = repositoryLayout(REPOSITORY)
const OUT = join(REPOSITORY, 'node_modules/.cache/m16-recipes')
const TSC = join(REPOSITORY, 'node_modules/typescript/bin/tsc')

/** The `### Recipe:` sections of a guide whose title matches `title`: heading and text. */
async function recipes(guide: string, title: RegExp): Promise<{ heading: string; text: string }[]> {
  const markdown = await readFile(join(REPOSITORY, 'docs/guides', guide), 'utf8')
  const found: { heading: string; text: string }[] = []
  let open: { heading: string; lines: string[] } | null = null
  let fenced = false
  const close = () => {
    if (open && title.test(open.heading))
      found.push({ heading: open.heading, text: open.lines.join('\n') })
    open = null
  }
  for (const line of markdown.split('\n')) {
    if (line.startsWith('```')) fenced = !fenced
    if (!fenced && /^#{2,3} /.test(line)) {
      close()
      if (line.startsWith('### Recipe: ')) open = { heading: line.slice(4), lines: [] }
      continue
    }
    open?.lines.push(line)
  }
  close()
  return found
}

/** The runnable blocks of the one recipe of `guide` whose title matches `title`. */
async function recipeBlocks(guide: string, title: RegExp): Promise<ExtractedBlock[]> {
  const sections = await recipes(guide, title)
  expect(sections.map((section) => section.heading)).toHaveLength(1)
  const [section] = sections
  const blocks = await writeReadmeBlocks(
    `docs/guides/${guide}`,
    section?.text ?? '',
    join(OUT, guide.replace(/\.md$/, '')),
  )
  return blocks.filter((block) => block.runnable)
}

/** `tsc` over `files` with the settings of the README blocks; its diagnostics, one per line. */
async function typeCheck(files: readonly string[]): Promise<string[]> {
  const project = join(OUT, 'tsconfig.json')
  const config = {
    extends: relative(OUT, join(layout.typescript, 'tsconfig.base.json')).split(sep).join('/'),
    compilerOptions: { lib: ['ES2023', 'DOM'], types: [], noEmit: true },
    files: files.map((file) => relative(OUT, file).split(sep).join('/')),
  }
  await mkdir(OUT, { recursive: true })
  await writeFile(project, `${JSON.stringify(config, null, 2)}\n`)
  const run = spawnSync(process.execPath, [TSC, '-p', project, '--pretty', 'false'], {
    cwd: REPOSITORY,
    encoding: 'utf8',
  })
  return `${run.stdout ?? ''}${run.stderr ?? ''}`
    .split('\n')
    .filter((line) => /error TS/.test(line))
}

describe('M16 recipes', () => {
  it('FR-FU15: given the governance guide, when the recipe check reads it, then it has one recipe that retires the current key of a KeyRing before it seals 2^32 values, in a runnable block that type-checks and runs', async () => {
    const blocks = await recipeBlocks('governance.md', /key/i)
    expect(blocks).toHaveLength(1)
    const [block] = blocks
    const code = block?.code ?? ''
    expect(code).toMatch(/from '@lugos\/governance'/)
    expect(code).toMatch(/\bKeyRing\b/)
    expect(code).toMatch(/\bcurrent\b/)
    expect(code).toMatch(/\bbyId\b/)
    expect(code).toMatch(/2 \*\* 32/)
    expect(await typeCheck([block?.file ?? ''])).toEqual([])
    await import(pathToFileURL(block?.file ?? '').href)
  }, 120_000)

  it('FR-FU15: given the rag guide, when the recipe check reads it, then it has one recipe that loads conversation exchanges through a ConversationStore and indexes them into the caller vector port with indexDocuments, in a runnable block that type-checks and runs', async () => {
    const blocks = await recipeBlocks('rag.md', /conversation/i)
    expect(blocks).toHaveLength(1)
    const [block] = blocks
    const code = block?.code ?? ''
    expect(code).toMatch(/\bConversationStore\b/)
    expect(code).toMatch(/\.load\(/)
    expect(code).toMatch(/\bindexDocuments\b/)
    expect(await typeCheck([block?.file ?? ''])).toEqual([])
    await import(pathToFileURL(block?.file ?? '').href)
  }, 120_000)

  it('FR-FU15: given a recipe block with a planted type error, when the recipe check type-checks it, then it fails naming the error, and the guide count stays 16', async () => {
    const planted = join(OUT, 'planted.ts')
    await mkdir(OUT, { recursive: true })
    await writeFile(planted, "const sealed: number = 'one'\nexport {}\n")
    const errors = await typeCheck([planted])
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain(basename(planted))
    expect(errors[0]).toContain('TS2322')

    const guides = (await readdir(join(REPOSITORY, 'docs/guides'))).filter((name) =>
      name.endsWith('.md'),
    )
    expect(guides).toHaveLength(16)
  }, 120_000)
})
