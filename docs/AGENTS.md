# AGENTS.md — docs

Rules for `docs/`, on top of the [root contract](../AGENTS.md). Everything here is in English.

- **`context/README.md`** is the current state of the work: what is accepted, what is in progress, what comes next, the open questions. Update it when a milestone or a task changes state.
- **`context/decisions.md`** logs every decision as a row, with its time and its reason; rows taken by the agent start with "(agent)". Maintainer answers are quoted. Never rewrite an old row: add a new one that corrects it.
- **`context/local.md`** is private and git-ignored: private notes and raw research live there.
- **ADRs (`decisions/`).** Number them in order. An accepted ADR is not rewritten: amend it with a dated note or section, and strike through what no longer holds. An ADR approved under the delegation records its independent review in its status line.
- **Specifications (`context/plan.md`).** Each milestone section has a status (`proposed`, `approved`, `in progress`, `in exit`, `done`) and a criteria table read by `check-criteria`. A criterion row changes only as a recorded design decision ("amended during T…, decisions hh:mm"), never to fit a test.
- **Glossary (`context/glossary.md`).** One row per term, with what it is not; a new concept gets its row in the change that introduces it.
- **Public documents** (`decisions/`, `context/` except `local.md`) may name other agent frameworks and vendors under the root rule: factual, fair, sourced and dated. Code never names another agent framework.
