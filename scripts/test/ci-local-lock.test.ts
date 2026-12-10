// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// One run of `scripts/ci-local.sh` per tree at a time, and the timing summary of `all` (lugos-270).
// Each test copies the script into a tree of its own, since the lock is keyed by the tree the
// script sits in; `LUGOS_CI_SELF` replaces each stage with a stub that logs when it starts and
// ends, and `CONTAINER` replaces the container engine with a stub that does nothing. No container
// runs.
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const script = join(import.meta.dirname, '../ci-local.sh')

const LANES: Record<string, string[]> = {
  node: ['test-bun', 'test-node', 'test-node24', 'test-node26'],
  python: ['py-check', 'py-test', 'py-test-latest', 'py-pack'],
  rust: ['rs-check', 'rs-test', 'rs-test-latest', 'rs-pack'],
}
const SERIAL = ['dco', 'pin', 'install', 'check', 'interop', 'pack']

const folders: string[] = []
const children: ChildProcess[] = []
afterEach(() => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.pid !== undefined) {
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {}
    }
  }
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

function folder(): string {
  const path = mkdtempSync(join(tmpdir(), 'lugos-ci-lock-'))
  folders.push(path)
  return path
}

/** A tree holding a copy of the script, a stage stub that logs to `log` and a container stub. */
function tree(stageBody = 'sleep 0.2') {
  const path = folder()
  mkdirSync(join(path, 'scripts'))
  cpSync(script, join(path, 'scripts/ci-local.sh'))
  const log = join(path, 'log')
  const stub = join(path, 'stage')
  writeFileSync(
    stub,
    [
      '#!/bin/sh',
      `echo "start $1 $(date +%s.%N)" >> '${log}'`,
      'echo "output of $1"',
      stageBody,
      'status=$?',
      `echo "end $1 $status $(date +%s.%N)" >> '${log}'`,
      'exit $status',
    ].join('\n'),
  )
  chmodSync(stub, 0o755)
  const engine = join(path, 'engine')
  writeFileSync(engine, '#!/bin/sh\nexit 0\n')
  chmodSync(engine, 0o755)
  const env = {
    ...process.env,
    LUGOS_CI_SELF: stub,
    CONTAINER: engine,
    LUGOS_CI_LOCKED: '',
    LUGOS_CI_WAIT: '',
  }
  return { path, script: join(path, 'scripts/ci-local.sh'), log, env }
}

type Tree = ReturnType<typeof tree>

function events(t: Tree): string[][] {
  return existsSync(t.log)
    ? readFileSync(t.log, 'utf8')
        .trim()
        .split('\n')
        .map((line) => line.split(' '))
    : []
}

