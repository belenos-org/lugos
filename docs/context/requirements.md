# Requirements

## First consumer

The first consumer is an online cultural magazine, a personal blog run by a single editor-in-chief. Its stack:

- Nuxt front ends: a public site and an editing studio;
- Elysia/Bun back-end services: an API, plus an agent service;
- PostgreSQL with pgvector;
- object storage for media;
- Scaleway Generative APIs (Paris) for inference;
- A2UI 1.0 for generated interfaces;
- AG-UI for streaming to the front end.

lugos must serve this consumer first **without containing any of its business rules**.

## Use cases (by priority)

| # | Use case | What lugos must provide | Business rules kept in the application |
|---|---|---|---|
| U1 | **Reader conversation.** Questions answered only from published articles. Answers are composed of blocks from a closed UI catalogue. The agent abstains when the corpus has nothing relevant. Usage is quota-limited and cost-capped. | Agent loop, provider (chat and embeddings), retriever with a **mandatory filter** the model cannot override, citations, abstention signal, budgets, AG-UI stream, A2UI bridge, Elysia plugin | What "published" means, quotas per visitor, the catalogue content, rate limiting |
| U2 | **Summaries and suggested questions generated at publication**, then validated by the editor | Structured output, persisted approvals (review queue), resumable runs | Who validates; what happens on rejection |
| U3 | **Writing assistance in the studio**: rewrite suggestions shown as diffs, tone, SEO/GEO analysis | Structured output, streaming, budgets | The diff itself, which is computed by the editor library outside lugos; deterministic SEO rules |
| U4 | **Dictation**: speech to text into the editor | Transcription adapter (`/v1/audio/transcriptions`, multipart) | Audio capture; retention (the audio is not stored) |
| U5 | **Topic scout**: a scheduled agent reads RSS feeds and cultural agendas, then proposes topics for review | Workflow with suspend/resume and crash recovery, tools with declared effects | The schedule (cron in the application), the sources |
| U6 | **Quality**: a weekly evaluation on golden datasets (30 questions, of which 10 are out of corpus) | Scorers (`abstainedCorrectly`, `noForbiddenSource`, `citationsInContext`, `schemaValid`; ~~`costUnder`~~ removed on 2026-11-30, G4), reproducible reports | Thresholds, the dataset content |
| U7 | **Later**: offline prompt and harness optimisation; memory; multi-agent teams; MCP and A2A interoperability; OpenTelemetry | The corresponding packages | — |

## Hard constraints

- **Runtimes.** Bun 1.4.x is the primary runtime (the consumer pins `oven/bun:1.4.5-slim`). Node 22+ is supported. ESM only. TypeScript in strict mode.
- **Server framework.** Elysia 1.4.x (the consumer uses 1.4.32).
- **No outbound request except through adapters supplied by the caller.** A network capture during tests must show only the configured provider and, optionally, the application's own OTel collector.
- **No draft ever reaches a reader.** The mandatory filter must be impossible to bypass. Property tests are required.
- **Budget.** The consumer's monthly AI budget target is about 80 € including VAT, with an expected spend of about 13 €. Every run has hard limits (steps, tokens), and per-call usage is exposed, in events and in the hook context, so that the application can keep a ledger and apply its own money cap in a `beforeModel` hook (amended 2026-11-30, G4: lugos computes no money).
- **Privacy.** No message content in logs or traces by default. API keys are supplied through a callback, never stored by lugos.
- **Accessibility of the streaming UI** is the application's job. lugos emits clean, ordered events so that the UI can announce progress politely.

## Out of scope

- Hosting, dashboards, consoles, managed storage, managed vector stores.
- Default providers or models.
- UI components. The application renders A2UI and AG-UI; lugos only emits protocol-conformant messages.
- The article editor. It is a separate library of the consumer.
