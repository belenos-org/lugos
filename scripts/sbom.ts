// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/sbom.ts <@lugos/name>             prints that package's CycloneDX 1.6 SBOM
//        bun scripts/sbom.ts --write                   writes typescript/packages/<dir>/sbom.cdx.json for every package
//        bun scripts/sbom.ts --python <lugos-name>     prints that Python distribution's SBOM, from python/uv.lock
//        bun scripts/sbom.ts --rust <lugos-name>       prints that crate's SBOM, from .cache/rust/metadata-all-features.json
//        bun scripts/sbom.ts --write-rust              writes rust/<dir>/sbom.cdx.json for every crate
//        bun scripts/sbom.ts --wheels <dir>            writes its SBOM into each lugos wheel of <dir> (needs python3)
// Read from the locks and the installed trees only (ADR 0013, section 6; ADR 0018, amendment of
// 2026-12-08); run it in a pinned image, after the install stage.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readEnvironment } from './lib/licences-python.ts'
import { METADATA_ALL_FEATURES_PATH } from './lib/licences-rust.ts'
import { addWheelSboms } from './lib/py-pack.ts'
import {
  closureOf,
  parseLock,
  serializeBom,
  storeLicences,
  toCycloneDx,
  workspaceNames,
  writeSboms,
} from './lib/sbom.ts'
import {
  type CargoMetadata,
  cargoMembers,
  parseUvLock,
  pythonSbom,
  rustSbom,
  uvLicences,
  uvMembers,
  writeRustSboms,
} from './lib/sbom-ports.ts'

const root = process.cwd()
const [argument, name] = process.argv.slice(2)
const refuse = (message: string) => {
  console.error(`sbom: ${message}`)
  process.exitCode = 2
}

if (argument === '--wheels') {
  const problems =
    name === undefined ? ['expected --wheels <dir>'] : await addWheelSboms(root, 'python3', name)
  for (const problem of problems) console.error(`sbom: ${problem}`)
  process.exitCode = problems.length === 0 ? 0 : 1
} else if (argument === '--python') {
  const packages = parseUvLock(readFileSync(join(root, 'python', 'uv.lock'), 'utf8'))
  if (name === undefined || !uvMembers(packages).includes(name)) {
    refuse(`expected --python and one of: ${uvMembers(packages).join(', ')}`)
  } else {
    const { dists } = await readEnvironment(join(root, 'python', '.venv'))
    process.stdout.write(pythonSbom(packages, name, uvLicences(root, packages, dists ?? [])))
  }
} else if (argument === '--rust' || argument === '--write-rust') {
  const metadata: CargoMetadata = JSON.parse(
    readFileSync(join(root, METADATA_ALL_FEATURES_PATH), 'utf8'),
  )
  const crates = cargoMembers(metadata).map((crate) => crate.name)
  if (argument === '--write-rust') {
    for (const path of writeRustSboms(root, metadata)) console.log(`sbom: ${path}`)
  } else if (name === undefined || !crates.includes(name)) {
    refuse(`expected --rust and one of: ${crates.join(', ')}`)
  } else {
    process.stdout.write(rustSbom(metadata, name))
  }
} else {
  const lock = parseLock(readFileSync(join(root, 'bun.lock'), 'utf8'))
  if (argument === '--write') {
    for (const path of writeSboms(root)) console.log(`sbom: ${path}`)
  } else if (argument !== undefined && workspaceNames(lock).includes(argument)) {
    const licenceOf = storeLicences(root, lock)
    process.stdout.write(serializeBom(toCycloneDx(closureOf(lock, argument, licenceOf))))
  } else {
    refuse(
      `expected --write, --python <name>, --rust <name>, --write-rust or one of: ${workspaceNames(lock).join(', ')}`,
    )
  }
}
