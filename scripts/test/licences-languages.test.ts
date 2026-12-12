// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG34 (ADR 0018, section 8): the licence allow-list holds over the Python tree, read from
// python/uv.lock and the installed metadata of both environments.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  checkPythonLicences,
  type DistMetadata,
  lockedPythonPackages,
  normalisePythonName,
  parseDistMetadata,
  readEnvironment,
} from '../lib/licences-python.ts'
import { presentWave3, presentWave4, presentWave5 } from '../lib/parity.ts'

const ROOT = join(import.meta.dirname, '..', '..')

const LOCK = `version = 1
revision = 5
requires-python = ">=3.11"

[[package]]
name = "coverage"
version = "7.18.0"
source = { registry = "https://pypi.org/simple" }
sdist = { url = "https://files.pythonhosted.org/coverage-7.18.0.tar.gz", hash = "sha256:00", size = 1 }

[[package]]
name = "lugos-core"
version = "0.1.0"
source = { editable = "core" }

[[package]]
name = "lugos-workspace"
version = "0.0.0"
source = { virtual = "." }

[package.dev-dependencies]
dev = [
    { name = "coverage" },
]

[[package]]
name = "Ruff"
version = "0.17.6"
source = { registry = "https://pypi.org/simple" }
`

const dist = (fields: Partial<DistMetadata> & { name: string }): DistMetadata => ({
  version: '1.0.0',
  licenseExpression: null,
  license: null,
  classifiers: [],
  ...fields,
})

describe('reading the Python tree', () => {
  it('lists the third-party packages of uv.lock, not the workspace members, with normalised names', () => {
    expect(lockedPythonPackages(LOCK)).toEqual([
      { name: 'coverage', version: '7.18.0' },
      { name: 'ruff', version: '0.17.6' },
    ])
  })

  it('reads the licence fields of a METADATA file, not its description', () => {
    const text = [
      'Metadata-Version: 2.4',
      'Name: uv_build',
      'Version: 0.13.12',
      'License-Expression: MIT OR Apache-2.0',
      'License: free text',
      'Classifier: License :: OSI Approved :: MIT License',
      'Classifier: Programming Language :: Python',
      '',
      'License-Expression: GPL-3.0-only',
    ].join('\n')
    expect(parseDistMetadata(text)).toEqual({
      name: 'uv-build',
      version: '0.13.12',
      licenseExpression: 'MIT OR Apache-2.0',
      license: 'free text',
      classifiers: ['License :: OSI Approved :: MIT License', 'Programming Language :: Python'],
    })
  })
})

