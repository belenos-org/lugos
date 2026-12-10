---
"@lugos/provider-http": minor
---

The provider follows no HTTP redirect (M20 T11, M21 T12). Every request passes `redirect: 'manual'` to the `fetch` it calls, so a 3xx can no longer carry a model call's body and its `Authorization` header to another origin; the Python and Rust ports already followed none. `manual` rather than `error`, because Cloudflare Workers refuse `redirect: 'error'` before the 2026-12-22 compatibility date unless the `fetch_redirect_error` flag is set.

**Behaviour change.** An endpoint that answers with a redirect now fails after one request, as in the Python and Rust ports, which now give the same outcome when the 3xx body carries a retryable error code or `x-should-retry: true` (FR-PMD20): a model call ends with a `ProviderError` `provider_error` carrying the 3xx status, with `retryable` false whatever the response's body or `x-should-retry` header say, and `embed` and `transcribe` reject with it. In a browser, whose `fetch` returns an opaque redirect, the status is 0, also not retried. Before, the platform's `fetch` followed the redirect. Give `baseURL` the endpoint's final URL.
