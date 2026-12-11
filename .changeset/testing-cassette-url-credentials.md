---
"@lugos/testing": minor
---

`recordReplay` removes credentials from the URLs it writes and matches: userinfo, and the values of the `key`, `api_key`, `api-key`, `access_token` and `token` query parameters, whatever their length. A cassette recorded before this change still replays when its URLs held no such credential.
