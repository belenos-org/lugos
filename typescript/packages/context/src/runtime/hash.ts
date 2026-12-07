// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The only file of the package that reaches the platform's crypto: SHA-256 through crypto.subtle,
// which every Web-standard runtime provides (ADR 0016, section 1).

/** The SHA-256 of the UTF-8 encoding of `text`, in lower-case hexadecimal. */
export async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}
