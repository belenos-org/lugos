// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The PyPI metadata of a Python distribution, read as text from its pyproject.toml (no TOML
// parser): what its project page shows, and lugos-* requirements bounded to one 0.y series whose
// floor is the distribution's own version (lugos-9tm.12): a lugos package never accepts a sibling
// older than the code it imports, and the tree's pre-release `0.y.z.devN` floors at itself.
import { tomlTable } from './spdx-languages.ts'

const PRE_ALPHA = 'Development Status :: 2 - Pre-Alpha'
const URLS = ['Homepage', 'Repository', 'Issues']
/** `lugos-x>=0.y.z,<0.(y+1)`, the two bounds in either order; the floor may be a `.devN`. */
const BOUNDED =
  /^lugos-[a-z-]+(?:>=0\.(\d+)\.\d+(?:\.dev\d+)?,<0\.(\d+)|<0\.(\d+),>=0\.(\d+)\.\d+(?:\.dev\d+)?)$/

/** The problems of one pyproject.toml's metadata, each naming `path`. */
export function pyprojectMetadataProblems(path: string, pyproject: string): string[] {
  const problems: string[] = []
  const project = tomlTable(pyproject, 'project').join('\n')
  if (!/^readme\s*=\s*"README\.md"\s*$/m.test(project))
    problems.push(`${path}: no readme = "README.md"`)
  if (!/^authors\s*=\s*\[/m.test(project)) problems.push(`${path}: no authors`)
  if (!project.includes(`"${PRE_ALPHA}"`)) problems.push(`${path}: no classifier "${PRE_ALPHA}"`)
  const urls = tomlTable(pyproject, 'project.urls').join('\n')
  for (const key of URLS) {
    if (!new RegExp(`^${key}\\s*=\\s*"https://`, 'm').test(urls)) {
      problems.push(`${path}: no [project.urls] ${key}`)
    }
  }
  const version = /^version\s*=\s*"([^"]+)"/m.exec(project)?.[1]
  const array = /^dependencies\s*=\s*\[([^\]]*)\]/m.exec(project)?.[1] ?? ''
  for (const [, requirement = ''] of array.matchAll(/"([^"]+)"/g)) {
    const spec = requirement.replace(/\s+/g, '')
    if (!spec.startsWith('lugos-')) continue
    const match = BOUNDED.exec(spec)
    const [low, high] = match?.[1] !== undefined ? [match[1], match[2]] : [match?.[4], match?.[3]]
    if (match === null || Number(high) !== Number(low) + 1) {
      problems.push(`${path}: ${requirement} is not bounded to >=0.y.z,<0.(y+1)`)
    } else if (version !== undefined && />=([^,]+)/.exec(spec)?.[1] !== version) {
      problems.push(`${path}: ${requirement} does not start at the version ${version}`)
    }
  }
  return problems
}

/**
 * The problems of one package README as its PyPI page: PyPI resolves no relative link, and the
 * page of a published version must not say it is unpublished.
 */
export function pypiReadmeProblems(path: string, markdown: string): string[] {
  const problems: string[] = []
  for (const [, link = ''] of markdown.matchAll(/\]\((?!https?:|mailto:|#)([^)\s]+)\)/g)) {
    problems.push(`${path}: relative link ${link}`)
  }
  if (/not published|TBD/i.test(markdown)) problems.push(`${path}: says it is unpublished`)
  return problems
}
