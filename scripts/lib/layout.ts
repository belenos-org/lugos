// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The repository layout (ADR 0019): where each language's tree lives, and how a path identity,
// written relative to its language root, becomes a path of the repository. This module is the only
// place that names the TypeScript language root.
import { existsSync, readdirSync } from 'node:fs'
import { join, posix } from 'node:path'

/** Each language's tree, relative to the repository root (ADR 0019 §1). */
export const LANGUAGE_ROOTS = { typescript: 'typescript', python: 'python', rust: 'rust' } as const

/** The Python and Rust API snapshots, relative to the repository root. */
export const SNAPSHOT_DIRECTORIES = { python: 'python/api', rust: 'rust/api' } as const

/** A repository and the root of its TypeScript tree, both absolute or both relative. */
export type Layout = { readonly repository: string; readonly typescript: string }

/**
 * A gate's root: a `Layout`, or one directory. One directory is a repository whose TypeScript tree
 * is its language root when that root holds `packages/`, and the directory itself otherwise (the
 * shape of a scratch repository in a planted test).
 */
export type Root = string | Layout

/** The repository that holds this module. */
export const REPOSITORY = join(import.meta.dirname, '../..')

/** The layout of a repository, by `LANGUAGE_ROOTS`. */
export function repositoryLayout(repository: string = REPOSITORY): Layout {
  return { repository, typescript: join(repository, LANGUAGE_ROOTS.typescript) }
}

/** The layout a gate reads from its root (see `Root`). */
export function layoutOf(root: Root): Layout {
  if (typeof root !== 'string') return root
  const layout = repositoryLayout(root)
  return existsSync(join(layout.typescript, 'packages'))
    ? layout
    : { repository: root, typescript: root }
}

/**
 * The layout of the repository a gate's entry point runs in, after checking that its TypeScript
 * tree is there: at least one package with a manifest and one API snapshot, so that a listing
 * never passes on nothing (ADR 0019 §5).
 */
export function referenceLayout(repository: string = REPOSITORY): Layout {
  const layout = repositoryLayout(repository)
  const packages = existsSync(join(layout.typescript, 'packages'))
    ? readdirSync(join(layout.typescript, 'packages'), { withFileTypes: true }).filter(
        (entry) =>
          entry.isDirectory() &&
          existsSync(join(layout.typescript, 'packages', entry.name, 'package.json')),
      )
    : []
  const snapshots = existsSync(join(layout.typescript, 'api'))
    ? readdirSync(join(layout.typescript, 'api')).filter((name) => name.endsWith('.d.ts'))
    : []
  if (packages.length === 0 || snapshots.length === 0) {
    throw new Error(
      `layout: the TypeScript tree at ${layout.typescript} has ${packages.length} package(s) and ${snapshots.length} API snapshot(s); each must be at least one`,
    )
  }
  return layout
}

/**
 * The repository-relative path of a path identity (ADR 0019 §2): an identity under `packages/`,
 * `examples/` or `api/<name>.d.ts` is relative to the TypeScript language root, one under
 * `api/python/` or `api/rust/` names that language's snapshot folder, and any other path is
 * relative to the repository root already.
 */
export function resolveReference(
  id: string,
  typescriptRoot: string = LANGUAGE_ROOTS.typescript,
  snapshots: { readonly python: string; readonly rust: string } = SNAPSHOT_DIRECTORIES,
): string {
  if (/^(?:packages|examples)\//.test(id) || /^api\/[^/]+\.d\.ts$/.test(id)) {
    return posix.join(typescriptRoot, id)
  }
  const snapshot = /^api\/(python|rust)\/(.+)$/.exec(id)
  if (snapshot?.[1] === 'python' || snapshot?.[1] === 'rust') {
    return posix.join(snapshots[snapshot[1]], snapshot[2] ?? '')
  }
  return id
}

/**
 * The file a path identity names in a gate's root: an identity of the TypeScript tree under the
 * layout's TypeScript root, any other under the repository (`resolveReference` for the rest).
 */
export function referenceFile(root: Root, id: string): string {
  const layout = layoutOf(root)
  if (/^(?:packages|examples)\//.test(id) || /^api\/[^/]+\.d\.ts$/.test(id)) {
    return join(layout.typescript, id)
  }
  return join(layout.repository, resolveReference(id))
}
