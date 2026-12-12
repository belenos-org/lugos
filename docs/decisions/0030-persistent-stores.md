# ADR 0030 — Persistent stores for runs and approvals, and the identities they record

- **Status:** accepted (2026-12-12, by the maintainer: "Oui pour q1 a q7", the recommended answers of section 11), then **amended the same day** on his proposal: JSON files become a product store, and one set of rules serves every storage (section 12, which prevails over sections 4, 8 and 10 where they differ; he answered its questions Q8 and Q9 the same day; the package is `@lugos/stores`, so read that name wherever sections 4, 10 and 11 say `@lugos/sql`). Before that: proposed the same day, by the agent, at his request; `lugos-dfo.10`. Nothing here is built. Revised the same day after an independent review (verdict *revise*, then *accept with changes* on the corrected text; last section). Section 11 holds the questions only the maintainer can answer. Code starts after he approves this ADR and a specification drawn from section 10.
- **Amends, once accepted:** the rows of [ADR 0008](0008-durable-runs.md) §1 ("A durable store (a database adapter) is the application's") and the `@lugos/hitl` README sentence "No storage engine". They keep their text and gain a dated note.

## Context

A run that waits for a human can wait for days, and a process can die at any moment. lugos already has what is needed to survive both: save points, a lease with a fencing token, a journal of tool calls, an idempotency key per call and a human question for an unknown outcome ([ADR 0008](0008-durable-runs.md)); tenants, labels, encryption, audit and erasure ([ADR 0017](0017-governance-mechanisms.md)). But the only stores it ships keep everything in memory. Each application must write the adapter that decides whether all of this works.

That adapter is easy to get wrong. This study wrote a wrong one without meaning to: a PostgreSQL store of about 100 lines, which passed the 20 shipped contract cases and every crash and race it was given (60 and 20). It still returned a journal without acknowledged entries to a process taking over a run, in 94 of 120 concurrent histories. A resumed run could then ignore that a tool had started. Only a check of full histories found it (section 3).

**The user's problem in one sentence:** today, "the run resumes safely after a restart" is true for lugos users only if they write a correct concurrent database adapter.

## 1. Terms

Dates of reading: 2026-12-12. *Standard* means a published standard; *draft* can change or disappear; *usage* means vendors use the word without a common definition.

