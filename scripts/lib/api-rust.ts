// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG28 (ADR 0018, section 8): the public API of each Rust crate, `api/rust/<folder>.txt`,
// written from the crate's rustdoc JSON as one sorted line per public item: functions, structs
// and their public fields, enums and their variants, traits and their items, inherent methods,
// the traits a type implements (not the auto and blanket ones), type aliases and constants, each
// with its full signature, under the path a caller names (`lugos_core::AgentEvent::RunError`).
// Types are written by their last path segment, so moving an item between private modules does
// not change the snapshot. `#[doc(hidden)]` items, such as `lugos_core::machine` and
// `lugos_provider_http::internal`, are not API: rustdoc leaves them out. rustdoc's JSON output is
// unstable, so it is read only from the MSRV toolchain (1.85.1, format 37), with RUSTC_BOOTSTRAP.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { SNAPSHOT_DIRECTORIES } from './layout.ts'

export type RustApiDifference = { crate: string; snapshot: string; reason: string }

// rustdoc JSON is untyped here: each accessor checks what it reads.
// biome-ignore lint/suspicious/noExplicitAny: the JSON of an unstable format, read defensively
type Json = any

/** The attributes kept in a line: those that change what a caller may write. */
const KEPT_ATTRIBUTES = ['#[non_exhaustive]', '#[must_use]']

const last = (path: string) => path.split('::').at(-1) ?? path

function renderArgs(args: Json): string {
  if (args === null || args === undefined) return ''
  if (args.angle_bracketed) {
    const parts: string[] = (args.angle_bracketed.args ?? []).map((arg: Json) => {
      if (arg === 'infer') return '_'
      if (arg.type !== undefined) return renderType(arg.type)
      if (arg.lifetime !== undefined) return arg.lifetime
      if (arg.const !== undefined) return arg.const.expr ?? '_'
      return '?'
    })
    for (const constraint of args.angle_bracketed.constraints ?? []) {
      const binding = constraint.binding ?? {}
      if (binding.equality?.type !== undefined)
        parts.push(`${constraint.name} = ${renderType(binding.equality.type)}`)
      else if (binding.constraint !== undefined)
        parts.push(`${constraint.name}: ${renderBounds(binding.constraint)}`)
    }
    return parts.length === 0 ? '' : `<${parts.join(', ')}>`
  }
  if (args.parenthesized) {
    const inputs = (args.parenthesized.inputs ?? []).map(renderType).join(', ')
    const output = args.parenthesized.output
    return `(${inputs})${output ? ` -> ${renderType(output)}` : ''}`
  }
  return ''
}

const renderPath = (path: Json): string =>
  `${last(path.path ?? path.name ?? '?')}${renderArgs(path.args)}`

function renderBound(bound: Json): string {
  if (bound.trait_bound) {
    const modifier = bound.trait_bound.modifier === 'maybe' ? '?' : ''
    const params = bound.trait_bound.generic_params ?? []
    const higher = params.length > 0 ? `for<${params.map((p: Json) => p.name).join(', ')}> ` : ''
    return `${higher}${modifier}${renderPath(bound.trait_bound.trait)}`
  }
  if (bound.outlives !== undefined) return bound.outlives
  if (bound.use !== undefined) return `use<${bound.use.join(', ')}>`
  return '?'
}

const renderBounds = (bounds: Json[]): string => bounds.map(renderBound).join(' + ')

function renderType(type: Json): string {
  if (type === null || type === undefined) return '()'
  if (type.resolved_path) return renderPath(type.resolved_path)
  if (type.generic !== undefined) return type.generic
  if (type.primitive !== undefined) return type.primitive
  if (type.tuple) return `(${type.tuple.map(renderType).join(', ')})`
  if (type.slice) return `[${renderType(type.slice)}]`
  if (type.array) return `[${renderType(type.array.type)}; ${type.array.len}]`
  if (type.infer !== undefined) return '_'
  if (type.borrowed_ref) {
    const { lifetime, is_mutable, type: inner } = type.borrowed_ref
    return `&${lifetime ? `${lifetime} ` : ''}${is_mutable ? 'mut ' : ''}${renderType(inner)}`
  }
  if (type.raw_pointer)
    return `*${type.raw_pointer.is_mutable ? 'mut' : 'const'} ${renderType(type.raw_pointer.type)}`
  if (type.dyn_trait) {
    const traits = type.dyn_trait.traits.map((item: Json) =>
      renderBound({ trait_bound: { ...item, modifier: 'none' } }),
    )
    if (type.dyn_trait.lifetime) traits.push(type.dyn_trait.lifetime)
    return `dyn ${traits.join(' + ')}`
  }
  if (type.impl_trait) return `impl ${renderBounds(type.impl_trait)}`
  if (type.function_pointer) {
    const sig = type.function_pointer.sig ?? type.function_pointer.decl
    const inputs = sig.inputs.map(([, input]: [string, Json]) => renderType(input)).join(', ')
    return `fn(${inputs})${sig.output ? ` -> ${renderType(sig.output)}` : ''}`
  }
  if (type.qualified_path) {
    const { name, self_type, trait } = type.qualified_path
    return trait
      ? `<${renderType(self_type)} as ${renderPath(trait)}>::${name}`
      : `${renderType(self_type)}::${name}`
  }
  return '?'
}

