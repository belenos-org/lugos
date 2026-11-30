// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The public API of @lugos/a2ui. Only what this file exports is public.

export type { Catalog, CatalogComponent } from './domain/catalog.ts'
export { readCatalog } from './domain/catalog.ts'
export type { A2uiError, A2uiErrorCode } from './domain/messages.ts'
export { checkMessages } from './domain/messages.ts'
export type { A2uiActivity, A2uiPayload } from './runtime/carriers.ts'
export { a2uiActivity, a2uiPayload } from './runtime/carriers.ts'
