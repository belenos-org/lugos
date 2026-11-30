// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Developer Certificate of Origin: every commit carries a Signed-off-by trailer.

export type Commit = { hash: string; message: string }
export type DcoViolation = { hash: string; reason: string }

const SIGN_OFF = /^Signed-off-by: \S.* <[^<>\s]+@[^<>\s]+>\s*$/m

export const checkSignOff = (commits: readonly Commit[]): DcoViolation[] =>
  commits
    .filter(({ message }) => !SIGN_OFF.test(message))
    .map(({ hash }) => ({ hash, reason: 'missing "Signed-off-by: Name <email>"' }))

/** Parses `git log --format=%H%x00%B%x1e`: records end with RS, hash and body split by NUL. */
export const parseGitLog = (output: string): Commit[] =>
  output.split('\u001e').flatMap((record) => {
    const trimmed = record.replace(/^\n+/, '')
    const separator = trimmed.indexOf('\u0000')
    if (separator < 0) return []
    return [{ hash: trimmed.slice(0, separator), message: trimmed.slice(separator + 1) }]
  })
