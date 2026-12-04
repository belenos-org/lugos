// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The wheel inspection of `py-pack` (FR-LANG17): what each Python wheel must hold.
import { describe, expect, it } from 'vitest'
import { wheelProblems } from '../lib/py-pack.ts'

const WHEEL = 'lugos_tools-0.1.0-py3-none-any.whl'
const NAMES = [
  'lugos/tools/__init__.py',
  'lugos/tools/py.typed',
  'lugos_tools-0.1.0.dist-info/licenses/LICENSE',
  'lugos_tools-0.1.0.dist-info/licenses/LICENSE.fr',
  'lugos_tools-0.1.0.dist-info/METADATA',
]
const METADATA = [
  'Metadata-Version: 2.4',
  'Name: lugos-tools',
  'Version: 0.1.0',
  'License-Expression: CECILL-C',
  'License-File: LICENSE',
  'License-File: LICENSE.fr',
  'Requires-Dist: lugos-core',
  'Requires-Python: >=3.11',
  '',
].join('\n')

describe('py-pack wheel inspection', () => {
  it('FR-LANG17: given a wheel that holds LICENSE and LICENSE.fr, License-Expression: CECILL-C, Requires-Python: >=3.11, py.typed, and no Requires-Dist outside lugos, when py-pack inspects it, then it passes', () => {
    expect(wheelProblems(WHEEL, 'lugos.tools', NAMES, METADATA)).toEqual([])
  })

  it('FR-LANG17: given wheels each missing one of those, or requiring a third-party distribution, when py-pack inspects them, then each fails naming the wheel and the rule', () => {
    const without = (name: string) => NAMES.filter((each) => !each.endsWith(name))
    expect(wheelProblems(WHEEL, 'lugos.tools', without('LICENSE.fr'), METADATA)).toEqual([
      `${WHEEL}: no LICENSE.fr in the wheel's licenses`,
    ])
    expect(wheelProblems(WHEEL, 'lugos.tools', without('/LICENSE'), METADATA)).toEqual([
      `${WHEEL}: no LICENSE in the wheel's licenses`,
    ])
    expect(wheelProblems(WHEEL, 'lugos.tools', without('py.typed'), METADATA)).toEqual([
      `${WHEEL}: no lugos/tools/py.typed`,
    ])
    expect(wheelProblems(WHEEL, 'lugos.tools', NAMES, METADATA.replace('CECILL-C', 'MIT'))).toEqual(
      [`${WHEEL}: METADATA lacks License-Expression: CECILL-C`],
    )
    expect(
      wheelProblems(WHEEL, 'lugos.tools', NAMES, METADATA.replace('>=3.11', '>=3.10')),
    ).toEqual([`${WHEEL}: METADATA lacks Requires-Python: >=3.11`])
    expect(
      wheelProblems(
        WHEEL,
        'lugos.tools',
        NAMES,
        `${METADATA}Requires-Dist: httpx>=0.27\nRequires-Dist: lugos-testing ; extra == "dev"\n`,
      ),
    ).toEqual([`${WHEEL}: Requires-Dist httpx>=0.27 is outside lugos`])
  })
})
