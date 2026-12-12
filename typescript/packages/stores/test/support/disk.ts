// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// What a test sees on the disk of a JSON storage, without the storage, and a trace of its calls.
import * as fs from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import type { Files } from '../../src/runtime/json-storage.ts'

/** Every file and folder under `folder`. */
export const pathsIn = (folder: string) =>
  fs.readdirSync(folder, { recursive: true, encoding: 'utf8' }).map((name) => join(folder, name))
const isFile = (path: string) => fs.statSync(path).isFile()
/** Whether a file under `folder` holds `text`. */
export const holds = (folder: string, text: string) =>
  pathsIn(folder).some((path) => isFile(path) && fs.readFileSync(path, 'utf8').includes(text))
/** The files of the revisions of record `id` that are in place, oldest first. */
export const revisionsOf = (folder: string, id: string) =>
  pathsIn(folder)
    .filter((path) => path.split('/').includes(`id=${id}`) && /^\d+\.json$/.test(basename(path)))
    .sort((a, b) => Number.parseInt(basename(a), 10) - Number.parseInt(basename(b), 10))
/** What a save under way, or a dead process, left. */
export const draftsIn = (folder: string) =>
  pathsIn(folder).filter((path) =>
    relative(folder, path)
      .split('/')
      .some((name) => name.startsWith('.')),
  )

export type Step = { readonly call: string; readonly path: string; readonly from?: string }
/** A file system that tells `steps` what is flushed, named and removed, in order. */
export function traced(steps: Step[]): Files {
  const opened = new Map<number, string>()
  const calls: Files = {
    ...fs,
    openSync(path, ...rest) {
      const file = fs.openSync(path, ...rest)
      opened.set(file, String(path))
      return file
    },
    writeSync: new Proxy(fs.writeSync, {
      apply(write, self, args) {
        steps.push({ call: 'write', path: opened.get(Number(args[0])) ?? '' })
        return Reflect.apply(write, self, args)
      },
    }),
    fsyncSync(file) {
      steps.push({ call: 'flush', path: opened.get(file) ?? '' })
      fs.fsyncSync(file)
    },
    linkSync(from, to) {
      steps.push({ call: 'name', path: String(to), from: String(from) })
      fs.linkSync(from, to)
    },
    rmSync(path, options) {
      if (fs.existsSync(path)) steps.push({ call: 'remove', path: String(path) })
      fs.rmSync(path, options)
    },
  }
  return {
    ...calls,
    // Not in `Files` before a storage moves folders.
    ...{
      renameSync(from: fs.PathLike, to: fs.PathLike) {
        steps.push({ call: 'name', path: String(to), from: String(from) })
        fs.renameSync(from, to)
      },
    },
  }
}
/** `path` and the folders above it, up to `root`. */
export const upTo = (root: string, path: string): string[] =>
  path === root || path === dirname(path) ? [path] : [path, ...upTo(root, dirname(path))]
