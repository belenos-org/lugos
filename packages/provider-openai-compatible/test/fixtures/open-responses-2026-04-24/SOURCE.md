# Open Responses 2026-04-24: pinned schema excerpt

A test fixture (ADR 0011, section 5), not shipped: the package's `files` leave `test/` out.

- **Source:** `public/openapi/2026-04-24/openapi.json` of <https://github.com/openresponses/openresponses> at commit `dce9ddb91921427c2ba06901c7dfaf0cc7056799` (`dce9ddb`), published as <https://www.openresponses.org/openapi/2026-04-24/openapi.json>. SHA-256 of the source file: `d598753c3a86fd8a2434828fe39dcc8786a7a694bbe46080a0d24c9fa40e72df`.
- **Licence:** Apache-2.0, the source repository's `LICENSE`, copied unchanged beside this file.
- **Excerpt rule:** `openapi-excerpt.json` keeps the source's `openapi` and `info`; under `paths./responses.post`, the request body's `application/json` media type (`CreateResponseBody`) and the `200` response's `text/event-stream` media type (the `oneOf` of the 24 streaming events); and under `components.schemas`, every schema reachable from those two through `$ref`, transitively (102 of the source's 108 schemas). Each kept value is unchanged; only the JSON layout differs. Nothing else is kept.
- **Use:** `test/acceptance/responses-schema.test.ts` (FR-OR2) checks every request body and every server-sent event of the Open Responses cassettes against it.
