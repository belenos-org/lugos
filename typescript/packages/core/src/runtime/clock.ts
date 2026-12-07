// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import type { Clock } from '../ports/clock.ts'

/** The default `Clock`: the system time. The only file of the core that reads it. */
export const systemClock: Clock = { now: () => Date.now() }
