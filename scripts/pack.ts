// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/pack.ts — in the pinned Bun image, after the install stage (ADR 0013, section 5).
// Builds, writes each package's sbom.cdx.json, packs every package with `bun pm pack` into the
// git-ignored .pack/, checks each archive (FR-PK1, FR-PK2) and writes .pack/SHA256SUMS. It fails
// naming the package and the fault. It never publishes: it prints the publish commands, in
// dependency order, for the maintainer to run by hand from his machine. It then installs the
// archives in the scratch install, node_modules/.cache/lugos-pack/, for the smoke program.
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { referenceLayout } from './lib/layout.ts'
import { installScratch, packAll, publishOrder, sha256Sums } from './lib/pack.ts'
import { writeSboms } from './lib/sbom.ts'

const root = process.cwd()
const out = join(root, '.pack')
/** The scratch install (ADR 0013, section 5). */
const SCRATCH = 'node_modules/.cache/lugos-pack'

const build = spawnSync(process.execPath, ['scripts/build.ts'], { cwd: root, stdio: 'inherit' })
if (build.status !== 0) {
  console.error('pack: the build failed')
  process.exit(1)
}
console.log(`pack: wrote ${writeSboms(root).length} SBOM(s)`)

const layout = referenceLayout(root)
const { archives, faults } = packAll({ root: layout, out })
for (const { package: name, fault } of faults) console.error(`pack: ${name}: ${fault}`)
if (faults.length > 0) {
  console.error(`pack: ${faults.length} fault(s); nothing to publish`)
  process.exit(1)
}
writeFileSync(join(out, 'SHA256SUMS'), sha256Sums(archives))
console.log(`pack: ${archives.length} archive(s) checked, .pack/SHA256SUMS written`)
installScratch({ root: layout, out, archives, target: join(root, SCRATCH) })
console.log(`pack: archives installed in ${SCRATCH}/ (run scripts/test/pack/smoke.ts on it)`)

// Printed, never run (ADR 0013, section 7): the maintainer checks each shasum against
// .pack/SHA256SUMS, then runs these lines in this order.
console.log('\npack: to publish, after the runbook checks (docs/releasing.md), in this order:')
for (const archive of publishOrder(archives, layout)) {
  console.log(`  npm publish .pack/${archive.file} --access public   # sha256 ${archive.sha256}`)
}
