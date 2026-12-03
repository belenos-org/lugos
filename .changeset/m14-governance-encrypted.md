---
"@lugos/governance": minor
---

Add encrypting stores (M14, ADR 0017, section 7). `encrypted(store, { keys })` wraps a managed run, approval or conversation store whose state and ask slots are `JsonValue`, and seals run states, journal outcomes, run ends, request inputs, answers, reasons and elicitations, and exchanges with AES-256-GCM from the caller's key ring, read at every operation. Each ciphertext is bound to its key id, store kind, tenant, record and field; a value that does not open rejects with `store_decrypt_failed`, an unknown key id with `store_key_unavailable`, and a wrong key with `LugosConfigError`. Ids, statuses, times, leases and labels stay clear.