function renderGenerics(generics: Json): { params: string; where: string } {
  const params: string[] = []
  for (const param of generics?.params ?? []) {
    const kind = param.kind ?? {}
    if (kind.lifetime !== undefined) {
      const outlives: string[] = kind.lifetime.outlives ?? []
      params.push(outlives.length > 0 ? `${param.name}: ${outlives.join(' + ')}` : param.name)
    } else if (kind.type !== undefined) {
      if (kind.type.is_synthetic) continue
      const bounds = kind.type.bounds ?? []
      const fallback = kind.type.default ? ` = ${renderType(kind.type.default)}` : ''
      params.push(`${param.name}${bounds.length > 0 ? `: ${renderBounds(bounds)}` : ''}${fallback}`)
    } else if (kind.const !== undefined) {
      params.push(`const ${param.name}: ${renderType(kind.const.type)}`)
    }
  }
  const predicates = (generics?.where_predicates ?? []).map((predicate: Json) => {
    if (predicate.bound_predicate) {
      const { type, bounds } = predicate.bound_predicate
      return `${renderType(type)}: ${renderBounds(bounds)}`
    }
    if (predicate.lifetime_predicate) {
      const { lifetime, outlives } = predicate.lifetime_predicate
      return `${lifetime}: ${outlives.join(' + ')}`
    }
    if (predicate.eq_predicate) {
      const { lhs, rhs } = predicate.eq_predicate
      return `${renderType(lhs)} = ${renderType(rhs?.type ?? rhs)}`
    }
    return '?'
  })
  return {
    params: params.length > 0 ? `<${params.join(', ')}>` : '',
    where: predicates.length > 0 ? ` where ${predicates.join(', ')}` : '',
  }
}

function attributesOf(item: Json): string {
  const kept = (item.attrs ?? []).filter((attribute: unknown) =>
    KEPT_ATTRIBUTES.includes(String(attribute)),
  )
  return kept.length > 0 ? `${kept.join(' ')} ` : ''
}

function renderSelf(type: Json): string | undefined {
  if (type.generic === 'Self') return 'self'
  const reference = type.borrowed_ref
  if (reference?.type?.generic !== 'Self') return undefined
  return `&${reference.lifetime ? `${reference.lifetime} ` : ''}${reference.is_mutable ? 'mut ' : ''}self`
}

function renderFunction(item: Json, path: string): string {
  const fn = item.inner.function
  const sig = fn.sig ?? fn.decl
  const header = fn.header ?? {}
  const qualifiers = `${header.is_const ? 'const ' : ''}${header.is_async ? 'async ' : ''}${header.is_unsafe ? 'unsafe ' : ''}`
  const { params, where } = renderGenerics(fn.generics)
  const inputs = sig.inputs
    .map(([name, type]: [string, Json]) =>
      name === 'self'
        ? (renderSelf(type) ?? `self: ${renderType(type)}`)
        : `${name}: ${renderType(type)}`,
    )
    .join(', ')
  const output = sig.output ? ` -> ${renderType(sig.output)}` : ''
  return `${attributesOf(item)}pub ${qualifiers}fn ${path}${params}(${inputs})${output}${where}`
}

