// SPDX-License-Identifier: CECILL-C
import type { IdGen } from '../ports/clock.ts'

/** The default `IdGen`: random UUIDs. The only file of the core that reads randomness. */
export const randomIds: IdGen = { next: () => crypto.randomUUID() }
