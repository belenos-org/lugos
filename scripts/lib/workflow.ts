// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Static rules for the CI definition (ADR 0001, section 8). Line-based: no YAML parser needed.

const USES = /^\s*-?\s*uses:\s*([^\s#]+)/gm
const PINNED_ACTION = /@[0-9a-f]{40}$/
const PUBLISH = /\b(?:npm|bun|pnpm|yarn)\s+publish\b|\bchangeset\s+publish\b/
const PINNED_IMAGE = /@sha256:[0-9a-f]{64}$/
// Every way an image is referenced here: registry URLs, *_IMAGE variables,
// `container:` and `image:` keys, and docker:// actions.
const IMAGE_REFERENCES = [
  /(?<![\w/])(docker\.io\/[^\s'"]+)/g,
  /\b[A-Z_]*IMAGE=['"]?([^'"\s]+)/g,
  /^\s*(?:container|image):[^\S\n]*['"]?([^'"\s#]+)/gm,
  /docker:\/\/([^'"\s#]+)/g,
]

export function checkWorkflow(text: string): string[] {
  const problems: string[] = []
  for (const match of text.matchAll(USES)) {
    const action = match[1] ?? ''
    const isLocalOrImage = action.startsWith('./') || action.startsWith('docker://')
    if (!isLocalOrImage && !PINNED_ACTION.test(action)) {
      problems.push(`action "${action}" is not pinned by a 40-character commit SHA`)
    }
  }
  for (const line of text.split('\n')) {
    if (PUBLISH.test(line)) {
      const command = line.replace(/^\s*-?\s*(?:run:)?\s*/, '').trim()
      problems.push(`publish command found: "${command}"`)
    }
  }
  if (!/^\s+push:/m.test(text) || !/^\s+pull_request:/m.test(text)) {
    problems.push('workflow must run on push and pull_request')
  }
  if (!text.includes('scripts/ci-local.sh dco')) {
    problems.push('workflow must run "scripts/ci-local.sh dco"')
  }
  return [...problems, ...checkImagePins(text)]
}

export const checkImagePins = (text: string): string[] => {
  const images = new Set(
    IMAGE_REFERENCES.flatMap((pattern) =>
      [...text.matchAll(pattern)].map((match) => match[1] ?? ''),
    ),
  )
  return [...images]
    .filter((image) => image !== '' && !PINNED_IMAGE.test(image))
    .map((image) => `image "${image}" is not pinned by digest`)
}