/** The lines of one crate's public API, sorted, from its rustdoc JSON. */
export function renderRustApi(doc: Json, crateName: string): string[] {
  const index: Record<string, Json> = doc.index
  const lines = new Set<string>()
  const visited = new Set<string>()

  const fields = (ids: (number | null)[], path: string) => {
    for (const id of ids) {
      if (id === null) continue
      const field = index[String(id)]
      if (field === undefined || field.visibility !== 'public') continue
      lines.add(`pub field ${path}::${field.name}: ${renderType(field.inner.struct_field)}`)
    }
  }

  const impls = (ids: number[], path: string) => {
    for (const id of ids) {
      const impl = index[String(id)]?.inner?.impl
      if (impl === undefined || impl.is_synthetic || impl.blanket_impl) continue
      const { params, where } = renderGenerics(impl.generics)
      if (impl.trait) {
        const negative = impl.is_negative ? '!' : ''
        lines.add(
          `impl${params} ${negative}${renderPath(impl.trait)} for ${renderType(impl.for)}${where}`,
        )
        continue
      }
      for (const itemId of impl.items) {
        const member = index[String(itemId)]
        if (member === undefined || member.visibility !== 'public') continue
        if (member.inner.function) lines.add(renderFunction(member, `${path}::${member.name}`))
        else if (member.inner.assoc_const)
          lines.add(
            `pub const ${path}::${member.name}: ${renderType(member.inner.assoc_const.type)}`,
          )
      }
    }
  }

  const variants = (ids: number[], path: string) => {
    for (const variantId of ids) {
      const variant = index[String(variantId)]
      const kind = variant.inner.variant.kind
      const typesOf = (fieldIds: (number | null)[]) =>
        fieldIds
          .filter((field): field is number => field !== null)
          .map((field) => index[String(field)])
      let shape = ''
      if (kind?.tuple) {
        const types = typesOf(kind.tuple).map((field) => renderType(field.inner.struct_field))
        shape = `(${types.join(', ')})`
      } else if (kind?.struct) {
        const named = typesOf(kind.struct.fields).map(
          (field) => `${field.name}: ${renderType(field.inner.struct_field)}`,
        )
        shape = ` { ${named.join(', ')} }`
      }
      lines.add(`${attributesOf(variant)}pub variant ${path}::${variant.name}${shape}`)
    }
  }

  const visit = (id: number, name: string, prefix: string) => {
    const item = index[String(id)]
    const path = `${prefix}::${name}`
    if (item === undefined) {
      lines.add(`pub use ${path}`)
      return
    }
    if (visited.has(`${id}@${path}`)) return
    visited.add(`${id}@${path}`)
    const inner = item.inner
    const attributes = attributesOf(item)
    if (inner.module) {
      members(inner.module.items, path)
    } else if (inner.function) {
      lines.add(renderFunction(item, path))
    } else if (inner.struct) {
      const { params, where } = renderGenerics(inner.struct.generics)
      const kind = inner.struct.kind
      const shape = kind === 'unit' ? ';' : kind?.tuple ? '(…)' : ' { … }'
      lines.add(`${attributes}pub struct ${path}${params}${where}${shape}`)
      if (kind?.plain) fields(kind.plain.fields, path)
      if (kind?.tuple) fields(kind.tuple, path)
      impls(inner.struct.impls ?? [], path)
    } else if (inner.enum) {
      const { params, where } = renderGenerics(inner.enum.generics)
      lines.add(`${attributes}pub enum ${path}${params}${where}`)
      variants(inner.enum.variants, path)
      impls(inner.enum.impls ?? [], path)
    } else if (inner.trait) {
      const { params, where } = renderGenerics(inner.trait.generics)
      const bounds = inner.trait.bounds ?? []
      const supertraits = bounds.length > 0 ? `: ${renderBounds(bounds)}` : ''
      lines.add(`pub trait ${path}${params}${supertraits}${where}`)
      for (const itemId of inner.trait.items) {
        const member = index[String(itemId)]
        if (member === undefined) continue
        if (member.inner.function) {
          const provided = member.inner.function.has_body ? ' (provided)' : ''
          lines.add(`${renderFunction(member, `${path}::${member.name}`)}${provided}`)
        } else if (member.inner.assoc_type) lines.add(`pub type ${path}::${member.name}`)
        else if (member.inner.assoc_const)
          lines.add(
            `pub const ${path}::${member.name}: ${renderType(member.inner.assoc_const.type)}`,
          )
      }
    } else if (inner.type_alias) {
      const { params, where } = renderGenerics(inner.type_alias.generics)
      lines.add(`pub type ${path}${params}${where} = ${renderType(inner.type_alias.type)}`)
    } else if (inner.constant) {
      lines.add(`pub const ${path}: ${renderType(inner.constant.type)}`)
    } else if (inner.static) {
      lines.add(`pub static ${path}: ${renderType(inner.static.type)}`)
    } else if (inner.macro !== undefined) {
      lines.add(`macro ${path}!`)
    } else {
      lines.add(`pub ${Object.keys(inner)[0]} ${path}`)
    }
  }

  function members(ids: number[], path: string) {
    for (const child of ids) {
      const entry = index[String(child)]
      if (entry === undefined || entry.visibility !== 'public') continue
      const use = entry.inner.use
      if (use === undefined) visit(child, entry.name, path)
      else if (!use.is_glob && use.id !== null) visit(use.id, use.name, path)
      else lines.add(`pub use ${use.source}${use.is_glob ? '::*' : ''}`)
    }
  }

  members(index[String(doc.root)].inner.module.items, crateName.replace(/-/g, '_'))
  return [...lines].sort()
}

