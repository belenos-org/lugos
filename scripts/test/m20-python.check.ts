// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-MED16, Python (M20 T5, ADR 0025 §8; amended in M21 T4, ADR 0026 §7) and FR-PMD14's Python
// half: the ported Python readers read the two media records the reference writes
// (`conformance/fixtures/media/`) with their parts, and fail closed on what they do not know: a
// record derived from each with a part type `audio` or a tool result kind `x` raises `LugosError`
// `wire_invalid` naming the path, so nothing resumes from it. It needs the Python environment:
// `scripts/ci-local.sh py-check` runs this file in the uv 3.11 image, and `bun test` does not
// collect it in the Bun image, which has no Python. It runs the `lugos.core` of `python/.venv`, and
// adds no file under `python/`.
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(import.meta.dirname, '../..')
const PYTHON = join(ROOT, 'python/.venv/bin/python')
const MEDIA = join(ROOT, 'conformance/fixtures/media')

/**
 * For each record file, what the two readers do with the record and with the record derived
 * from it: `run_record_from_json` over the record, as the corpus reader does, and
 * `run_state_from_json` over its state. Each line is JSON: the error's class, code and message,
 * or `read` with whether the reader wrote the value back equal to what it read (`kept`).
 */
const READER = `
import copy, json, sys
from lugos.core import (
    LugosError, run_record_from_json, run_record_to_json, run_state_from_json, run_state_to_json,
)

def derived(record, form):
    changed = copy.deepcopy(record)
    if form == "audio":
        changed["state"]["messages"][0]["content"][1]["type"] = "audio"
    elif form == "x":
        changed["state"]["toolResults"][0]["kind"] = "x"
    return changed

for path in sys.argv[1:]:
    with open(path, encoding="utf-8") as file:
        given = json.load(file)
    name = path.rsplit("/", 1)[-1]
    for form in ("record", "audio" if name == "user-image.json" else "x"):
        record = derived(given, form)
        state = record["state"]
        for reader, read in (
            ("run_record_from_json", lambda: run_record_to_json(run_record_from_json(record)) == record),
            ("run_state_from_json", lambda: run_state_to_json(run_state_from_json(state)) == state),
        ):
            try:
                kept = read()
            except LugosError as error:
                outcome = {"error": type(error).__name__, "code": error.code, "message": error.message}
            else:
                outcome = {"read": True, "kept": kept}
            print(json.dumps({"file": name, "form": form, "reader": reader, **outcome}))
`

type Outcome = {
  readonly file: string
  readonly form: string
  readonly reader: string
  readonly error?: string
  readonly code?: string
  readonly message?: string
  readonly read?: true
  readonly kept?: boolean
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

/** Expects the derived records' outcomes: `wire_invalid` naming the unknown part type or kind. */
function expectFailsClosed(outcomes: readonly Outcome[]) {
  const derived = outcomes.filter(({ form }) => form !== 'record')
  expect(derived.map(({ file, form, reader }) => `${file} ${form} ${reader}`)).toEqual([
    'user-image.json audio run_record_from_json',
    'user-image.json audio run_state_from_json',
    'tool-content.json x run_record_from_json',
    'tool-content.json x run_state_from_json',
  ])
  for (const outcome of derived) {
    expect(outcome.read).toBeUndefined()
    expect(outcome).toMatchObject({ error: 'LugosError', code: 'wire_invalid' })
    const path = outcome.message?.split(' must be ')[0] ?? ''
    if (outcome.file === 'user-image.json') {
      expect(path).toMatch(/(?:^|\.)messages\[0\]\.content\[1\]\.type$/)
    } else {
      expect(path).toMatch(/(?:^|\.)toolResults\[0\]\.kind$/)
    }
  }
}

describe('Python reads the media records and fails closed on what it does not know', () => {
  it('FR-MED16: given records derived from media/user-image.json and media/tool-content.json with a part type audio and a tool result kind x, when the Python run_record_from_json and run_state_from_json read them in the uv image, then each raises LugosError wire_invalid whose message starts with the path ending content[1].type for the part type and toolResults[0].kind for the kind; nothing resumes from them', () => {
    expectFailsClosed(readAll())
  })

  it('FR-PMD14: given media/user-image.json and media/tool-content.json, and records derived from them with a part type audio and a tool result kind x, when the ported run_record_from_json and run_state_from_json read them in the uv image, then both media records read with their parts, written back equal, and the derived records give wire_invalid naming the path, nothing resumed', () => {
    const outcomes = readAll()
    expect(outcomes.filter(({ form }) => form === 'record')).toEqual(
      ['user-image.json', 'tool-content.json'].flatMap((file) =>
        ['run_record_from_json', 'run_state_from_json'].map((reader) => ({
          file,
          form: 'record',
          reader,
          read: true,
          kept: true,
        })),
      ),
    )
    expectFailsClosed(outcomes)
  })
})
