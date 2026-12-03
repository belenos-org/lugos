---
"@lugos/testing": minor
---

Add `promptSourceContract` and `memoryPromptSource` (M12, ADR 0015, section 8).

- `promptSourceContract(make)` (`@lugos/testing/contracts`) returns the prompt source contract as runner-agnostic cases: version, label, bare name, `prompt_not_found` for an unknown name, version or label (never another version), `config_invalid` for a reference with both, deep-equal JSON-safe repeats, and `signal.reason` on an aborted fetch.
- `memoryPromptSource(prompts)` (`@lugos/testing`) is an in-memory prompt source over `{ name, version, text, labels? }` entries; a bare name resolves to the last entry listed for it.
- `PromptEntry` and `PromptSourceShape` type them. The package still depends on the core only: `PromptSourceShape` is structurally the same as `@lugos/models`'s `PromptSource`, and a type test keeps the two mutually assignable.