/** The crate folders under `rust/` with their package names, sorted by folder. */
function cratesOf(root: string): { folder: string; name: string }[] {
  const base = join(root, 'rust')
  if (!existsSync(base)) return []
  return readdirSync(base, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(base, entry.name, 'src/lib.rs')))
    .map((entry) => entry.name)
    .sort()
    .map((folder) => {
      const manifest = readFileSync(join(base, folder, 'Cargo.toml'), 'utf8')
      return { folder, name: /^name\s*=\s*"([^"]+)"/m.exec(manifest)?.[1] ?? folder }
    })
}

/** The lines added and removed between two snapshots, as `+ line` and `- line`. */
function changes(before: string, after: string): string[] {
  const old = new Set(before.split('\n').filter((line) => line !== ''))
  const now = new Set(after.split('\n').filter((line) => line !== ''))
  return [
    ...[...now].filter((line) => !old.has(line)).map((line) => `+ ${line}`),
    ...[...old].filter((line) => !now.has(line)).map((line) => `- ${line}`),
  ]
}

/**
 * Compares each crate's API with `api/rust/<folder>.txt`, or rewrites the snapshots with `update`.
 * Runs `cargo rustdoc` offline and locked in `root/rust`; needs the Rust toolchain.
 */
export async function checkRustApi(
  root: string,
  options: { update?: boolean } = {},
): Promise<RustApiDifference[]> {
  const differences: RustApiDifference[] = []
  const crates = cratesOf(root)
  const folders = new Set(crates.map((crate) => `${crate.folder}.txt`))
  const stale = existsSync(join(root, SNAPSHOT_DIRECTORIES.rust))
    ? readdirSync(join(root, SNAPSHOT_DIRECTORIES.rust))
    : []
  for (const file of stale.filter((name) => !folders.has(name)).sort()) {
    const reason = 'has no crate under rust/: remove it'
    differences.push({
      crate: file.replace(/\.txt$/, ''),
      snapshot: `${SNAPSHOT_DIRECTORIES.rust}/${file}`,
      reason,
    })
  }
  for (const { folder, name } of crates) {
    const snapshot = `${SNAPSHOT_DIRECTORIES.rust}/${folder}.txt`
    const result = spawnSync(
      'cargo',
      [
        ...['rustdoc', '--offline', '--locked', '-p', name, '--lib', '--'],
        ...['-Z', 'unstable-options', '--output-format', 'json'],
      ],
      {
        cwd: join(root, 'rust'),
        encoding: 'utf8',
        env: { ...process.env, RUSTC_BOOTSTRAP: '1' },
        maxBuffer: 256 * 1024 * 1024,
      },
    )
    if (result.status !== 0) {
      process.stderr.write(result.stderr ?? '')
      const reason = `cargo rustdoc failed (exit ${result.status})`
      differences.push({ crate: name, snapshot, reason })
      continue
    }
    const json = join(root, 'rust/target/doc', `${name.replace(/-/g, '_')}.json`)
    const text = `${renderRustApi(JSON.parse(readFileSync(json, 'utf8')), name).join('\n')}\n`
    const path = join(root, snapshot)
    if (options.update) {
      mkdirSync(join(root, SNAPSHOT_DIRECTORIES.rust), { recursive: true })
      writeFileSync(path, text)
      continue
    }
    if (!existsSync(path)) {
      const reason = 'no snapshot: run bun scripts/check-api.ts --rust --update in the Rust image'
      differences.push({ crate: name, snapshot, reason })
      continue
    }
    const committed = readFileSync(path, 'utf8')
    if (committed === text) continue
    const reason = `differs from the generated API: ${changes(committed, text).join('; ')}`
    differences.push({ crate: name, snapshot, reason })
  }
  return differences
}