| Term | Meaning here | Not to be confused with | Source and status |
|---|---|---|---|
| Durable state | Saved progress from which another process can continue | Proof that an external effect happened; an audit log | Usage ([LangGraph checkpointers](https://docs.langchain.com/oss/python/langgraph/checkpointers)) |
| Execution semantics | At most once: an effect can be lost. At least once: it can repeat. Effectively once: attempts repeat, the effect counts once, because the receiver recognises a key | A single execution, which no library can promise for an outside system | Usage ([Kafka design](https://kafka.apache.org/42/design/design/), [Flink](https://nightlies.apache.org/flink/flink-docs-stable/docs/learn-flink/fault_tolerance/)); idempotency key: [IETF draft -09](https://www.ietf.org/archive/id/draft-ietf-httpapi-idempotency-key-header-09.txt) |
| Lease, fencing token | A right that ends by itself if not renewed; a number that grows at each acquisition, so that the store refuses the former holder | A proof that the former holder has stopped | Research term ([Kleppmann, 2016](https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html)) |
| Linearizable | Every operation seems to take effect at one instant between its call and its answer | Transaction isolation across several records | Research definition (Herlihy and Wing, 1990) |
| Control plane | The part that decides and distributes configuration: deployments, policies, inventory | The place where runs live: in LangSmith, listing and cancelling runs is *data plane* | [RFC 7426](https://www.rfc-editor.org/rfc/rfc7426.txt) (informational, networks); usage for agents ([LangSmith](https://docs.langchain.com/langsmith/control-plane)) |
| Data plane | The part on the path of requests and runs, which applies that configuration | "The database", even when it contains one | Same |
| AI gateway | A network proxy with functions for model and tool traffic | An agent runtime: it does not know the run or its approvals | Usage ([Kubernetes working group, March 2026](https://kubernetes.io/blog/2026/03/09/announcing-ai-gateway-wg/)) |
| Agent identity | A unique, stable, verifiable identifier of the agent as a workload | Its display name, its model, its process, its user | [draft-ietf-wimse-aims-01](https://www.ietf.org/archive/id/draft-ietf-wimse-aims-01.txt) §6 (working-group draft, informational) |
| User identity | The party on whose behalf the agent acts: `sub`, unique only with its issuer | The approver, who can be someone else. Not always a human | [RFC 7519](https://www.rfc-editor.org/rfc/rfc7519.txt) §4.1.2 and [RFC 9068](https://www.rfc-editor.org/rfc/rfc9068.txt) (standards) |
| Delegation | A acts for B and keeps its own visible identity | Impersonation, where A cannot be told from B | [RFC 8693](https://www.rfc-editor.org/rfc/rfc8693.txt) §1.1 (standard) |
| SPIFFE ID | A URI that names a workload, proved by a signed document (SVID) | A credential by itself, or a user identity. There is no "SPIFFE 2" | [SPIFFE](https://github.com/spiffe/spiffe/blob/main/standards/SPIFFE-ID.md) (CNCF specification, stable) |

Proposed glossary rows are in section 9.

## 2. What other projects do

Read in the code at a fixed commit, then measured on the released package where possible, on 2026-12-12. **The test:** a scripted model asks for one tool, `create_ticket`, a human approves it, and the tool writes one line in an outside log. *Crash*: the process is killed just after that line, and the documented recovery runs. *Race*: two processes resume the same approved run together. Each case ran 20 times. "Two tickets" means that the user's action happened twice. Harness² is an offline research tool, without approval or interactive run: the test does not apply.

| | LangGraph 1.3.3 (Python) | LangSmith Agent Server | Mastra 1.89.0 | CrewAI 1.15.52 | Strands 1.69.0 (Python) | Harness² 0.1.0 |
|---|---|---|---|---|---|---|
| Written when | Each super-step, and each task's result ([loop][lg-loop]) | Same, in its PostgreSQL | Agent: at suspension. Workflow: each step. Durable agent: each step, opt-in ([docs][ma-dur]) | Flow: each persisted method and each pause ([runtime][cr-persist]). Checkpoints: opt-in | Agent: end of each invocation, or each message ([manager][st-snap]). Graph or swarm: each node ([manager][st-node]) | Each finished rollout ([marker][h2-mark]) |
| What decides the resume | Versions of the state each node has seen ([code][lg-seen]), and task results already saved | Same engine | Saved path, run status and step results; an answer saved with the claim | Crew: first task without output ([code][cr-index]). Flow: finished methods | Graph: saved next or interrupted nodes; without any, it starts again from the beginning ([code][st-graph]). Agent: the pending tool message | Requested modes, artefacts and fingerprints all valid ([code][h2-resume]) |
| Stores shipped | Memory, SQLite, PostgreSQL | PostgreSQL, Redis | LibSQL, PostgreSQL and 17 others | SQLite, JSON files | Files, S3, memory | Files |
| After a crash | The unfinished node runs again ([docs][lg-fault]) | Not established | The unfinished tool runs again; "Recovery does not guarantee exactly-once execution" ([docs][ma-rec]) | `resume` deletes the pending question before the step runs ([code][cr-clear]) | The state predates the answer: the human is asked again | The rollout restarts ([code][h2-roll]) |
| Two simultaneous resumes | No lock, lease or version check found | A lease, and one run per thread ([docs][ls-server]) | Compare-and-set claim, 60 s lease, fencing ([code][ma-claim]); a warning only on stores without compare-and-set | No lease or version check found | "take no distributed lock" ([docs][st-lock]) | Lock on the summary file only |
| **Crash, tickets** (service ignores keys) | **2** in 96 of 100 | Not run | **2** in 20 of 20 | **2** in 20 of 20 when the decision is kept in the flow state; otherwise 1 and the approval is lost | 1, then **2** in 60 of 60 once the human answers again | Not applicable |
| **Race, tickets** (service ignores keys) | **2** in 71 of 80 | Not run | 1 in 20 of 20 | **2** in 60 of 60 | **2** in 26 of 60 | Not applicable |
| Same, service honours the key | 1 always | Not run | 1 always | 1 always, with a key the application builds | 1 always | Not applicable |
| Approver recorded | Not found | Not established | Not found | Not found | Not found | No approval |
| User or agent recorded | No column; simple values of `configurable`, such as `user_id`, are copied to the metadata | Application metadata | `resourceId` | Agent fingerprint, no user | Session and agent ids | No |
| What is paid | Nothing | The server: Elastic-2.0, licence key in production ([CLI][lg-cli]) | Access control in `ee/` ([licence][ma-lic]); nothing found about run state | The hosted platform | Nothing found | Nothing |

Reading notes:

- **Where the state is kept and what decides the resume are two separate choices.** A good database does not repair a resume rule that forgets an approval, and the reverse holds too. In lugos the rule is already in the core: the saved state, the journal and the approvals decide. This ADR changes only where they are kept, and adds the check of rights. The measured case is a tool approval in an agent; graphs and crews of several tasks were read, not measured.
- Mastra also has an experimental second layout, present in the measured release but not measured: a run header, and separate rows for step results and state changes ([schema][ma-v2]). It answers the cost of rewriting the whole state, which T3 must measure for lugos.
- Race rates are lower bounds and do not rank the projects: the fake tools take milliseconds, so a late process can find the run finished. What counts is that two tickets can occur.
- **No project prevents the second effect after a crash, and lugos cannot either when the service ignores keys.** The difference is what the run knows. lugos writes "this call starts" before the tool runs; after a crash it stops and asks a human about an unknown outcome instead of running the tool again. In our 260 crashes per store, the simulated person looked at the ticket service before answering, and no ticket was written twice. A person who approves without looking would write the second one.
- **The person behaves differently in two cells.** For lugos, the simulated person looks first. For Strands, the test answers again without looking; a person who looked would have avoided the second ticket there too. What lugos adds is the warning that the call may have run, not the count.
- **Looking is not always enough.** The reviewer paused a lugos process inside the tool, past its lease. The person looked, saw no ticket, approved the retry; then the first process woke up and wrote its own: two tickets. Only a service that honours the key prevents this.
- **The claim, the lease and fencing are not unique to lugos.** Mastra has them in its free packages. [docs/comparison.md](../comparison.md) must not suggest otherwise.
- The code links of Mastra point to a commit newer than the measured release (the claim is in both); those of Strands, to a commit nine days newer.
- Not established: anything inside the closed servers (Agent Server, CrewAI and Mastra platforms); behaviour on a power cut; LangGraph.js, Strands on S3, and Mastra stores other than LibSQL, which were read but not run.

## 3. Candidates measured for lugos

Thresholds were fixed before the measurements: at least 200 real crashes per option with no second ticket without a new human answer, no acknowledged approval lost and no unreadable store; 100 races of eight processes with exactly one winner; every concurrent history linearizable according to [Porcupine](https://github.com/anishathalye/porcupine) (MIT), an independent checker; broken stores must fail.

| Throwaway store | Shipped contracts | Crashes: second ticket, lost approval, unreadable store (of 260) | Races with one winner (of 100) | Linearizable histories (of 120) | One save of 20 KB, p50 / p99 |
|---|---|---|---|---|---|
| SQLite, 123 lines, `node:sqlite` | 20/20 | 0, 0, 0 | 100 | 120 | 0.7 / 1.3 ms |
| PostgreSQL 17, 111 lines, one function `query(sql, params)` | 20/20 | 0, 0, 0 | 100 | 120 | 1.1 / 2.0 ms |
| Files, 79 lines, `link(2)` as compare-and-set | 20/20 | 0, 0, 0 | 100 | 120 | 1.2 / 1.9 ms |
| *Control:* file rewritten with no compare-and-set | **20/20** | 0, 0, 0 | 94 | **0** | |
| *Control:* same, written in place | **20/20** | 0, 0, **4** | 51 | **0** | |
| *Control:* PostgreSQL with the stale journal read | **20/20** | 0, 0, 0 (of 60) | 20 of 20 | **26** | |

What this teaches:

1. **The contracts lugos ships say nothing about several processes.** Both broken file stores pass them.
2. **Crash and race tests are not enough.** The stale read passes both. It was our own mistake, found only by the histories: in PostgreSQL's default isolation, an `UPDATE … RETURNING` that waited for a row lock reads *other* tables in the snapshot taken before the wait. The fix: each journal entry carries the version of its writer, and a second statement reads the entries below the new version, which no one can change any more.
3. **Simple rules can ship, but five are not enough.** Five rules over a merged history, with no dependency, agree with Porcupine on these six stores (checked history by history by the reviewer, 360 of 360). But the reviewer then broke twelve SQLite stores on purpose, and the rules missed several. The most dangerous one checks the lease and then updates in a second step: it passes the 20 contract cases and the rules, and Porcupine refuses 7 of its 60 histories. T1 starts from that list.
4. **Answers need the same test.** Our races resumed runs; none answered one request twice. The reviewer raced answers from six processes: the three candidates accepted exactly one for each of 40 requests, and a store that checks and then writes accepted several for all 40, after passing the 20 contract cases.
5. Two corrections were made after a first run, with unchanged thresholds, and everything was measured again: the stale read above, and a SQLite set-up that failed when several processes opened a new file together (4 of 600). Crashes that fell before the first write were no longer counted.

Limits: one machine, one file system, TypeScript only, no tenant or label in the prototypes. The histories cover create, load, acquire and write with a journal entry; not the release of a lease, the state, or the approval store. `SIGKILL` is not a power cut: the page cache survives. The scripts are kept outside the tree, because code here names no other framework.

## 4. Decision proposed

**A new package, `@lugos/sql`, with two managed stores and no dependency.** The application opens its database and passes it; lugos never opens a connection, resolves a name or reads a variable.

```ts
const stores = sqliteStores(database, { clock })   // the application's node:sqlite or bun:sqlite Database
const stores = postgresStores(query, { clock })    // (sql, params) => Promise<{ rows }>, from the application's pool
const desk = createApprovals({ store: stores.approvals, runs: { store: stores.runs, ids, leaseMs }, clock })
```

- **It stays an adapter.** It sits beside the core, implements existing ports, and an application that does not want it installs nothing. There is no default store: the promise "no implicit network call" is untouched.
- **SQLite for one machine, PostgreSQL for several.** SQLite decides each change in `BEGIN IMMEDIATE`. PostgreSQL decides each change in one statement, so it also works behind a pooler in transaction mode; `acquire` then reads the journal in a second statement.
- **SQLite needs its own connection.** A transaction opened by the application on the same connection would break `BEGIN IMMEDIATE`. The store sets `busy_timeout` (0 by default in Node and Bun) and `synchronous=FULL` on it, and documents that a wait blocks the event loop.
- **PostgreSQL needs three conditions,** which the guide states and T3 tests: isolation `read committed` (under stricter levels the reviewer got serialization errors in 60 of 60 histories), no surrounding transaction, and every statement, reads included, sent to the primary.
- **JSON is kept as text.** `jsonb` refuses `\u0000` and rewrites numbers and key order.
- **The stores are managed stores** ([ADR 0017](0017-governance-mechanisms.md) §2): tenant, labels, `delete`, `prune`, `list`. They compose with `scoped`, `encrypted` wrappers, audit and `forget` without new mechanisms.
- **A multi-process contract ships in `@lugos/testing`** for every adapter, ours and the caller's, beside the present contract and not in its place. Processes are the caller's: the contract gives the work each process does, and the check of their merged logs.

### Guarantees

| The store guarantees | As long as |
|---|---|
| An acknowledged write survives the death of any *application* process | Nothing else is needed |
| It survives the death of the PostgreSQL server | `synchronous_commit=on`. Tested by the reviewer: with `off`, 8 of 8 kills lost acknowledged writes; with `on`, none |
| It survives a power cut | The same, or SQLite with `synchronous=FULL`, and a disk that honours a flush. Not tested here |
| One holder at a time writes a run; a former holder is refused | All processes use the same primary database |
| The process that takes over sees every acknowledged write | Same |
| An approval has one final answer | Same |

| It does not guarantee | What happens instead |
|---|---|
| That an outside effect happens once | The tool gets a stable key. If the service ignores it, an unknown outcome goes to a human |
| Anything after restoring an old backup, or after a failover to an asynchronous replica | Acknowledged writes disappear and versions go back: a tool can run again. The guide must say so and recommend stopping workers and reviewing open runs |
| Correct clocks | A lease that ends early costs a question to a human, never a second execution without a decision or a stable key |
| Resistance to an administrator of the database | Encryption hides content; it does not stop the replay of an old row |

### Failure by failure

| Failure | One process | Several processes |
|---|---|---|
| Process dies between two writes | Recovery after the lease ends | Any process recovers after the lease ends |
| Process dies between "run interrupted" and "request recorded" | The desk answers `unrecorded` and records again (exists) | Same |
| Process dies inside a tool | `idempotent` tool: runs again with the same key. Otherwise: question to a human | Same |
| Two resumes together | Second gets `claimed` | Same, through the database |
| Process pauses past its lease, then wakes | Its next write answers `lost` and its run stops | Same. The tool it is running is not interrupted: its effect can come after that of an approved retry (section 2) |
| Connection lost during a commit | The result is unknown: the run stops with `run_store_failed` and is recovered as after a crash | Same |

### Schema, purge, encryption, tenants

- **Migration.** The package exports numbered SQL steps and `migrate(…)`. The application calls it once at deployment, never implicitly at start: that also removes the set-up race of section 3. A minor version only adds nullable columns, tables or indexes, so the former version of the code keeps working during a rolling deployment. The database keeps two numbers: its schema version and the oldest one still allowed to write. A store below the second, or newer than the database, refuses to work. It checks at its first operation, so raising the oldest version requires stopping the older processes first: the guide gives that order.
- **Purge.** `prune` and `forget` exist; the stores implement them. lugos chooses no retention period. Deleting SQLite rows does not shrink the file: the guide gives `VACUUM` and `secure_delete`.
- **Encryption.** The wrappers of `@lugos/governance` encrypt the state, journal outcomes and approval content before the store sees them. Ids, status, dates, assignees and labels stay readable, because the store searches them: no personal data belongs in a label, except an opaque subject reference when `forget` needs one to find the records. The parties, the approver and the authorization of section 5 are sealed by default, like the rest of the run state and approval content, while the existing `answeredBy` stays readable; an application that must search them copies an opaque reference to a label.
- **Tenants.** The tenant is part of every primary key and every statement; no tenant is stored as the empty string, which the API already refuses as a tenant. PostgreSQL row-level security can be added by the application on that column, as a second barrier.

### Three languages

| | SQLite | PostgreSQL | Known constraint |
|---|---|---|---|
| TypeScript | `node:sqlite` (Node 22.13 or later without a flag; release candidate since 25.7) or `bun:sqlite` | A client with `$1` parameters; lists travel as one JSON text, because clients do not agree on arrays | Verified on the contract cases: one SQLite code for both modules, on Bun 1.4.5 and Node 22, 24 and 26; PostgreSQL through `pg` and through Bun's built-in client |
| Python | Standard `sqlite3.Connection`, in a thread | An `async` function given by the application | `sqlite3` blocks the event loop, and a connection used from a thread needs `check_same_thread=False`. The pinned Python images carry SQLite **3.46.1**, which has the [WAL-reset corruption bug](https://www.sqlite.org/wal.html) (fixed in 3.51.3, and in 3.44.6 and 3.50.7) |
| Rust | A small trait the application implements | The same trait | The standard library has no SQLite: no new crate enters, and the application brings its own |

Because of that bug, the SQLite store must not impose WAL. It works in both journal modes and refuses WAL on an affected version with an error that names the fix. This was not prototyped: T2 measures the rollback-journal mode.

## 5. Identity, rights and approval

**What the draft standard says.** [draft-ietf-wimse-aims-01](https://www.ietf.org/archive/id/draft-ietf-wimse-aims-01.txt) (2 November 2026, §10.8, informational) about confirmations asked by an agent framework: "Such interactions do not by themselves constitute authorization and MUST be bound to a verifiable authorization grant issued by the authorization server." And: "the agent MUST NOT treat local UI confirmation alone as sufficient authorization." The draft binds agents and deployments, not libraries, but its consequence is clear: **an approval stored by lugos is evidence, not an authorization.** lugos cannot make the grant; it can keep its reference and show when there is none. The draft's audit minimum (§11) includes, among others, the agent and the delegated user, but not the approver.

**What lugos lacks today** (verified in the code and by a script on 2026-12-12):

- A run records its agent's name, not a verifiable identifier, and no user.
- `answeredBy` is one string, with no issuer. For a tool approval the desk accepts an actor who is not in `assignees` (documented: the rule is the application's).
- **After an approval, the `beforeTool` hook is not consulted again at resume.** When rights are withdrawn while the run waits, the approved tool still runs, unless the tool checks by itself. The public documentation does not say so.
- `expiresAt` limits the time to answer, not the life of the approval once given.
- The tool does not learn who approved, or under which request.

**Proposed.** Optional fields: additive in TypeScript and Python, **breaking in Rust**, where `ApprovalRecord`, `RunRecord`, `StoredRun`, `AnswerInput`, `ApprovalAnswer` and `SerializedRunState` can be built field by field. The Rust change goes in its next 0.x minor version and marks them `#[non_exhaustive]`.

```ts
type PartyRef = { readonly kind: 'user' | 'agent' | 'service'; readonly issuer?: string; readonly subject: string }

// on the run, given by the application when the run starts
parties?: { readonly agent: PartyRef; readonly user?: PartyRef }

// on the approval, given by the application when it is answered
approver?: PartyRef
authorization?: { readonly type: string; readonly reference: string; readonly validUntil?: number }
```

The parties live in the serialized run state. The approver and the authorization are stored in the approval record and also travel in `ApprovalAnswer`, the only thing `agent.run` receives at resume: today it carries neither.

1. **References, never tokens.** `subject` can be a SPIFFE ID, an OAuth `sub` or an employee number; lugos interprets none. `authorization.reference` is the identifier of a grant, a decision or a transaction. The desk refuses a value shaped like a signed token; an opaque token has no shape, so this is a help, not a guarantee. A deferred OAuth code is as sensitive as a refresh token ([draft-ietf-oauth-deferred-token-response-01](https://www.ietf.org/archive/id/draft-ietf-oauth-deferred-token-response-01.txt) §11.8): it stays in the application's vault.
2. **Agent, user and approver are three fields,** because they are three parties. No common claim carries them together: the IETF draft uses `client_id` and `sub`, RFC 8693 uses `act`, and [Microsoft Entra](https://learn.microsoft.com/en-us/entra/agent-id/identity-platform/agent-token-claims) uses claims of its own. Storing one vendor's claim would tie lugos to it.
3. **Rights are checked again before each start that an approval allows.** The application sets one function on the agent, `authorize(request)`. It receives the parties, the approval and the validated input, edited or not. The core calls it after the claim and the validation of the input, before the save that says "this call starts", or before the execution itself when there is no such save (`read` tools, runs without `durable`).

   | Case | Result |
   |---|---|
   | Allowed | The call starts |
   | Refused, the call never started | The model gets a denial. The approval keeps its final status: the refusal is a separate `decision` event, also audited |
   | Refused, the call may have run (approved retry of an unknown outcome) | The model gets `tool_outcome_unknown`, never a denial |
   | `idempotent` tool that started before a crash | Checked like any other start; refused, it gives `tool_outcome_unknown` |
   | The journal holds an outcome | The outcome is used. No check: the effect has happened |
   | Outcome unknown, no approved retry yet | The question to the human, as today |
   | Approved elicitation | Checked the same way: its answer allows a start |
   | Interrupt of `beforeModel` | No tool call, so no check here; the hook is the application's |
   | `validUntil` has passed, read on the desk's clock at the resume (amended 2026-12-12: and again on the agent's clock just before the start, where the call is held and the next resume asks again) | A new request, which keeps the possible earlier effect (`outcomeUnknown`), the edited input, and the form and `carry` of an elicitation. The desk refuses an answer whose `validUntil` is already past |
   | The function fails, for example because the policy engine is down | The call is held, the rest of the batch settles, and the run is saved as interrupted with the **same request**: the stored approval answers the next resume. An outage must not cancel an approved action for good |

   *Why there.* A first version checked in `resumeOptions`, before the claim. The reviewer showed that it could tell the model "denied" about a ticket that had been written, because that point does not see the journal. It was also an argument that each caller could forget, while the shipped web plugins call `resumeOptions` themselves. On the agent, every path meets it, `agent.run` with approvals included. A short window remains between the check and the effect: the service must check too.

   *What it costs.* No existing end gives the last row: a hook that throws ends the run for good today. It needs the interrupt save described above, and a desk without `runs` must give up its claim. This design has not been prototyped.
4. **The tool sees the approval** as `ctx.approval` (request id, approver, authorization reference), so that it can exchange it for a fresh token. `apiKey` and `headers` callbacks already read credentials at each request.

Contract cases check that the new fields survive every write and read: an adapter with one column per field would drop them in silence, and today's Python reader drops fields it does not know. Until every process is updated, an older one resumes without the check; the migration guide says so.

The closest published model is OpenID's [Access Request and Approval Profile](https://openid.github.io/authzen/authzen-access-request-approval-profile-1_0.html) (draft of 3 December 2026): "Approval does not by itself grant access", an approval that expires, and a new decision after it. The fields above can carry it. lugos does not implement it: the draft is nine days old.

## 6. Control plane and gateway

lugos stays a library: it gives surfaces, and provides neither a control plane nor a gateway.

| Need | Today | Proposed |
|---|---|---|
| Model traffic through a gateway | `baseURL`, `apiKey`, `headers` callbacks | Nothing; a guide |
| MCP traffic through a gateway | `connectMcp` with URL, `headers`, `_meta` | Nothing; the same guide |
| List runs and pending approvals | Managed `list`, `desk.queue` | The SQL stores implement them |
| Answer from another service | `desk.answer` on the shared store | Works once the store is shared |
| Policy decision | `beforeTool`, not asked again at resume | `authorize` on the agent (section 5) |
| Audit | Fail-closed audit sink | Adds the three parties and the reference |
| Trace across the pause | Propagation on calls; nothing stored with the run | A label the application sets; no personal data ([W3C](https://www.w3.org/TR/trace-context-1/)) |
| Telemetry | [OpenTelemetry GenAI](https://github.com/open-telemetry/semantic-conventions-genai) v0.1.0 (read 2026-12-12), in development; no attribute for an approval or an approver | No invented attribute |
| **Cancel a run held by another process** | Not possible | A separate ticket: it changes the run port, and needs its own design |

## 7. Positioning texts

The maintainer removed the promise "a small core" and asked that lugos stop calling itself small (decisions, 12 Dec). These were proposals; he approved them (Q5), and they are applied except where the table says *unchanged*.

| Where | Today | Proposed |
|---|---|---|
| `AGENTS.md`, "What lugos promises" | "lugos is a small TypeScript SDK for AI agents that are predictable, testable and cheap to run." | "lugos is a library for building AI agents and agentic systems in TypeScript, Python and Rust. Its aim is the state of the art in what makes an agent dependable: runs that survive a crash, approvals that cannot be answered twice, enforced budgets, and tests without a network. It integrates with control planes and AI gateways; it does not provide them." |
| `rust/README.md` | "lugos is a small SDK…" | "lugos is a library for building AI agents and agentic systems…" |
| `docs/comparison.md`, "What this means" | "**lugos is small on purpose.** Its core has one runtime dependency. You add packages one by one, and every outside service is an adapter you write or pick." | "**You install only what you use.** The core has one runtime dependency. You add packages one by one, and every outside service is an adapter you write or pick." |
| GitHub repository description | "A small, free (CeCILL-C) TypeScript SDK for predictable, testable and cheap AI agents. No premium tier, no toll, vendor-neutral." | "Library for AI agents and agentic systems in TypeScript, Python and Rust: durable runs, human approval, budgets, offline tests. Free software (CeCILL-C), vendor-neutral, no telemetry." |
| Test data in the three languages | "lugos is a small TypeScript SDK" as sample text | Unchanged: the pin record freezes that reference test, and the sentence describes nothing to a reader |
| ADR 0001, 0008, 0009, 0014, 0018, review of 11 December | "small" as a reason | Unchanged: they are dated records. ADR 0002 and 0009 already carry the note of 12 December |

"State of the art" is written as an aim, not as a claim: section 2 shows that others have part of it.

**Size thresholds: keep them as an engineering rule.** There are two regimes today. In TypeScript, and for the first packages in Python and Rust, passing the target only warns. For eight Python packages and seven Rust crates, passing a tripwire **fails** the gate, as does a package with no target. Both are useful: they catch a package that grows without a decision. What changes is the reason. Size is no longer a promise, so it is never, alone, a ground to refuse a feature the maintainer wants: the target is raised with a recorded reason.

## 8. Rejected options

| Option | Why not |
|---|---|
| Ship nothing, document the port | Section 3: the shipped contracts accept broken stores, and a careful author got PostgreSQL wrong. The multi-process contract alone (T1) would be the honest minimum if the package is refused |
| ~~File store as a product~~ (adopted: section 12) | It passed every test. But old revisions must stay for the compare-and-set to hold, so folders grow; hard links fail on some file systems; a scan replaces every query. SQLite gives more with no dependency |
| A database client, an ORM, a migration tool | Dependencies heavier than the feature, and the application already has its own |
| Redis or an object store first | Each needs another way to compare and set, and Redis can lose recent writes with its usual settings ([persistence](https://redis.io/docs/latest/operate/oss_and_stack/management/persistence/), read 2026-12-12). The contract lets anyone add one |
| Building on a workflow engine (Temporal, DBOS, Restate) | Each brings its own runtime or server, so it is a choice of architecture that belongs to the application, which can still call lugos from one |
| Storing the event stream and rebuilding the state | Event sourcing would replace the state machine's save points without fixing a measured failure |
| `jsonb` columns; a stored procedure per decision | Changes the data; or needs rights that applications often lack |
| State kept as changes, not as a whole | Not rejected yet. It makes small writes of a long conversation, but each load must rebuild the state, and old changes must be merged. T3 measures it only if rewriting a state of 1 MB proves too slow |
| Journal kept in the row of the run | Not rejected yet. It needs no fence column and no second read, but the merge must be computed inside the `UPDATE`, and it rewrites the whole journal at each entry. T3 measures both and keeps the better one |
| Keeping a token with the approval, encrypted | The draft standards treat it as a secret with its own life; a run can outlive it |

## 9. Risks, limits and glossary rows

**Risks.** Two dialects in three languages are six implementations to keep equal: the shared contract and its cases are the defence, and a dialect that costs too much is dropped. PostgreSQL rewrites the whole state at each save that carries it: long conversations create dead rows, so T3 measures growth with a state of 1 MB. `pendingFor` returns every pending request, without a page. `node:sqlite` is not marked stable yet.

**Glossary rows proposed:** *persistent store*, *multi-process contract*, *party reference* (agent, user, approver), *authorization reference*, *control plane*, *AI gateway*, with the meanings of section 1. They enter `glossary.md` with the change that introduces each concept.

## 10. Tasks, if accepted

| Task | Result | Depends on |
|---|---|---|
| T1 | Multi-process contract in `@lugos/testing`: covers acquire, write, release, state, claims and answers; refuses the three controls of section 3 and the non-atomic stores of the review (`acquire`, `write`, `answer`); compared with Porcupine history by history. Useful alone | |
| T2 | `@lugos/sql` SQLite, managed, with `migrate`, both journal modes, refusal of an affected WAL | T1 |
| T3 | `@lugos/sql` PostgreSQL, managed, growth measured, journal in a table or in the row decided; a PostgreSQL container joins the local gate | T1 |
| T4 | Parties, authorization reference, `authorize` on the agent, `ctx.approval`. First criterion: effect done, process killed, rights withdrawn, run recovered: the human is asked about the unknown outcome and the model is never told "denied", for an approved retry and an `idempotent` tool too. One criterion per row of the table of section 5. The web plugins pass the approver. At once, without waiting for T4: the READMEs say that the hook is not asked again | |
| T5 | Python: T1 to T4 | T2 to T4 |
| T6 | Rust: T1 to T4, through the caller's trait | T2 to T4 |
| T7 | Guides (one instance, several instances, gateway, backup), offline example, `docs/comparison.md` corrected from section 2 | T2 to T4 |
| T8 | Independent judgment: crashes, races and histories replayed for each language | All |

## 11. Questions for the maintainer

| # | Question | Recommendation |
|---|---|---|
| Q1 | Does lugos ship persistent stores? | Yes: a new package without dependency, `@lugos/sql` (`lugos-sql` in Python and Rust). The names are reserved only at publication, with his yes |
| Q2 | Which databases first? | SQLite and PostgreSQL together: one covers one machine, the other several |
| Q3 | Which languages? | TypeScript first, then Python and Rust in the same milestone, as for M23 |
| Q4 | Do runs and approvals record agent, user and approver, with a check of rights at resume? | Yes, with the fields of section 5. It is the part that answers a real gap today |
| Q5 | Positioning texts of section 7, with the public GitHub description? | Yes, as written |
| Q6 | Size thresholds, failing tripwires in Python and Rust included? | Keep all of them as an engineering rule. `@lugos/sql` starts with a target of 700 lines in TypeScript, set again after T3; Python and Rust get theirs in the specification. *Amended 2026-12-12 by the maintainer, before T3:* the package is named `@lugos/stores` and its target is 1,300 lines in TypeScript, for the corrections of the JSON storage, the managed stores, SQLite, PostgreSQL and the conversations. It is a limit, not a goal |
| Q7 | Which clients may the tests use? They are development tools, never installed with lugos | TypeScript: none, Bun's built-in client passes the 20 contract cases; its concurrent use and Node stay to be tested, the latter with `pg` (MIT) if needed. Python: `asyncpg` (Apache-2.0); `psycopg` is LGPL and excluded. Rust: `psql` from the PostgreSQL container, whose `\bind` takes parameters, and `rusqlite` (MIT) for SQLite, without its default features, which bring a crate under Zlib, outside the allowed list. Each one's dependency tree is checked against the allowed licences before it enters |

## 12. Amendment: one set of rules, three storages (2026-12-12)

The maintainer asked whether dependency inversion could let each user choose their store: JSON by default, SQLite or PostgreSQL. It can, and the result is simpler than section 4.

**The idea.** `RunStore` and `ApprovalStore` mix two things: rules (versions, leases, fencing, one final answer) and storage. Section 3 showed that the rules are what an author gets wrong. So lugos writes them once, over a much smaller port that knows no rule (the prototype had the first three functions):

```ts
interface RecordStorage {
  read(kind, id): Promise<{ revision, body } | undefined>
  replace(kind, id, revision, body, index): Promise<boolean>   // false if the record moved since `revision`
  find(kind, { status?, group? }): Promise<body[]>
  delete(kind, id, revision): Promise<boolean>                 // added after review: see below
}
```

```mermaid
flowchart TD
  A[Agent and approval desk] --> P[RunStore and ApprovalStore ports]
  P --> R[Rules: versions, leases, fencing, answers. Written once]
  R --> S[RecordStorage port: read, replace, find]
  S --> J[JSON files]
  S --> L[SQLite]
  S --> G[PostgreSQL]
  S --> X[The application's own storage]
```

An application with another database writes these few functions, not eleven methods with their races. It can still implement the two ports directly, as today.

**Measured** with throwaway code and the thresholds of section 3: 62 lines of rules, 47 for JSON, and 27 for SQL, where SQLite and PostgreSQL share every statement.

| | JSON files | SQLite | PostgreSQL 17 |
|---|---|---|---|
| Shipped contracts | 20/20 | 20/20 | 20/20 |
| 220 crashes: second ticket, lost approval, unreadable store | 0, 0, 0 | 0, 0, 0 | 0, 0, 0 |
| 100 races of eight, one winner | 100 | 100 | 100 |
| 120 histories, linearizable (Porcupine) | 120 | 120 | 120 |
| 40 requests answered by six processes, one answer kept | 40 | 40 | 40 |
| One save of 20 KB, p50 / p99 | 1.1 / 2.1 ms | 2.1 / 3.4 ms | 0.9 / 1.4 ms |
| One save of 1 MB, p50 / p99 | 4.7 / 7.0 ms | 4.1 / 6.9 ms | 7.0 / 10.1 ms |

**What it simplifies.**

- The stale read of section 3 cannot happen: a run and its journal are one record, replaced as a whole. The fence column, the second read of `acquire` and the question of where to keep the journal disappear.
- Each change of SQLite is one statement: no `BEGIN IMMEDIATE`. It was measured here **without WAL**, in SQLite's default journal mode, so the corruption bug of section 4 does not apply; that is why a small save is slower than in section 3.
- JSON files need only the standard library, in the three languages. **Rust gets a persistent store with no new crate.**
- Rules to keep equal across languages: one set, not two dialects of it.

**What it costs.** The whole record is written at each save, even for one journal entry. That is the measured 4 to 10 ms for 1 MB. A busy record makes a writer decide again; a lease leaves one writer in practice.

**The JSON store.** One folder per record; each revision is a file whose name is taken with a hard link, which fails if the name exists. Section 8 rejected files because old revisions had to stay; they no longer do: a revision is removed once enough newer ones exist, and a writer so late that its name was removed sees a much newer revision and gives up. Measured again keeping 4 revisions, to make removals frequent: 20/20, 100 crashes, 50 races and 120 histories, all correct. (A first contract run gave 6/20, because the harness reused the folders of the run before it; the result above is on fresh folders.)

| Fits | Does not fit |
|---|---|
| Development, command-line tools, one machine, a few thousand records | Several machines, network folders, file systems without hard links: the store checks at its creation and refuses |
| Reading the state by eye, or with any tool | Searches over many records: listing pending approvals reads every record |

Files are created readable by their owner only. They hold the conversation: the README says to encrypt them with the wrappers of `@lugos/governance` when it matters, and never to commit the folder.

**JSON as the default, in the folder that freedesktop.org defines.** The maintainer decided it on 2026-12-12. The default follows the [XDG Base Directory Specification](https://specifications.freedesktop.org/basedir-spec/latest/), version 0.8, read that day:

| Rule | Detail |
|---|---|
| Folder | `$XDG_STATE_HOME/<app>/lugos`, or `~/.local/state/<app>/lugos` when the variable is unset or empty |
| Why *state* and not *data* | The specification defines state as what persists between restarts and is not portable enough for `$XDG_DATA_HOME`, such as "current state of the application that can be reused on a restart". A run with its lease belongs to one machine |
| A relative path in the variable | Ignored, as the specification requires: the default is used |
| Creation | Missing folders are created with mode `0700` |
| No home directory, as in some containers and services | An error that asks for an explicit folder; never the current or a temporary one |
| macOS and Windows | The same rule from the user's home directory, so that one page of documentation is true everywhere |

The specification leaves the subfolder to the application, so **the application gives its name**; two applications never share a store by accident. It must be a plain folder name: a separator, `.` or `..` is refused. lugos still writes nothing until the application calls `openStores`: an agent without a store keeps nothing on disk.

```ts
const stores = openStores({ app: 'invoice-agent' })    // JSON, ~/.local/state/invoice-agent/lugos
const stores = openStores(jsonStorage('./data'))       // JSON, a folder of your choice
const stores = openStores(sqliteStorage(database))     // SQLite
const stores = openStores(postgresStorage(query))      // PostgreSQL
const stores = openStores(myStorage)                   // anything that implements RecordStorage
```

`XDG_STATE_HOME` is the one environment variable the package reads, and only for this short form. A service with several users or machines should name its storage: the default belongs to one user on one machine.

**Still true from section 4:** guarantees and their conditions, managed stores (tenant, labels, purge; `RecordStorage` gains what they need), migration, encryption, and the multi-process contract, which now also tests a `RecordStorage` alone. **Tasks:** T2 becomes the rules, the JSON storage and the contract of `RecordStorage`; T3 becomes SQLite and PostgreSQL; the others stand.

**Conditions found by the independent review** (third review, 2026-12-12: "accept with changes"). Its replays doubled or lost no effect, but forced cases showed what the specification must settle:

| Case forced by the review | What the specification requires |
|---|---|
| SQLite inside a transaction the application left open: the store says *ok*, then a rollback erases the record | The store refuses to write while a transaction is open |
| A change succeeds, but its author is told *conflict*. JSON: a pause just after the link while many revisions are added. SQL: a driver that repeats a write by itself after a lost connection | Each record keeps the ids of its last changes, and the store looks for its own before it says *conflict*. If it cannot know, it throws. The SQL function must never repeat a write by itself |
| SQLite without WAL: a long read blocks saves, until "database is locked" | A busy timeout is required, and the README says not to keep a read open |
| A late save brings a purged record back, content included | `delete` leaves a mark without content, which refuses late saves |
| Empty or malformed ids, and ids of 128 bytes or more in JSON | The first are refused; long ones are stored under a hash, with the id inside the file |
| Keeping a single revision: a read once found nothing | The number kept is a constant of lugos, never an option |

*(2026-12-12, later the same day: the review of the M24 specification showed that this port is too small for tenants, labels, pages and purge, and that SQLite without WAL needs `synchronous=EXTRA`, not `FULL`, to survive a power cut. [M24](../context/plan.md#m24--specification) holds the port and the settings that prevail.)*

It also found that only one case of the shipped contract catches a `replace` that is not atomic. The contract of `RecordStorage` therefore includes raced answers and checked histories. Still to specify: leftover temporary files, partial writes, a bound on repeated attempts, and the check for hard links.

**Not verified:** Windows, macOS, file systems other than btrfs, a power cut, a real loss of connection to PostgreSQL, and histories with releases and state.

| # | Question for the maintainer | Recommendation |
|---|---|---|
| ~~Q8~~ | ~~JSON by default, with a folder the application names?~~ | **Answered on 2026-12-12:** JSON by default, following the freedesktop specification |
| ~~Q9~~ | ~~The package now holds more than SQL: `@lugos/stores` instead of `@lugos/sql`?~~ | **Answered on 2026-12-12: yes.** `lugos-stores` in Python and Rust. No name is reserved yet |

## 13. Prototype of `authorize` (2026-12-12, M24 T0)

**Answer.** Yes: `authorize` can be called before each start that an approval allows, with every result of the table of section 5, the last one included. When the function fails, the run is saved as interrupted with the same request, and the stored approval serves the next resume, with or without `runs`. This needs no new status, stop reason, save point or port method. It does need optional fields in the saved data, and more core lines than the target allows: see "For the maintainer" below.

**Method.** The expected results were written before the patch. The core and `@lugos/hitl` were then changed in a throwaway copy, with a fake model, a JSON store on disk and one process per step. The oracle is the log of the fake outside service. Nothing of this code is kept in the tree.

| Case | Expected | Observed |
|---|---|---|
| Effect done, process killed, right withdrawn, run recovered | The human is asked, with no check. Approved retry refused: `tool_outcome_unknown`. One effect | As expected |
| Same, `idempotent` tool | Checked at recovery, refused: `tool_outcome_unknown`. One effect | As expected |
| Allowed | One check, after the claim and before the save of the begin; before the execution for a `read` tool or a run without `durable` | As expected |
| Refused, never started | Denial; the approval stays approved; a `decision` event | As expected |
| The journal holds an outcome | Used, with no check | As expected |
| Outcome unknown, no approved retry | Question, with no check | As expected, killed at three moments |
| Approved elicitation, asked before the start | Allowed: the tool gets the answer. Refused: denial | As expected |
| Approved elicitation that the tool returned while running | Allowed: answer and `carry`. Refused: `tool_outcome_unknown`, because the call had begun (section 5 did not say) | As expected |
| Interrupt of `beforeModel` | No check | As expected |
| `validUntil` has passed | New request, which keeps the possible earlier effect, the edited input, the form and the `carry`. An answer already past is refused | As expected |
| The function fails | Same request, rest of the batch settled, lease released, no new answer needed. Then allowed: one effect. Then refused: the result of the rows above | As expected, also after three failures, on an approved retry, an idempotent tool, an edited input and a returned form |
| Same, desk without `runs` | `record` gives up the claim; what the rest of the batch did is not repeated | As expected |

Also observed:

- The resumed run was killed with `SIGKILL` at each of its boundaries in turn, 184 kills, with the right then allowed, refused, or the service down first. Every run ended, no effect was doubled, and the model never read "denied" about an effect that had happened.
- Twenty times, two processes resumed a held run together: one winner each time. A check longer than the lease loses the run to the next process, before any effect.
- Five versions broken on purpose were each caught by at least one row.
- The 309 tests of the core and `@lugos/hitl` pass unchanged with the patch, on Bun and on Node 22, and so do all the other TypeScript package tests on Bun.

### What T4 should build

| Where | Change |
|---|---|
| Agent | `authorize(request, { context, signal })` gives `proceed` or `deny` with a reason. Anything else, or a throw, holds the call. The request has the run id, the call, the validated input, the effect, the idempotency key and the approval (request id, approver, authorization) |
| Shell | Calls it after the validation of the input, when the call has an approval and no saved begin. It reports two new tool outcomes, `refused` and `held`, and decides nothing |
| State machine, in memory | `granted`: the requests and answers of the resume, for the current batch. It replaces the two maps that `gate` receives today. `refused` gives `tool_outcome_unknown` when the journal has an entry for the call or the request has `outcomeUnknown`, else a denial. `held` puts the same request back |
| State machine, recovery | An idempotent call that had begun under an approval goes through the shell again, so it is checked. Today it starts directly |
| State machine, ids | A held request keeps its id. Today `interrupt` gives the ids of a batch out again in call order: with a held request among them, two approvals would be exchanged |
| Saved state | Optional `held`: how many times the run was held. Without it, the new state can equal the old one, and a desk without `runs` sees nothing to save and keeps its claim for ever |
| Approval request | Optional `editedInput`, for a request asked again about the same call |
| Approval answer | Optional `approver`, `authorization`, and `lapsed`, which the desk sets when `validUntil` has passed on its clock. The core then asks again instead of starting |
| Events | `decision` with the new hook name `authorize`, and an optional `requestId`: `deny` for a refusal, `interrupt` for a held call. The `interrupt` event follows, with the same request |
| Ports | No new method and no new save point. The approval record and its update gain `approver` and `authorization` |

**Simpler designs looked at.**

- *The desk gives up the claim with `release`, without the `held` field.* Not safe: `release` writes the old state again. When it ran before `record`, the effect of another call of the batch happened twice. `release` stays for a run that did not start.
- *End the run without a save, and let recovery do the rest.* Not tried: without `runs`, the results of the batch would be lost, with the same double effect.
- *Support a held call only with `runs`.* This would remove the `held` field, but a run of a desk without `runs` would then stay claimed after an outage.

### For the maintainer

1. **Saved data.** No new state in the sense of A3, but two new optional fields, `held` in the run state and `editedInput` in the request. An older process ignores both, and starts an approved call without the check.
2. **Size.** The patch takes the core from 2,390 to 2,533 lines, for a target of 2,420 and a gate at 2,400. T4 needs a new target, decided before it starts. The patch adds 143 lines without `parties`.
3. **Rust.** `ApprovalRequest` and the fields of the `Decision` event are missing from the list of breaking changes of section 5, and must be added to it. In TypeScript the changes are additive; a new hook name is a new union member, which is a minor change.

### Found on the way, true today without the patch

- **An edited input is lost after a crash.** A human approves a call with an edited input, the process dies after the begin, and the human approves the retry: the tool runs with the model's input, under the same key. [ADR 0008](0008-durable-runs.md) §4 says that the retry has the same input. `editedInput` corrects it. It deserves its own fix and test, without waiting for T4.
- **A question can hide an earlier effect.** When an approved retry returns a form and the human declines it, the model reads "denied", although the first attempt may have run.

### Built in TypeScript (M24 T4, 2026-12-12)

Every row of the two tables above has its test, and all hold (`packages/hitl/test/acceptance/authorize.test.ts`). The core had changed since the prototype: the question about an edited call now holds the edited input (`lugos-hkn`), a form can carry a possible effect (`lugos-8d1`), and `beforeTool` keeps what the journal says (`lugos-hlq`). What differs from the plan above:

- **No `editedInput`.** The request's `call.input` already holds the edit, and a held request goes back unchanged.
- **`held` is on the request, not on the run state.** It says which call waits, and a reader of one request knows that it is already answered. It also makes each saved state differ from the one before, which a desk without `runs` needs.
- **`parties` is on the run record, beside the state.** An older core rewrites the state and would drop a field it does not know. The save port carries them, so `authorize` and the tool receive them at each resume. Section 5 placed them in the state; that sentence is replaced.
- **`authorizeTimeoutMs` is required with `authorize`** and has no default, like `leaseMs`: the right value depends on the lease. The timer also fires the `signal` that `authorize` receives. A late answer starts nothing.
- **A held run reads `stranded`**, so `working` for MCP and A2A, when every request is held. This needs no new status and is true: no human is expected, and a resume continues the run. With one request that waits for a human, it reads `interrupted`.
- **An approval of a `beforeModel` interrupt that has lapsed** asks the hook again, since no tool call is there to ask about.
- **Invalid input.** When an approved retry or an idempotent rerun no longer passes the tool's validation, the model reads `tool_outcome_unknown`, not `input_invalid`.
- **Signed tokens.** The desk looks for a JOSE header (an object with an `alg`, in base64url, padded or not, then two dots) anywhere in a reference, whatever precedes it (`Bearer `, `ghs_`, `%20`). It reads at most 2,048 characters of a header, which keeps the check linear: a longer header, with a certificate chain in it for example, passes.
- **A lapse is read twice.** `resumeOptions` reads `validUntil` on the desk's clock, but a call can then wait behind another one, or for `authorize`, for as long as its limit. So the agent reads it again on its own clock, after `authorize` and before the save of the begin. Past it, the call is held, with the same request; the next resume finds the lapse and asks a human again. This holds without `authorize` too. The save of the begin and the effect come after: that window is the one of section 5.
- **A repeated answer is accepted after its `validUntil`**, since a held run is resumed over the web by sending the same answer again. Only a pending request refuses a past authorization.
- **A returned form, refused.** The model reads `tool_outcome_unknown` with or without a run store, after an outage or a lapse too, and also when the input no longer passes the tool's validation. The request says that the call had begun: by its `carry`, which only a running tool can give, or by an optional saved field, `began: true`, when it has none. This field takes the place of the `editedInput` planned above. A first version added no field: it read the reason of the request, and whether the tool asks a form before it starts. The independent review broke both, with an application that rewrites the reasons and with a later deployment that gives the tool an `elicitation`. A `read` tool reads `denied`, as it has no effect to tell. A human who declines the form still gives `denied`: the tool had stopped to ask.
- **A tool declared `read` by a later deployment, after a lapse.** The new request keeps the effect of the request whose authorization has lapsed, and so its `began`: the model then reads `tool_outcome_unknown`, where it read `denied` without a run store (independent review of `lugos-k8d`, 12 December). A tool declared `write` or `external` since then shows its new effect.
- **Copies.** `authorize` and the tool each receive their own copy of the approval: a change by one reaches neither the other, nor the next call, nor the run.
- **Encryption**, as section 4 says: `encrypted` seals the parties, the approver and the authorization, each whole, bound to its record and field. A sealed party keeps the shape of a party, with the envelope as its `subject`. `answeredBy` stays readable. A record without these fields opens as before; a clear value in their place, a clear `user` alone or beside the sealed parties included, is refused, so that nobody who writes to the database can invent an approver.
- **Elysia** takes the approver from a new optional hook, `identify`; AG-UI only marks a held interrupt.

`authorize` and `beforeTool` are never asked about the same start:

| When | `beforeTool` | `authorize` |
|---|---|---|
| First start, no approval | Asked | Not asked |
| Start that an approval allows, at the resume and at each recovery after it | Not asked again | Asked |
| Recovery before any approval | Asked again | Not asked |
| The journal holds the outcome | Cannot change it | Not asked |
| Refused, the call never started | `denied` | `denied` |
| Refused, the call may have run | `tool_outcome_unknown` | `tool_outcome_unknown` |
| The function fails | The run ends with an error | The call is held |

**Random histories.** More than 700,000 runs with crashes at any boundary, changing rights, hooks that change their mind, edits, forms, denials and lapsing authorizations, each brought to its end and judged by a small model that reads the outside logs only: no guarantee broken. After the independent review, the histories also move the clock while `authorize` answers, rewrite the reasons of the requests, deploy a tool that asks a form or validates more, and record a held form without its asker: 400,000 more on the corrected code, no guarantee broken, where the code before the corrections broke 38 of the first 1,500. 1,500 of them run in the gate. 23 faults planted in the corrected lines, after the 18 of the first two rounds, were each caught by a case, and six of them by 4,000 such histories too. A shorter version over encrypted stores, with processes that die at a save, runs 300 times in the gate of `@lugos/governance`.

**Rust will break** (T6), in these public types that can be built field by field: `ApprovalRecord`, `ApprovalUpdate`, `ApprovalRequest` (`began`, `held`), `ApprovalAnswer`, `RunRecord`, `AgentConfig`, `ToolContext`, `AuditEntry`, `AnswerInput`, the `Decision` event, and the options of the router's approvals; in the enums `HookName` and `ToolOutcome`, for an exhaustive `match`; in the `SavePort` trait, unless `parties` has a default body; and in the signature of `durable_run`. `StoredRun` and `SerializedRunState`, listed in section 5, do not change.

**Known limits.**

- An idempotent call that had begun with the answer of a form runs again without that answer, so it asks its form again: [ADR 0010](0010-mcp-client-and-otel.md), section 4, chose this ("What a retry after a crash knows").
- A form with no `carry`, saved by a version before this one, does not say that the call had begun. The begin in the journal says it, or the fact that the tool asks no form before it starts. Without a run store, and when the tool asks one now, the refused call reads `denied`. The other way round, a tool that has stopped asking one reads `tool_outcome_unknown` although it may never have started: the careful answer.
- The limit of `authorize` is a timer. An `authorize` that blocks the event loop past it, then answers `proceed`, starts the call.
- An approval given to `agent.run` by hand, with no desk, is held at each resume once its `validUntil` has passed. Whoever resumes must set `lapsed` to ask a human again.
- A child agent run by `agentTool` loses its approval when its own `authorize` is down, and receives neither the approver nor the parties: the README of `@lugos/tools` says so, and a task follows.
- A signal that fires while `authorize` is asked ends the run as aborted, for good.

### Limits

- `authorize` needs its own time limit: the lease is not renewed while it waits. If the run's signal fires during the wait, the run ends as aborted, for good.
- While the service is down, `resumeOptions` answers "ready" each time: the application must wait between two attempts.
- A held run reads as `interrupted`, so as `input_required` for MCP and A2A, although no human is expected. T4 must settle this.

**Not tested:** `parties`, which the prototype does not carry; the web plugins and the audit with a held run; SQLite, PostgreSQL and the managed stores; Python and Rust; a power cut; the recovery of a run by an older version.

## Independent review, 2026-12-12

A reviewer who did not write this ADR reopened the sources and replayed the measurements on a separate copy: contracts, 220 crashes and 40 races for SQLite and PostgreSQL, 60 histories for each of the six stores, and two of the five projects of section 2. The numbers reproduced and the quotations were exact. The verdict was *revise*.

- **Blocking, corrected:** the check of rights could hide an effect that had happened (section 5, point 3); the size gates were described as warnings only (section 7).
- **Important, corrected:** final status of an approval; a check that could be forgotten; limits of the five rules; missing coverage; migration numbers; death of the database server; PostgreSQL conditions; SQLite settings; the Rust break; classification of personal data; test clients; fairness of section 2.
- **Not replayed:** Mastra and CrewAI, a power cut, a failover, a read replica, SQLite's rollback-journal mode, a state of 1 MB.

A second reading of the corrected text by the same reviewer gave *accept with changes*, with no blocking finding. Its nine points are applied above; the largest complete the table of section 5. Those last edits were not read again: T4's specification gets its own review before any code. The row "What decides the resume" and its notes were added afterwards, from remarks the maintainer passed on, checked in the code at the same commits.

[lg-loop]: https://github.com/langchain-ai/langgraph/blob/288f4046d72b2af31b1c5a9b3b8f5ce6a97ed0db/libs/langgraph/langgraph/pregel/_loop.py#L807-L808
[lg-seen]: https://github.com/langchain-ai/langgraph/blob/288f4046d72b2af31b1c5a9b3b8f5ce6a97ed0db/libs/langgraph/langgraph/pregel/_algo.py#L608
[lg-fault]: https://docs.langchain.com/oss/python/langgraph/fault-tolerance
[lg-cli]: https://github.com/langchain-ai/langgraph/blob/288f4046d72b2af31b1c5a9b3b8f5ce6a97ed0db/libs/cli/langgraph_cli/cli.py#L371
[ls-server]: https://docs.langchain.com/langsmith/agent-server
[ma-dur]: https://github.com/mastra-ai/mastra/blob/ad04404ffd0ba9db63c76177d3ec53fc7d9ab422/docs/src/content/en/docs/harness/durable-agents.mdx#L305
[ma-v2]: https://github.com/mastra-ai/mastra/blob/ad04404ffd0ba9db63c76177d3ec53fc7d9ab422/packages/core/src/storage/constants.ts#L1166
[ma-rec]: https://github.com/mastra-ai/mastra/blob/ad04404ffd0ba9db63c76177d3ec53fc7d9ab422/packages/core/src/agent/durable/run-recovery.md#L56
[ma-claim]: https://github.com/mastra-ai/mastra/blob/ad04404ffd0ba9db63c76177d3ec53fc7d9ab422/packages/core/src/agent/plain-execution-engine.ts#L339-L345
[ma-lic]: https://github.com/mastra-ai/mastra/blob/ad04404ffd0ba9db63c76177d3ec53fc7d9ab422/docs/src/content/en/docs/license.mdx#L35-L37
[cr-persist]: https://github.com/crewAIInc/crewAI/blob/a3bed5bab0c9905644b5e0bd63b1ab06cf0bb150/lib/crewai/src/crewai/flow/runtime/__init__.py#L3154
[cr-index]: https://github.com/crewAIInc/crewAI/blob/a3bed5bab0c9905644b5e0bd63b1ab06cf0bb150/lib/crewai/src/crewai/crew.py#L1572-L1576
[cr-clear]: https://github.com/crewAIInc/crewAI/blob/a3bed5bab0c9905644b5e0bd63b1ab06cf0bb150/lib/crewai/src/crewai/flow/runtime/__init__.py#L1577
[st-snap]: https://github.com/strands-agents/harness-sdk/blob/2f6891528aec8376475ad3a1a7eed9cc0dacb97e/strands-py/src/strands/session/snapshot_session_manager.py#L62-L65
[st-node]: https://github.com/strands-agents/harness-sdk/blob/2f6891528aec8376475ad3a1a7eed9cc0dacb97e/strands-py/src/strands/session/snapshot_session_manager.py#L91-L96
[st-graph]: https://github.com/strands-agents/harness-sdk/blob/2f6891528aec8376475ad3a1a7eed9cc0dacb97e/strands-py/src/strands/multiagent/graph.py#L1444-L1472
[st-lock]: https://github.com/strands-agents/harness-sdk/blob/2f6891528aec8376475ad3a1a7eed9cc0dacb97e/site/src/content/docs/user-guide/sdk/agents/session-management.mdx?plain=1#L846
[h2-mark]: https://github.com/google-research/harness2/blob/6868817518876de8fd170c6a8354daca273b6191/harness2/core/runmark.py#L101
[h2-resume]: https://github.com/google-research/harness2/blob/6868817518876de8fd170c6a8354daca273b6191/harness2/core/schedule.py#L380-L460
[h2-roll]: https://github.com/google-research/harness2/blob/6868817518876de8fd170c6a8354daca273b6191/harness2/benchmarks/jobbench.py#L739-L742
