// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-RL1 (ADR 0013, section 7): only the maintainer publishes, from his machine. This check finds
// every place the repository could invoke a publication: a workflow line, a package.json script,
// a shell script line, or a spawn, exec or Bun shell call in a script. A command that a script
// prints, a comment and a document are not invocations. FR-LANG40 (ADR 0018, section 8) adds the
// Python and Rust commands, every line of the Python pyproject.toml files and of the Rust
// Cargo.toml files, and the Cargo aliases of rust/.cargo/config.toml that run `publish` or `owner`.
import type { Dirent } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { layoutOf, type Root, referenceFile } from './layout.ts'
import { type Token, tokenize } from './lexer.ts'

export type PublishInvocation = { file: string; line: number; command: string }

const PUBLISH =
  /\b(?:npm|bun|pnpm|yarn)\s+publish\b|\bchangeset\s+publish\b|\bnpm\s+dist-tag\b|\buv\s+publish\b|\btwine\s+upload\b|\bcargo\s+(?:publish|owner)\b/
const SPAWNERS = new Set(['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync'])

async function entries(directory: string): Promise<Dirent[]> {
  try {
    return await readdir(directory, { withFileTypes: true })
  } catch {
    return []
  }
}

async function filesUnder(root: string, directory: string): Promise<string[]> {
  const files: string[] = []
  for (const entry of await entries(join(root, directory))) {
    const path = `${directory}/${entry.name}`
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') files.push(...(await filesUnder(root, path)))
    } else if (entry.isFile()) files.push(path)
  }
  return files
}

function inWorkflow(file: string, text: string): PublishInvocation[] {
  return text.split('\n').flatMap((line, index) => {
    if (line.trimStart().startsWith('#') || !PUBLISH.test(line)) return []
    const command = line.replace(/^\s*-?\s*(?:run:)?\s*/, '').trim()
    return [{ file, line: index + 1, command }]
  })
}

function inShell(file: string, text: string): PublishInvocation[] {
  return text.split('\n').flatMap((line, index) => {
    const command = line.replace(/(^|\s)#.*$/, '').trim()
    if (command === '' || /^(?:echo|printf)\b/.test(command) || !PUBLISH.test(command)) return []
    return [{ file, line: index + 1, command }]
  })
}

function inManifest(file: string, text: string): PublishInvocation[] {
  const scripts = (JSON.parse(text) as { scripts?: Record<string, unknown> }).scripts ?? {}
  const lines = text.split('\n')
  return Object.entries(scripts).flatMap(([name, value]) => {
    if (typeof value !== 'string' || !PUBLISH.test(value)) return []
    const index = lines.findIndex((line) => line.includes(`${JSON.stringify(name)}:`))
    return [{ file, line: index + 1, command: value }]
  })
}

/** A TOML manifest has no comment-free command field: every line outside a comment counts. */
function inTomlLines(file: string, text: string): PublishInvocation[] {
  return text.split('\n').flatMap((line, index) => {
    const command = line.trim()
    if (command.startsWith('#') || !PUBLISH.test(command)) return []
    return [{ file, line: index + 1, command }]
  })
}

const CARGO_SUBCOMMAND = /^\s*[\w-]+\s*=\s*\[?\s*["'](?:publish|owner)\b/

/** A Cargo configuration: its lines, and the aliases of `[alias]` that run `publish` or `owner`. */
function inCargoConfig(file: string, text: string): PublishInvocation[] {
  let table = ''
  return text.split('\n').flatMap((line, index) => {
    const command = line.trim()
    const header = /^\[([^\]]+)\]/.exec(command)
    if (header) table = header[1]?.trim() ?? ''
    if (command.startsWith('#')) return []
    const alias = table === 'alias' && CARGO_SUBCOMMAND.test(command)
    return alias || PUBLISH.test(command) ? [{ file, line: index + 1, command }] : []
  })
}

/** The words a call hands to a process, from its string and template tokens. */
function argumentsAt(tokens: readonly Token[], open: number): string[] {
  const words: string[] = []
  let depth = 0
  for (let index = open; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token === undefined) break
    if (token.kind === 'punctuator' && '([{'.includes(token.value)) depth += 1
    else if (token.kind === 'punctuator' && ')]}'.includes(token.value)) {
      depth -= 1
      if (depth === 0) break
    } else if (token.kind === 'string' || token.kind === 'template') words.push(token.value)
  }
  return words
}

/** A spawn's words publish: as a whole command, or, when the command is a variable, through its first argument. */
function publishes(words: readonly string[], commandIsLiteral: boolean): boolean {
  if (PUBLISH.test(words.join(' '))) return true
  return !commandIsLiteral && /^(?:publish|dist-tag)$/.test(words[0] ?? '')
}

function inSource(file: string, text: string): PublishInvocation[] {
  const tokens = tokenize(text)
  const lines = text.split('\n')
  const found: PublishInvocation[] = []
  tokens.forEach((token, index) => {
    if (token.kind !== 'identifier') return
    const next = tokens[index + 1]
    let invokes = false
    if (SPAWNERS.has(token.value) && next?.kind === 'punctuator' && next.value === '(') {
      const command = tokens[index + 2]
      const literal = command?.kind === 'string' || command?.kind === 'template'
      invokes = publishes(argumentsAt(tokens, index + 1), literal)
    } else if (token.value === '$' && next?.kind === 'template') invokes = PUBLISH.test(next.value)
    if (invokes) {
      found.push({ file, line: token.line, command: (lines[token.line - 1] ?? '').trim() })
    }
  })
  return found
}

/** Every publication the repository at `root` could invoke, sorted by file and line. */
export async function findPublishInvocations(at: Root): Promise<PublishInvocation[]> {
  const { repository: root, typescript } = layoutOf(at)
  const found: PublishInvocation[] = []
  const read = (path: string) => readFile(referenceFile(at, path), 'utf8')
  for (const path of await filesUnder(root, '.github/workflows')) {
    if (/\.ya?ml$/.test(path)) found.push(...inWorkflow(path, await read(path)))
  }
  const manifests = ['package.json']
  for (const entry of await entries(join(typescript, 'packages'))) {
    if (entry.isDirectory()) manifests.push(`packages/${entry.name}/package.json`)
  }
  for (const path of manifests) {
    const text = await read(path).catch(() => null)
    if (text !== null) found.push(...inManifest(path, text))
  }
  const pyprojects = ['python/pyproject.toml']
  for (const entry of await entries(join(root, 'python'))) {
    if (entry.isDirectory()) pyprojects.push(`python/${entry.name}/pyproject.toml`)
  }
  for (const path of pyprojects) {
    const text = await read(path).catch(() => null)
    if (text !== null) found.push(...inTomlLines(path, text))
  }
  const cargoManifests = ['rust/Cargo.toml']
  for (const entry of await entries(join(root, 'rust'))) {
    if (entry.isDirectory()) cargoManifests.push(`rust/${entry.name}/Cargo.toml`)
  }
  for (const path of cargoManifests) {
    const text = await read(path).catch(() => null)
    if (text !== null) found.push(...inTomlLines(path, text))
  }
  for (const path of ['rust/.cargo/config.toml', 'rust/.cargo/config']) {
    const text = await read(path).catch(() => null)
    if (text !== null) found.push(...inCargoConfig(path, text))
  }
  for (const path of await filesUnder(root, 'scripts')) {
    if (path.endsWith('.sh')) found.push(...inShell(path, await read(path)))
    else if (/\.[cm]?[jt]s$/.test(path)) found.push(...inSource(path, await read(path)))
  }
  return found.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line))
}
