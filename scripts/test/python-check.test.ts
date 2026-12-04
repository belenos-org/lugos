// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG14 (ADR 0018, section 6): `typing.Any`, `typing.cast`, `# type: ignore` and
// `# pyright: ignore` are banned in the Python sources and tests, as `any`, `as T` and
// `@ts-ignore` are in TypeScript. The checks that run ruff and pyright on planted trees are in
// python-tools.check.ts, which py-check runs in the uv image, where those tools are.
import { describe, expect, it } from 'vitest'
import { findBannedConstructs } from '../lib/python-check.ts'

const reasons = (source: string) =>
  findBannedConstructs('python/core/src/lugos/core/x.py', source).map(({ reason }) => reason)

describe('banned constructs', () => {
  it('FR-LANG14: given typing.Any planted in a source, when py-check runs, then it fails naming the file', () => {
    expect(
      findBannedConstructs('python/core/src/lugos/core/x.py', 'from typing import Any\n'),
    ).toEqual([
      {
        path: 'python/core/src/lugos/core/x.py',
        reason: 'line 1: typing.Any is banned: name the type (ADR 0018, section 6)',
      },
    ])
  })

  it('FR-LANG14: given typing.cast, # type: ignore and # pyright: ignore planted in a test file, when py-check runs, then each fails naming the file', () => {
    const source = [
      'import typing',
      'value = typing.cast(int, raw)',
      'other = compute()  # type: ignore[arg-type]',
      'third = compute()  # pyright: ignore[reportUnknownVariableType]',
      '',
    ].join('\n')
    expect(
      findBannedConstructs('python/core/tests/test_x.py', source).map(({ path, reason }) => [
        path,
        reason,
      ]),
    ).toEqual([
      [
        'python/core/tests/test_x.py',
        'line 2: typing.cast is banned: make the value its type honestly (ADR 0018, section 6)',
      ],
      [
        'python/core/tests/test_x.py',
        'line 3: "# type: ignore" is banned: fix the type error (ADR 0018, section 6)',
      ],
      [
        'python/core/tests/test_x.py',
        'line 4: "# pyright: ignore" is banned: fix the type error (ADR 0018, section 6)',
      ],
    ])
  })

  it('finds the other spellings: aliases, typing_extensions, grouped imports and file-level pyright comments', () => {
    const source = [
      'import typing as t',
      'import typing_extensions',
      'from typing import (',
      '    Final,',
      '    cast as coerce,',
      ')',
      'x: t.Any',
      'y = typing_extensions.Any',
      '#type:ignore',
      '# pyright: basic',
      '',
    ].join('\n')
    expect(reasons(source).map((reason) => reason.split(':')[0])).toEqual([
      'line 5',
      'line 7',
      'line 8',
      'line 9',
      'line 10',
    ])
  })

  it('leaves names that only look alike, strings, docstrings and the strict mode comment alone', () => {
    const source = [
      '# pyright: strict',
      '"""Explains why typing.Any and # type: ignore are banned."""',
      'from mylib import Any',
      'from typing import Final',
      'def cast(value: int) -> int:',
      '    return value',
      'TEXT = "# type: ignore"',
      'other.Any',
      '',
    ].join('\n')
    expect(reasons(source)).toEqual([])
  })
})
