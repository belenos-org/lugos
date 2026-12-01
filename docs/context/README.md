# Session context — start here

This folder gives a new working session (human or AI agent) everything it needs to build lugos without access to the conversations that produced it. Read it in this order:

1. [../../AGENTS.md](../../AGENTS.md) — the engineering contract (non-negotiable rules), with an `AGENTS.md` in each folder for the rules that concern it.
2. [decisions.md](decisions.md) — what the maintainer has decided, with dates. These decisions are not to be reopened without asking.
3. [requirements.md](requirements.md) — what the first consumer needs, and what is out of scope.
4. [design.md](design.md) — the package design, the build-versus-reuse choices and the event model. The words used in code and docs are defined in [glossary.md](glossary.md).
5. [facts.md](facts.md) — external facts verified on 2026-11-29 (dependency versions and licences, provider API), plus what remains unverified.
6. [plan.md](plan.md) — milestones, exit criteria, effort, abandonment criteria and the detailed M0 task list.
7. [environment.md](environment.md) — machine, toolchain, identities, and what needs explicit approval.
8. `local.md`, if present. It is git-ignored and holds private research notes and local paths. It is never committed.

## Current state (2026-11-30, 13:00 CET)

- **M0 to M3 are done and accepted.** The public repository is `github.com/bioinfornatics/lugos`; CI is green on every push. The maintainer accepted M2 on 2026-11-30 at 01:53 and M3 at 08:01. The npm scope is `@lugos`; the MVP is M0 to M3 ([decisions.md](decisions.md), 01:53).
- **M4 (trusted conversation) is accepted** (2026-11-30, 16:31). Its specification is in [plan.md](plan.md) and its design in [ADR 0007](../decisions/0007-trusted-conversation.md). Tasks T1 to T10 are committed: tool choice and the end tool (tool-only answer mode, `tool_call_missing`), held text, conversations with a store port and a commit point (`conversation_failed`), elicitation types in the core, `isToolError`, `memoryConversationStore` and `conversationStoreContract`, the `ask` tool, `checkElicitation`, the desk's asker binding and `release`, conversations, release and elicitation interrupts in `@lugos/ag-ui` and `@lugos/elysia`, `readCases`, `formatReport` and `checkThresholds` in `@lugos/evals`, the provider's `maxTokensField`, and the `reader-conversation` example in tool-only mode with a conversation and `ask`. T11 synced the READMEs and the glossary and set the M4 status to `in exit`, so `check-criteria` enforces its 33 criteria.
- **Next.** The live session of Q1 and the golden-set recording of Q2, both approved and run by the maintainer with his key; then M5 (durable runs): research, plan, implementation.
- **Open maintainer questions.**
  - **Q1, `lugos-1n9`:** approve one live session against the provider, with your key in your own terminal, to check whether `max_completion_tokens` is honoured and `tool_choice: "required"` enforced? Until then `maxTokensField` defaults to `'max_tokens'`, and tool-only mode is enforced by the loop whatever the provider does.
  - **Q2, the golden-set recording:** T10 is done, so the approved live recording of the golden set can now be made with the tool-only requests. Record it now?
  - **`lugos-nod`:** creating the `@lugos` npm organisation is your action, needed before M8.
- **Follow-ups:** `lugos-nhn`'s leases, claim expiry and resume deadline move to an M5 task; the default of `maxTokensField` gets a follow-up after Q1. Until then, a run claimed by a process that dies mid-run stays claimed, and resuming it by other means risks running its tools twice.
- **Tasks live in Beads**: run `bd ready`. Every gate runs with `scripts/ci-local.sh all`.
- **Tools.** Beads tracks tasks (prefix `lugos`). Entire records agent sessions as local checkpoints, never pushed.
- **Delegation.** The agent approves the specifications and ADRs of M2 to M8 and works autonomously under the rule in [decisions.md](decisions.md) (22:08). The maintainer keeps what `AGENTS.md` reserves to him.

## Who decides

The maintainer is Jonathan Mercier. Product, licence, naming and publication decisions are his. Anything that leaves this machine needs his explicit approval in the current conversation: creating a remote repository, pushing, reserving an npm name or scope, publishing, or spending money on an API. See [environment.md](environment.md#actions-that-need-explicit-approval).
