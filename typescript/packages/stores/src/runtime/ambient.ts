// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The only ambient parts of this package: time, ids, waits, and the folder of the short form
// `openStores({ app })`. Nothing here runs until the application opens a store.
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { type Clock, type IdGen, LugosConfigError } from '@lugos/core'
import { checkName } from './select.ts'

export const systemClock: Clock = { now: () => Date.now() }
export const randomIds: IdGen = { next: () => randomUUID() }

/** The user of this process; undefined on Windows, where modes do not say who can write a file. */
export const currentUser = () => process.getuid?.()

/** A random wait before one more attempt, longer as attempts go by. */
export const pause = (attempt: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, Math.random() * 2 * (attempt + 1)))

/**
 * The folder of an application's state (XDG Base Directory Specification 0.8):
 * `$XDG_STATE_HOME/<app>/lugos`, or `~/.local/state/<app>/lugos` when the variable is unset,
 * empty or relative.
 */
export function stateFolder(app: string): string {
  checkName('the name of the application', app)
  if (app === '.' || app === '..' || /[/\\\0]/.test(app)) {
    throw new LugosConfigError(`"${app}" is not a folder name: give a plain name as \`app\``)
  }
  const state = process.env.XDG_STATE_HOME ?? ''
  return join(isAbsolute(state) ? state : join(home(), '.local', 'state'), app, 'lugos')
}

function home(): string {
  let folder = ''
  try {
    folder = homedir()
  } catch {}
  if (isAbsolute(folder)) return folder
  throw new LugosConfigError(
    'there is no home directory to keep the stores in: give a folder, openStores(jsonStorage(folder))',
  )
}
