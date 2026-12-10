// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-MED16, Python (M20 T5, ADR 0025 §8): the Python readers that predate the port wave refuse
// the two media records the reference writes (`conformance/fixtures/media/`), with `LugosError`
// `wire_invalid` naming the field, rather than resume them or drop what they cannot read. It needs
// the Python environment: `scripts/ci-local.sh py-check` runs this file in the uv 3.11 image, and
// `bun test` does not collect it in the Bun image, which has no Python. It runs the unchanged
// `lugos.core` of `python/.venv`, and adds no file under `python/`.
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(import.meta.dirname, '../..')
const PYTHON = join(ROOT, 'python/.venv/bin/python')
const MEDIA = join(ROOT, 'conformance/fixtures/media')

/**
 * For each record file, what the two readers do: `run_record_from_json` over the record, as the
 * corpus reader does, and `run_state_from_json` over its state. Each line is JSON: the error's
 * class, code and message, or `read` when the reader accepted the record.
 */
const READER = `
import json, sys
from lugos.core import LugosError, run_record_from_json, run_state_from_json

for path in sys.argv[1:]:
    with open(path, encoding="utf-8") as file:
        record = json.load(file)
    for name, read in (
        ("run_record_from_json", lambda: run_record_from_json(record)),
        ("run_state_from_json", lambda: run_state_from_json(record["state"])),
    ):
        try:
            read()
        except LugosError as error:
            outcome = {"error": type(error).__name__, "code": error.code, "message": error.message}
        else:
            outcome = {"read": True}
        print(json.dumps({"file": path.rsplit("/", 1)[-1], "reader": name, **outcome}))
`

type Outcome = {
  readonly file: string
  readonly reader: string
  readonly error?: string
  readonly code?: string
  readonly message?: string
  readonly read?: true
}

function readAll(): Outcome[] {
  const files = ['user-image.json', 'tool-content.json'].map((name) => join(MEDIA, name))
  const run = spawnSync(PYTHON, ['-I', '-c', READER, ...files], { encoding: 'utf8' })
  expect(run.stderr).toBe('')
  expect(run.status).toBe(0)
  return run.stdout
    .trim()
    .split('\n')
    .map((line): Outcome => JSON.parse(line))
}

describe('Python before the port wave reads no media record (M20 T5)', () => {
  it('FR-MED16: given media/user-image.json and media/tool-content.json, when the unchanged Python run_state_from_json reads them in the uv image, then each raises LugosError wire_invalid whose message starts with the path ending content[1].type for the user image and toolResults[0].kind for tool content; neither resumes nor drops a field', () => {
    const outcomes = readAll()
    expect(outcomes.map(({ file, reader }) => `${file} ${reader}`)).toEqual([
      'user-image.json run_record_from_json',
      'user-image.json run_state_from_json',
      'tool-content.json run_record_from_json',
      'tool-content.json run_state_from_json',
    ])
    for (const outcome of outcomes) {
      expect(outcome.read).toBeUndefined()
      expect(outcome).toMatchObject({ error: 'LugosError', code: 'wire_invalid' })
      const path = outcome.message?.split(' must be ')[0] ?? ''
      if (outcome.file === 'user-image.json') {
        expect(path).toMatch(/(?:^|\.)messages\[0\]\.content\[1\]\.type$/)
      } else {
        expect(path).toMatch(/(?:^|\.)toolResults\[0\]\.kind$/)
      }
    }
  })
})
