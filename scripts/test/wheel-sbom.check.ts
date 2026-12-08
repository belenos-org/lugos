// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The SBOM py-pack writes into a wheel (ADR 0018, amendment of 2026-12-08; PEP 770). It needs a
// Python interpreter to build and read the planted wheels, so its name does not end in `.test.ts`:
// `scripts/ci-local.sh py-pack` runs it in the uv image, where the Bun image's `bun test` cannot.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { addSbomToWheel } from '../lib/py-pack.ts'
import { wheelSbomProblems } from '../lib/sbom-ports.ts'

let root = ''
afterEach(() => rmSync(root, { recursive: true, force: true }))

const python = (script: string, ...args: string[]) => {
  const result = spawnSync('python3', ['-c', script, ...args], { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(result.stderr)
  return result.stdout
}

/** A wheel as uv_build writes one: fixed dates, deflated entries, RECORD last and listing itself. */
const plantWheel = (path: string) =>
  python(
    `
import base64, hashlib, sys, zipfile
files = {
    "lugos/x/__init__.py": b"X = 1\\n",
    "lugos_x-0.1.0.dist-info/METADATA": b"Metadata-Version: 2.4\\nName: lugos-x\\nVersion: 0.1.0\\n",
    "lugos_x-0.1.0.dist-info/WHEEL": b"Wheel-Version: 1.0\\n",
}
def line(name, data):
    digest = base64.urlsafe_b64encode(hashlib.sha256(data).digest()).rstrip(b"=").decode()
    return f"{name},sha256={digest},{len(data)}\\n"
record = "".join(line(n, d) for n, d in files.items()) + "lugos_x-0.1.0.dist-info/RECORD,,\\n"
files["lugos_x-0.1.0.dist-info/RECORD"] = record.encode()
with zipfile.ZipFile(sys.argv[1], "w") as z:
    for name, data in files.items():
        info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
        info.compress_type = zipfile.ZIP_DEFLATED
        info.external_attr = 0o644 << 16
        z.writestr(info, data)
`,
    path,
  )

/** The entries of a wheel, its RECORD, and whether each RECORD digest matches its entry. */
const readBack = (path: string): { names: string[]; record: string; verified: boolean } =>
  JSON.parse(
    python(
      `
import base64, csv, hashlib, io, json, sys, zipfile
z = zipfile.ZipFile(sys.argv[1])
names = [i.filename for i in z.infolist()]
record_name = next(n for n in names if n.endswith(".dist-info/RECORD"))
record = z.read(record_name).decode()
verified = True
for row in csv.reader(io.StringIO(record)):
    if not row or row[0] == record_name:
        continue
    data = z.read(row[0])
    digest = "sha256=" + base64.urlsafe_b64encode(hashlib.sha256(data).digest()).rstrip(b"=").decode()
    verified = verified and row[1] == digest and row[2] == str(len(data))
listed = {row[0] for row in csv.reader(io.StringIO(record)) if row}
verified = verified and listed == set(names)
print(json.dumps({"names": names, "record": record, "verified": verified}))
`,
      path,
    ),
  )

describe('addSbomToWheel', () => {
  it('given a wheel, when the SBOM is added twice from the same input, then both archives are identical, the SBOM sits in dist-info/sboms before RECORD, and every RECORD digest matches', () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-wheel-sbom-'))
    const sbom = join(root, 'sbom.cdx.json')
    writeFileSync(sbom, '{"bomFormat": "CycloneDX"}\n')
    const [first, second] = [join(root, 'a.whl'), join(root, 'b.whl')]
    for (const wheel of [first, second]) {
      plantWheel(wheel)
      addSbomToWheel('python3', wheel, sbom)
    }
    expect(readFileSync(first).equals(readFileSync(second))).toBe(true)

    const { names, record, verified } = readBack(first)
    expect(names).toEqual([
      'lugos/x/__init__.py',
      'lugos_x-0.1.0.dist-info/METADATA',
      'lugos_x-0.1.0.dist-info/WHEEL',
      'lugos_x-0.1.0.dist-info/sboms/sbom.cdx.json',
      'lugos_x-0.1.0.dist-info/RECORD',
    ])
    expect(verified).toBe(true)
    expect(record.trimEnd().split('\n').at(-1)).toBe('lugos_x-0.1.0.dist-info/RECORD,,')
    expect(wheelSbomProblems('a.whl', names, record)).toEqual([])
  })

  it('refuses a wheel that already holds an SBOM, and leaves it as it was', () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-wheel-sbom-'))
    const sbom = join(root, 'sbom.cdx.json')
    writeFileSync(sbom, '{}\n')
    const wheel = join(root, 'a.whl')
    plantWheel(wheel)
    addSbomToWheel('python3', wheel, sbom)
    const before = readFileSync(wheel)
    expect(() => addSbomToWheel('python3', wheel, sbom)).toThrow(/already in the wheel/)
    expect(readFileSync(wheel).equals(before)).toBe(true)
  })
})
