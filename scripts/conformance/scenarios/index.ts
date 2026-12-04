// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Every scenario behind the event fixtures (ADR 0018, section 4).
import type { Scenario } from '../events.ts'
import { CORE_CODE } from './core-code.ts'
import { CORE_DATA } from './core-data.ts'
import { PROVIDER } from './provider.ts'
import { TOOLS } from './tools.ts'

export const SCENARIOS: readonly Scenario[] = [...CORE_DATA, ...CORE_CODE, ...TOOLS, ...PROVIDER]