describe('checkPythonLicences', () => {
  const locked = [
    { name: 'coverage', version: '7.18.0' },
    { name: 'ruff', version: '0.17.6' },
  ]
  const coverage = dist({ name: 'coverage', version: '7.18.0', license: 'Apache-2.0' })
  const clean = [coverage, dist({ name: 'ruff', version: '0.17.6', licenseExpression: 'MIT' })]

  it('FR-LANG34: given distributions licensed by License-Expression, by an SPDX License field or by a known classifier, when the licence check runs, then they pass', () => {
    const dists = [
      ...clean,
      dist({ name: 'by-classifier', classifiers: ['License :: OSI Approved :: MIT License'] }),
    ]
    expect(
      checkPythonLicences(locked, [
        { path: 'python/.venv', dists },
        { path: 'python/.venv-3.14', dists: clean },
      ]),
    ).toEqual([])
  })

  it('FR-LANG34: given a distribution licensed MPL-2.0 and one with no licence metadata, when the licence check runs, then each fails naming the package, its version and the rule', () => {
    const dists = [
      ...clean,
      dist({ name: 'pathspec', version: '0.12.1', licenseExpression: 'MPL-2.0' }),
      dist({ name: 'anonymous', version: '2.0.0', license: 'BSD' }),
      dist({
        name: 'mozilla',
        version: '3.0.0',
        classifiers: ['License :: OSI Approved :: Mozilla Public License 2.0 (MPL 2.0)'],
      }),
    ]
    expect(checkPythonLicences(locked, [{ path: 'python/.venv', dists }])).toEqual([
      {
        package: 'pathspec',
        version: '0.12.1',
        reason: 'licence "MPL-2.0" is not in the allow-list (python/.venv)',
      },
      {
        package: 'anonymous',
        version: '2.0.0',
        reason:
          'has no licence metadata: no License-Expression, no SPDX License field, no known licence classifier (python/.venv)',
      },
      {
        package: 'mozilla',
        version: '3.0.0',
        reason:
          'licence classifier "License :: OSI Approved :: Mozilla Public License 2.0 (MPL 2.0)" is not in the allow-list (python/.venv)',
      },
    ])
  })

  it('FR-LANG34: given a missing environment and a locked package installed nowhere, when the licence check runs, then each fails', () => {
    expect(
      checkPythonLicences(locked, [
        { path: 'python/.venv', dists: [coverage] },
        { path: 'python/.venv-3.14', dists: null },
      ]),
    ).toEqual([
      {
        package: 'python/.venv-3.14',
        version: '',
        reason: 'environment is missing: run scripts/ci-local.sh install',
      },
      {
        package: 'ruff',
        version: '0.17.6',
        reason: 'is locked in python/uv.lock but installed in no environment',
      },
    ])
  })
})

/** FastAPI 0.168.0 and its dependencies (ADR 0029, fact 2). */
const FASTAPI_TREE = [
  'annotated-doc',
  'annotated-types',
  'anyio',
  'fastapi',
  'idna',
  'opentelemetry-api',
  'pydantic',
  'pydantic-core',
  'starlette',
  'typing-extensions',
  'typing-inspection',
]

describe('the repository', () => {
  it('FR-LANG34: given python/uv.lock and both installed environments, when the licence check runs, then the real tree passes', async () => {
    const locked = lockedPythonPackages(readFileSync(join(ROOT, 'python/uv.lock'), 'utf8'))
    const environments = [
      await readEnvironment(join(ROOT, 'python/.venv')),
      await readEnvironment(join(ROOT, 'python/.venv-3.14')),
    ]
    // And FastAPI's eleven distributions once lugos-fastapi exists (amended in M23 T1, ADR 0029 §9; decisions, 12 Dec, "Maintainer: M23 Q5 approved").
    const wave5 = presentWave5(ROOT, 'python')
    const registry = [
      ...['coverage', 'ruff', 'uv-build'],
      ...(wave5.includes('fastapi') ? FASTAPI_TREE : []),
    ].sort()
    expect(locked.map(({ name }) => name)).toEqual(registry)
    // Each environment holds the locked tools and the workspace's own distributions (editable).
    // With each wave-3 package whose directory exists (amended in M18 T1, ADR 0021 §2; decisions, 7 Dec, "Maintainer: M18 approved").
    const workspace = [
      ...[
        'lugos-core',
        'lugos-evals',
        'lugos-hitl',
        'lugos-otel',
        'lugos-provider-http',
        'lugos-rag',
        'lugos-testing',
        'lugos-tools',
      ],
      ...presentWave3(ROOT, 'python').map((name) => `lugos-${name}`),
      // With each wave-4 package whose directory exists (amended in M19 T1, ADR 0024 §5; decisions, 10 Dec, "Maintainer: M19 approved").
      ...presentWave4(ROOT).map((name) => `lugos-${name}`),
      ...wave5.map((name) => `lugos-${name}`),
    ]
    for (const { dists } of environments) {
      expect(dists?.map(({ name }) => normalisePythonName(name)).sort()).toEqual(
        [...registry, ...workspace].sort(),
      )
    }
    expect(checkPythonLicences(locked, environments)).toEqual([])
  })
})