/** Starts `all` on `t` in a process group of its own, so that a test can kill the whole run. */
function start(t: Tree, extra: Record<string, string> = {}) {
  const child = spawn('sh', [t.script, 'all'], {
    detached: true,
    env: { ...t.env, ...extra },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  children.push(child)
  let stderr = ''
  child.stderr?.on('data', (chunk) => {
    stderr += String(chunk)
  })
  child.stdout?.resume()
  const done = new Promise<{ status: number | null; stderr: string }>((resolve) => {
    child.on('close', (status) => resolve({ status, stderr }))
  })
  return { child, done }
}

async function until(condition: () => boolean, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for the condition')
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

const started = (t: Tree, stage: string) => () =>
  events(t).some((e) => e[0] === 'start' && e[1] === stage)
const timeOf = (t: Tree, kind: string, stage: string) =>
  Number(
    events(t)
      .find((e) => e[0] === kind && e[1] === stage)
      ?.at(-1),
  )

describe('scripts/ci-local.sh lock', () => {
  it('refuses a second run on the same tree, naming the running PID and its start time', async () => {
    const t = tree('sleep 0.4')
    const first = start(t)
    await until(started(t, 'dco'))
    const second = spawnSync('sh', [t.script, 'all'], { encoding: 'utf8', env: t.env })
    expect(second.status).toBe(75)
    expect(second.stderr).toContain(`pid ${first.child.pid}`)
    expect(second.stderr).toMatch(/started \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ/)
    expect(second.stderr).toContain('LUGOS_CI_WAIT=1')
    expect((await first.done).status).toBe(0)
  }, 30_000)

  it('refuses a stage that writes into the tree while a run holds it', async () => {
    const t = tree('sleep 0.4')
    const first = start(t)
    await until(started(t, 'dco'))
    const stage = spawnSync('sh', [t.script, 'test-bun'], { encoding: 'utf8', env: t.env })
    expect(stage.status).toBe(75)
    expect((await first.done).status).toBe(0)
  }, 30_000)

  it('queues a second run with LUGOS_CI_WAIT=1, which starts once the first ends', async () => {
    const t = tree('sleep 0.1')
    const first = start(t)
    await until(started(t, 'dco'))
    const second = start(t, { LUGOS_CI_WAIT: '1' })
    const [a, b] = await Promise.all([first.done, second.done])
    expect(a.status).toBe(0)
    expect(b.status).toBe(0)
    expect(b.stderr).toContain(`pid ${first.child.pid}`)
    const dcoStarts = events(t).filter((e) => e[0] === 'start' && e[1] === 'dco')
    expect(dcoStarts).toHaveLength(2)
    // The second run's first stage starts after the first run's last stage ended.
    const ends = events(t).filter((e) => e[0] === 'end' && e[1] === 'pack')
    expect(Number(dcoStarts[1]?.at(-1))).toBeGreaterThan(Number(ends[0]?.at(-1)))
  }, 30_000)

  it('runs two different trees at once', async () => {
    const a = tree('sleep 0.2')
    const b = tree('sleep 0.2')
    const [first, second] = [start(a), start(b)]
    const [ra, rb] = await Promise.all([first.done, second.done])
    expect(ra.status).toBe(0)
    expect(rb.status).toBe(0)
    // Their runs overlap: each started before the other ended.
    expect(timeOf(b, 'start', 'dco')).toBeLessThan(timeOf(a, 'end', 'pack'))
    expect(timeOf(a, 'start', 'dco')).toBeLessThan(timeOf(b, 'end', 'pack'))
  }, 30_000)

  it('lets a new run start after the first was killed with SIGKILL', async () => {
    const t = tree('sleep 5')
    const first = start(t)
    await until(started(t, 'dco'))
    process.kill(-(first.child.pid as number), 'SIGKILL')
    await first.done
    const fast = tree()
    // The same tree, with quick stages this time.
    const second = spawnSync('sh', [t.script, 'all'], {
      encoding: 'utf8',
      env: { ...t.env, LUGOS_CI_SELF: fast.env.LUGOS_CI_SELF },
    })
    expect(second.stderr).not.toContain('another run')
    expect(second.status).toBe(0)
  }, 30_000)

  it('lets the stages of the run that holds the lock run the script again', () => {
    // Each stage stub runs a real stage of the same script, as `self` does without the stub.
    const t = tree()
    const stub = join(t.path, 'nested')
    writeFileSync(stub, `#!/bin/sh\nexec sh '${t.script}' test-bun\n`)
    chmodSync(stub, 0o755)
    const result = spawnSync('sh', [t.script, 'all'], {
      encoding: 'utf8',
      env: { ...t.env, LUGOS_CI_SELF: stub },
      timeout: 20_000,
    })
    expect(result.stderr).not.toContain('another run')
    expect(result.status).toBe(0)
  }, 30_000)
})

describe('scripts/ci-local.sh all timing', () => {
  it('ends with a table of each stage, its lane, its verdict and its seconds, each lane and the whole', () => {
    const t = tree('sleep 0.2')
    const result = spawnSync('sh', [t.script, 'all'], { encoding: 'utf8', env: t.env })
    expect(result.status).toBe(0)
    const table = result.stdout.slice(result.stdout.lastIndexOf('==> timing'))
    for (const stage of SERIAL)
      expect(table).toMatch(new RegExp(`\\n${stage} +- +ok +\\d+\\.\\d\\n`))
    for (const [lane, stages] of Object.entries(LANES)) {
      for (const stage of stages) {
        expect(table).toMatch(new RegExp(`\\n${stage} +${lane} +ok +\\d+\\.\\d\\n`))
      }
      expect(table).toMatch(new RegExp(`\\nlane ${lane} +\\d+\\.\\d\\n`))
    }
    expect(table).toMatch(/\nall +\d+\.\d\n/)
  }, 30_000)

  it('still fails when a planted stage after the lanes fails, and marks it in the table', () => {
    const t = tree('sleep 0.05; [ "$1" != pack ]')
    const result = spawnSync('sh', [t.script, 'all'], { encoding: 'utf8', env: t.env })
    expect(result.status).not.toBe(0)
    const table = result.stdout.slice(result.stdout.lastIndexOf('==> timing'))
    expect(table).toMatch(/\npack +- +failed +\d+\.\d\n/)
  }, 30_000)

  it('still fails when a planted stage of a lane fails, and marks it in the table', () => {
    const t = tree('sleep 0.05; [ "$1" != rs-test ]')
    const result = spawnSync('sh', [t.script, 'all'], { encoding: 'utf8', env: t.env })
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('all: failed lanes: rust')
    const table = result.stdout.slice(result.stdout.lastIndexOf('==> timing'))
    expect(table).toMatch(/\nrs-test +rust +failed +\d+\.\d\n/)
    expect(table).not.toMatch(/\nrs-test-latest /)
    expect(table).not.toMatch(/\ninterop /)
  }, 30_000)
})
