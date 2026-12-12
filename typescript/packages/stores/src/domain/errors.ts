// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The errors a store throws. An expected outcome (a conflict, a lost lease) is a value instead.
import { LugosError } from '@lugos/core'

/** A record moved at each of the 50 attempts to change it: nothing was changed. */
export class StoreBusy extends LugosError {
  override readonly name: string = 'StoreBusy'
  constructor(what: string) {
    super('store_busy', `${what} moved at each attempt to change it, and is unchanged`)
  }
}

/**
 * A change may or may not be done: its storage could not tell, and the record no longer says.
 * Treat the run as after a crash: load it again, and recover it once its lease has expired.
 */
export class StoreUnknownOutcome extends LugosError {
  override readonly name: string = 'StoreUnknownOutcome'
  constructor(what: string) {
    super('store_unknown_outcome', `nobody can tell whether the change of ${what} is done`)
  }
}

/** A record that cannot be read: `file` names it, for a person to look at or to delete it. */
export class StoreDamaged extends LugosError {
  override readonly name: string = 'StoreDamaged'
  readonly file: string
  /** With them, the record can be deleted; the key is absent when nothing readable names it. */
  readonly revision: number
  readonly key?: { readonly kind: string; readonly tenant?: string; readonly id: string }
  constructor({ file, revision, key }: Pick<StoreDamaged, 'file' | 'revision' | 'key'>) {
    super('store_damaged', `${file} is damaged; its older revisions may be beside it`)
    this.file = file
    this.revision = revision
    if (key) this.key = key
  }
}
