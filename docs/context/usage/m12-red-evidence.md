# M12 — first tests observed red at 5769429 (FR-RES31)

Each capability's first acceptance test was written before its code and run while the source of
its package was still the source at `5769429` (the M12 specification's baseline), or against stubs
with the final signatures where the exports did not exist yet, so that it failed on its own
assertion before any behaviour was written. The same record is in the notes of Beads tasks
`lugos-t2u.2` to `lugos-t2u.9`, written before the code. The column "Missing at 5769429" names an
element of the API snapshot that `5769429` lacked and that the snapshot now has.

| Capability | Criterion | First test | Snapshot | Missing at 5769429 | First failing assertion |
|---|---|---|---|---|---|
| Usage details | FR-RES1 | `packages/core/test/acceptance/usage-details.test.ts` | `api/core.d.ts` | `readonly cachedInputTokens?: number` | `toEqual` on the `addUsage` sum: no `cachedInputTokens` or `reasoningTokens` |
| Wire usage | FR-RES3 | `packages/provider-http/test/acceptance/chat.test.ts` | `api/provider-http.d.ts` | `reportedUsage` | `toEqual` on the `finish` usage: the three detail counts absent |
| Wire usage | FR-RES4 | `packages/provider-http/test/acceptance/responses.test.ts` | `api/provider-http.d.ts` | `reportedUsage` | `toEqual` on the `finish` usage: cached 3 and reasoning 2 absent |
| Wire usage | FR-RES5 | `packages/provider-http/test/acceptance/messages.test.ts` | `api/provider-http.d.ts` | `reportedUsage` | `toEqual` on the `finish` usage: cached 30 and cache-write 20 absent |
| Error codes | FR-RES6 | `packages/provider-http/test/acceptance/error-codes.test.ts` | `api/provider-http.d.ts` | `'context_overflow'` | `toMatchObject` on the error: code `provider_error` |
| Error codes | FR-RES7 | `packages/provider-http/test/acceptance/error-codes.test.ts` | `api/provider-http.d.ts` | `'rate_limited'` | `toMatchObject` on the error: code `provider_error` |
| Error codes | FR-RES8 | `packages/provider-http/test/acceptance/error-codes.test.ts` | `api/provider-http.d.ts` | `'quota_exceeded'` | `toMatchObject` on the error: code `provider_error` |
| Error codes | FR-RES9 | `packages/provider-http/test/acceptance/error-codes.test.ts` | `api/provider-http.d.ts` | `'overloaded'` | `toMatchObject` on the error: code `provider_error` |
| Error codes | FR-RES10 | `packages/provider-http/test/acceptance/error-codes.test.ts` | `api/provider-http.d.ts` | `readonly retryable?: boolean` | `toMatchObject` on the error: `retryable` true, and retried |
| Fallback | FR-RES13 | `packages/models/test/acceptance/fallback-model.test.ts` | `api/models.d.ts` | `fallbackModel` | `toEqual` on row 1's parts: `[]` instead of `b`'s |
| Routing | FR-RES15 | `packages/models/test/acceptance/routed-model.test.ts` | `api/models.d.ts` | `routedModel` | `toBe` on `id`: `''` instead of `router:default` |
| Response cache | FR-RES16 | `packages/models/test/acceptance/cached-model.test.ts` | `api/models.d.ts` | `cachedModel` | `toBe` on the port's calls: 2 instead of 1 |
| Response cache | FR-RES32 | `packages/models/test/acceptance/cached-model.test.ts` | `api/models.d.ts` | `cachedModel` | `toBe` on the port's calls with the default key: 4 instead of 3 |
| Rate limiting | FR-RES19 | `packages/models/test/acceptance/rate-limited.test.ts` | `api/models.d.ts` | `rateLimited` | `toEqual` on the call order: no `acquire`, `record` or `release` |
| Tool retries | FR-RES21 | `packages/tools/test/acceptance/retrying.test.ts` | `api/tools.d.ts` | `retrying` | `toEqual` on the results: a `tool_failed` result instead of the value |
| Prompt contract | FR-RES23 | `packages/testing/test/contracts/prompt-source-cases.test.ts` | `api/testing.d.ts` | `promptSourceContract` | `toEqual` on the case names: `[]` instead of seven |
| Prompt cache | FR-RES25 | `packages/models/test/acceptance/cached-prompt-source.test.ts` | `api/models.d.ts` | `cachedPromptSource` | `toBe` on the version at t = 59,999: `'2'` instead of `'1'` |
| Trace attributes | FR-RES27 | `packages/otel/test/acceptance/prompt-and-usage.test.ts` | `api/otel.d.ts` | `readonly prompt?:` | the fixture's rows 82 and 83 `omitted`, then `gen_ai.prompt.name` undefined |
| Trace attributes | FR-RES28 | `packages/otel/test/acceptance/prompt-and-usage.test.ts` | `api/core.d.ts` | `readonly reasoningTokens?: number` | `toBe` on the `chat` span's cache-read count: undefined instead of 30 |

Notes:

- The provider-http, tools and otel sources were unchanged since `5769429` when their first tests
  ran red (at `4973dbb`, `8c94e83` and `57348f2`); the core's source was unchanged except a stub
  re-export of `addUsage`. The models package and the testing prompt helpers did not exist at
  `5769429`: their first tests failed at import there, then against stubs with the final
  signatures, as recorded above.
- FR-RES28 adds no API element to otel: the span attributes are set at run time from the core's
  detail counts, so its row names the core field it reads.
- Non-regression criteria pass by construction on the stubs, as recorded in the task notes:
  FR-RES2 (red only at type level), FR-RES20 and the never-retried half of FR-RES22, FR-RES17's
  "never stored" cases, and FR-RES23's type test. FR-RES0 and FR-RES30 guard what the other tasks
  built: `scripts/test/m12-evidence.test.ts` checks them with this record.
