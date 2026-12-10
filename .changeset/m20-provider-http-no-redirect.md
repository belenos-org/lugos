---
"@lugos/provider-http": minor
---

The provider follows no HTTP redirect (M20 T11). Every request passes `redirect: 'error'` to the `fetch` it calls, as `@lugos/a2a` does, so a 3xx can no longer carry a model call's body and its `Authorization` header to another origin; the Python and Rust ports already followed none.

**Behaviour change.** An endpoint that answers with a redirect now fails as a network error does: a model call ends with a `ProviderError` `provider_error` of status 0, retried up to `maxRetries`, and `embed` and `transcribe` reject with it. Before, the platform's `fetch` followed the redirect. Give `baseURL` the endpoint's final URL.
