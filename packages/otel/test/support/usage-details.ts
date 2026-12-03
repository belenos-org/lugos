// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The vendored fixture of FR-RES28 (ADR 0015, otel): the recommended usage-detail attributes of
// the inference span, copied from `open-telemetry/semantic-conventions-genai` at the tag `v0.1.0`
// (2026-11-21), with the file and line of each row. Each is recommended "when available and
// non-zero" and has the Development status.

export const USAGE_DETAILS = {
  file: 'docs/gen-ai/client-inference.md',
  attributes: {
    cacheRead: { name: 'gen_ai.usage.cache_read.input_tokens', line: 106 },
    cacheWrite: { name: 'gen_ai.usage.cache_write.input_tokens', line: 107 },
    reasoning: { name: 'gen_ai.usage.reasoning.output_tokens', line: 113 },
  },
  requirement: 'Recommended',
} as const
