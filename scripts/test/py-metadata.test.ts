// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The PyPI metadata of the Python distributions (decisions, 8 Dec, "Maintainer: PyPI names and
// version"): what a reader of each project page needs, and lugos-* requirements bounded to the
// 0.y series, so that a breaking 0.(y+1) of lugos-core never installs under a 0.y package.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { REPOSITORY } from '../lib/layout.ts'
import { pypiReadmeProblems, pyprojectMetadataProblems } from '../lib/py-metadata.ts'
import { pythonPackageDirectories } from '../lib/size-languages.ts'

const COMPLETE = [
  '[project]',
  'name = "lugos-tools"',
  'version = "0.1.0"',
  'description = "Ready-made lugos tools."',
  'readme = "README.md"',
  'requires-python = ">=3.11"',
  'license = "CECILL-C"',
  'authors = [{ name = "Jonathan Mercier and the lugos contributors" }]',
  'classifiers = [',
  '  "Development Status :: 2 - Pre-Alpha",',
  '  "Typing :: Typed",',
  ']',
  'dependencies = ["lugos-core>=0.1.0,<0.2"]',
  '',
  '[project.urls]',
  'Homepage = "https://github.com/belenos-org/lugos"',
  'Repository = "https://github.com/belenos-org/lugos"',
  'Issues = "https://github.com/belenos-org/lugos/issues"',
  '',
].join('\n')

describe('PyPI metadata of the Python distributions', () => {
  it('lugos-ufo: given a complete pyproject.toml, when its metadata is checked, then it passes', () => {
    expect(pyprojectMetadataProblems('p', COMPLETE)).toEqual([])
  })

  it('lugos-ufo: given manifests each missing one field, or with an unbounded lugos requirement, when checked, then each fails naming the file and the field', () => {
    const drop = (line: string) => COMPLETE.replace(`${line}\n`, '')
    expect(pyprojectMetadataProblems('p', drop('readme = "README.md"'))).toEqual([
      'p: no readme = "README.md"',
    ])
    expect(
      pyprojectMetadataProblems(
        'p',
        drop('authors = [{ name = "Jonathan Mercier and the lugos contributors" }]'),
      ),
    ).toEqual(['p: no authors'])
    expect(
      pyprojectMetadataProblems('p', drop('  "Development Status :: 2 - Pre-Alpha",')),
    ).toEqual(['p: no classifier "Development Status :: 2 - Pre-Alpha"'])
    expect(
      pyprojectMetadataProblems('p', drop('Repository = "https://github.com/belenos-org/lugos"')),
    ).toEqual(['p: no [project.urls] Repository'])
    expect(
      pyprojectMetadataProblems(
        'p',
        COMPLETE.replace('"lugos-core>=0.1.0,<0.2"', '"lugos-core", "lugos-hitl>=0.1.0"'),
      ),
    ).toEqual([
      'p: lugos-core is not bounded to >=0.y.z,<0.(y+1)',
      'p: lugos-hitl>=0.1.0 is not bounded to >=0.y.z,<0.(y+1)',
    ])
  })

  it('lugos-ufo: given every python/*/pyproject.toml, when their metadata is checked, then none lacks a field', async () => {
    const directories = await pythonPackageDirectories(REPOSITORY)
    expect(directories.length).toBeGreaterThanOrEqual(11)
    const problems = directories.flatMap((directory) => {
      const path = `python/${directory}/pyproject.toml`
      return pyprojectMetadataProblems(path, readFileSync(join(REPOSITORY, path), 'utf8'))
    })
    expect(problems).toEqual([])
  })

  it('lugos-6cy: given a package README with a relative link and an unpublished status, when it is checked as a PyPI page, then each is named; absolute links and anchors pass', () => {
    const markdown = [
      '> **Status: pre-alpha, not published.** See [core](../core/README.md).',
      '[usage](https://github.com/belenos-org/lugos/tree/main/python/tools/tests/usage)',
      '[keys](#keys) and [mail](mailto:a@b.c)',
    ].join('\n')
    expect(pypiReadmeProblems('p', markdown)).toEqual([
      'p: relative link ../core/README.md',
      'p: says it is unpublished',
    ])
    expect(
      pypiReadmeProblems(
        'p',
        markdown.replace(', not published', '').replace('../core/README.md', 'https://x.y/z'),
      ),
    ).toEqual([])
  })

  it('lugos-6cy: given every python/*/README.md, when each is checked as its PyPI page, then none has a relative link or an unpublished status', async () => {
    const directories = await pythonPackageDirectories(REPOSITORY)
    const problems = directories.flatMap((directory) => {
      const path = `python/${directory}/README.md`
      return pypiReadmeProblems(path, readFileSync(join(REPOSITORY, path), 'utf8'))
    })
    expect(problems).toEqual([])
  })
})
