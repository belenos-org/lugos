// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The order of `scripts/ci-local.sh all` and the volume its containers share. Each stage of `all`
// runs as its own invocation of the script, which `LUGOS_CI_SELF` replaces here with a stub that
// logs when each stage starts and ends; `CONTAINER` replaces the container engine with a stub that
// logs its arguments. No container runs.
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const root = join(import.meta.dirname, '../..')
const script = join(root, 'scripts/ci-local.sh')

const PREFIX = ['dco', 'pin', 'install', 'check']
const LANES = {
  node: ['test-bun', 'test-node', 'test-node24', 'test-node26'],
  python: ['py-check', 'py-test', 'py-test-latest', 'py-pack'],
  rust: ['rs-check', 'rs-test', 'rs-test-latest', 'rs-pack'],
}
const SUFFIX = ['interop', 'pack']

const folders: string[] = []
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

/** A folder holding an executable `stub` with `body`, and the log it writes to. */
function stub(body: string): { folder: string; program: string; log: string } {
  const folder = mkdtempSync(join(tmpdir(), 'lugos-ci-local-'))
  folders.push(folder)
  const program = join(folder, 'stub')
  const log = join(folder, 'log')
  writeFileSync(program, `#!/bin/sh\nLOG='${log}'\n${body}\n`)
  chmodSync(program, 0o755)
  return { folder, program, log }
}

/** Runs `all` with each stage replaced by a stub that sleeps, failing the stage named `fail`. */
function all(fail = '') {
  const { program, log } = stub(
    [
      'echo "start $1" >> "$LOG"',
      'echo "output of $1"',
      'sleep 0.3',
      'if [ "$1" = "$FAIL" ]; then echo "end $1 failed" >> "$LOG"; exit 3; fi',
      'echo "end $1" >> "$LOG"',
    ].join('\n'),
  )
  // A container engine that does nothing, so that no stage reaches a real container.
  const engine = stub('exit 0').program
  const result = spawnSync('sh', [script, 'all'], {
    encoding: 'utf8',
    env: { ...process.env, LUGOS_CI_SELF: program, CONTAINER: engine, FAIL: fail },
  })
  const events = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []
  return { ...result, events }
}

describe('scripts/ci-local.sh all', () => {
  it('runs dco, pin, install and check in order, then the three lanes at once, each lane in order, then interop and pack', () => {
    const { status, events, stdout } = all()
    expect(status).toBe(0)
    expect(events.slice(0, 8)).toEqual(
      PREFIX.flatMap((stage) => [`start ${stage}`, `end ${stage}`]),
    )
    expect(events.slice(-4)).toEqual(SUFFIX.flatMap((stage) => [`start ${stage}`, `end ${stage}`]))
    const lanes = events.slice(8, -4)
    for (const stages of Object.values(LANES)) {
      const own = lanes.filter((event) => stages.includes(event.split(' ')[1] ?? ''))
      expect(own).toEqual(stages.flatMap((stage) => [`start ${stage}`, `end ${stage}`]))
    }
    const firstEnd = lanes.findIndex((event) => event.startsWith('end '))
    const firstStarts = Object.values(LANES).map((stages) => lanes.indexOf(`start ${stages[0]}`))
    for (const start of firstStarts) expect(start).toBeLessThan(firstEnd)
    // Each lane's output is printed whole, node, then python, then rust.
    const outputs = stdout.split('\n').filter((line) => line.startsWith('output of '))
    expect(outputs).toEqual(
      [...PREFIX, ...LANES.node, ...LANES.python, ...LANES.rust, ...SUFFIX].map(
        (stage) => `output of ${stage}`,
      ),
    )
  })

  it('stops a lane at its failing stage, lets the other lanes finish, names the lane and runs neither interop nor pack', () => {
    const { status, events, stderr } = all('py-test')
    expect(status).not.toBe(0)
    expect(events).toContain('end py-test failed')
    expect(events).not.toContain('start py-test-latest')
    expect(events).toContain('end rs-pack')
    expect(events).toContain('end test-node26')
    expect(events).not.toContain('start interop')
    expect(events).not.toContain('start pack')
    expect(stderr).toContain('all: failed lanes: python')
  })

  it('stops before the lanes when a stage of the prefix fails', () => {
    const { status, events } = all('install')
    expect(status).not.toBe(0)
    expect(events).toEqual([
      'start dco',
      'end dco',
      'start pin',
      'end pin',
      'start install',
      'end install failed',
    ])
  })
})

describe('scripts/ci-local.sh run', () => {
  it('mounts the tree with a shared SELinux label (:z), so that containers can run at once', () => {
    const { program, log } = stub('echo "$*" >> "$LOG"')
    const result = spawnSync('sh', [script, 'py-test'], {
      encoding: 'utf8',
      env: { ...process.env, CONTAINER: program },
    })
    expect(result.status).toBe(0)
    const line = readFileSync(log, 'utf8').trim()
    expect(line).toContain(`-v ${root}:/app:z `)
    expect(line).not.toContain(':/app:Z')
  })
})
