// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/sbom.ts <@lugos/name>   prints that package's CycloneDX 1.6 SBOM
//        bun scripts/sbom.ts --write          writes packages/<dir>/sbom.cdx.json for every package
// Read from bun.lock and the installed store only (ADR 0013, section 6); run it in the pinned Bun
// image, after the install stage.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  closureOf,
  parseLock,
  serializeBom,
  storeLicences,
  toCycloneDx,
  workspaceDirectory,
  workspaceNames,
} from './lib/sbom.ts'

const root = process.cwd()
const lock = parseLock(readFileSync(join(root, 'bun.lock'), 'utf8'))
const licenceOf = storeLicences(root, lock)
const sbom = (name: string): string => serializeBom(toCycloneDx(closureOf(lock, name, licenceOf)))

const argument = process.argv[2]
if (argument === '--write') {
  for (const name of workspaceNames(lock)) {
    const path = join(root, workspaceDirectory(lock, name), 'sbom.cdx.json')
    writeFileSync(path, sbom(name))
    console.log(`sbom: ${path}`)
  }
} else if (argument !== undefined && workspaceNames(lock).includes(argument)) {
  process.stdout.write(sbom(argument))
} else {
  console.error(`sbom: expected --write or one of: ${workspaceNames(lock).join(', ')}`)
  process.exitCode = 2
}
