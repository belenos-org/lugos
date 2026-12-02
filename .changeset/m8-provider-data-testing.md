---
'@lugos/testing': minor
---

Provider data (ADR 0012): the `tool-call reply` scenario of `modelPortScenarios` now starts with a `provider-data` part, so every contract case is shown to accept one, and the abort case lets a `provider-data` part come before the rejection. `fakeModel` turns may hold `provider-data` parts, and its recorded requests show them in the history.
