# Cold-reader report (FR-USE7)

A fresh agent, told to read nothing but the usage tests, was given 20 user tasks, and wrote one program per task. This report is the D-2 deliverable for FR-USE7 (M10 T6, `lugos-aj9.6`).

## Method

- **Sandbox.** It was a copy of the `pack` stage's install: the 13 archives installed as npm installs them, with every `packages/<pkg>/test/usage/` file beside them. The packages' READMEs were removed. The agent's rules were to read only the usage tests, never `node_modules/` (no `.d.ts`, no `dist/`), and nothing outside the sandbox, with no web access.
- **Runs.** Each program ran offline in the pinned Bun 1.4.5 image (`--network=none`), at most 5 times, and had to print one JSON line whose values come from lugos.
- **Grading.** The coordinator ran every program again and checked each value against the usage tests and how each program computes it: none is typed in by hand.
- **One restart.** The first sandbox lacked the dependencies of dependencies, and tasks 15, 17, 19 and 20 failed on that alone. After the repair the sandbox's own `bun test` passed (455 tests), and the agent reran those four tasks with a fresh budget.

## Limits

- **The read restriction was an instruction, not enforced.** The sandbox shared the machine's filesystem, and `node_modules/` held each package's `dist/` with its `.d.ts` files. The agent reported reading only the usage tests; nothing prevented it from doing otherwise.
- **`@lugos/hitl` was not among the 20 tasks.** Its approval desk and stores were tried cold afterwards, by a second fresh agent under the same rules, in two extra tasks (below).
- **The reader is the same model family as the writers**, though a fresh context that never saw their work.

## Tasks

Write one program per task, `programs/NN-<slug>.ts`. Every program runs offline (no network: use only in-process fakes, scripted models or servers on localhost you start in the program), exits 0, and prints exactly one line of JSON with the keys given; values must come from what lugos returns or emits, never typed in by hand.

01. **A tool loop.** An agent with one tool `add` (inputs `a` and `b`, numbers, returns their sum). Its model (scripted, no provider) first calls `add` with 2 and 3, then answers with text "done". Print `{"toolResult": <the result the model received for the tool call>, "text": <the run's final text>, "modelCalls": <how many model calls the run made>}`.
02. **Bad tool input.** Same agent, but the model calls `add` with `a: "two"`. Print `{"executed": <whether add's code ran>, "errorCode": <the error code the model received for that tool call>}`.
03. **Cancel a run.** Start a run whose model would answer slowly, cancel it from your code before it finishes. Print `{"lastEvent": <type of the last event of the run>, "reason": <why the run ended, as lugos reports it>}`.
04. **Token budget.** Give a run a token limit lower than what its first model call reports using, with a model that would keep calling a tool. Print `{"modelCalls": <n>, "reason": <why the run ended>}`.
05. **Approve then resume.** A tool `send_email` that needs a person's approval. Run the agent: it pauses. Approve the request, resume. Print `{"pausedFor": <the tool name in the approval request>, "executions": <how many times send_email's code ran in total>, "text": <final text>}`.
06. **Deny with a reason.** Same as 05, but the person denies with reason "not today". Print `{"executions": <n>, "seenByModel": <what the model received for that tool call, as a string or object>}`.
07. **A conversation.** Two runs in the same conversation: the user says "hello" then "again". Print `{"messagesInSecondModelCall": <number of messages the model received in the second run's model call>, "roles": <their roles in order>}`.
08. **Repeatable runs.** Run the same scripted agent twice with time and ids pinned. Print `{"identical": <whether both runs emitted exactly the same events, compared as JSON>}`.
09. **No network in tests.** In a `bun test` file (`programs/09-no-network.test.ts`, run with `bun test programs/09-no-network.test.ts`), make the suite record any network attempt, have the code under test call `fetch("https://example.org")` and swallow the error, and assert that the attempt was recorded. The test passes. (No JSON line needed; the test result is the outcome.)
10. **A chat endpoint.** Start a local HTTP server that answers like a chat completions endpoint with a streamed reply "hi" and usage of 3 prompt and 2 completion tokens. Point a lugos chat model at it, with an API key read from a callback, and run an agent. Print `{"text": <final text>, "totalTokens": <the run's total tokens>, "authorization": <the Authorization header the server received>}`.
11. **Retries.** A local endpoint that always answers 503. Configure the model to retry twice. Print `{"attempts": <requests the server received>, "lastEvent": <type of the run's last event>, "code": <the error code lugos reports>}`. Keep the program fast (configure or avoid long waits if lugos lets you).
12. **Retrieve or abstain.** Cut a small Markdown document (two sections, about cats and about boats) into chunks, index them without any embedding service or database, then retrieve for "boats" and for "quantum chromodynamics". Print `{"boatsTopSection": <the heading or id of the top passage for boats>, "offTopicAbstains": <whether lugos abstained for the second query>}`.
13. **A golden set.** Run a golden set of two cases (questions with expected answers) through a scripted agent, scoring one case right and one wrong with a scorer of your own. Print `{"mean": <the mean score lugos reports for your scorer>, "cases": <number of case results in the report>}`.
14. **Cap a tool result.** A tool returning a 10 000-character string, capped to a much smaller size. Print `{"length": <length of what the model received>, "truncated": <whether lugos marks it truncated>}`.
15. **An MCP server's tools.** Start an MCP server in your program (in-process) with one tool `echo` returning its input text; give its tools to an agent whose scripted model calls it with "ping". Print `{"toolNameSeenByModel": <name the model saw>, "result": <what the model received>}`.
16. **Serve over AG-UI.** Serve an agent with a scripted model over AG-UI (a request handler is enough; no real port needed) and send it one run request. Print `{"status": <HTTP status>, "events": <the AG-UI event types received, in order>}`.
17. **Tracing.** Trace an agent's run with an in-memory OpenTelemetry exporter. Print `{"spans": <names of the finished spans, in end order>, "contentRecorded": <whether any span attribute holds the user's message text>}`.
18. **Check an A2UI message.** Declare a closed catalogue with one component `Text` (property `text`, a string), and check a message that uses an unknown component. Print `{"valid": <bool>, "errors": <number of errors>}`.
19. **Delegate to a remote agent.** Start an in-process A2A agent that answers every message with "pong"; connect to it and give it to a lugos agent as a tool; the scripted model calls it with "ping". Print `{"seenByModel": <what the model received>}`.
20. **An Elysia server.** Mount an agent in an Elysia app with the lugos plugin, send one run request with `app.handle`, print `{"status": <HTTP status>, "firstEvent": <type of the first event>, "lastEvent": <type of the last event>}`.

## Results

**20 of 20 ok; 18 of 20 ok at the first run.** Neither second run came from lugos:

- **09:** the sandbox's `bunfig.toml` sets the test root to `usage/`, so the test file had to be given as `./programs/…`.
- **12:** the first program printed an extra key; its values were already right.

| # | Output | Learned from (`test/usage/`) |
|---|---|---|
| 01 | `{"toolResult":5,"text":"done","modelCalls":2}` | testing `script-a-model`, tools `define-a-tool-from-a-schema`, core `answer-with-a-tool` |
| 02 | `{"executed":false,"errorCode":"input_invalid"}` | tools `define-a-tool-from-a-schema` |
| 03 | `{"lastEvent":"run.finished","reason":"aborted"}` | core `cancel-a-run` |
| 04 | `{"modelCalls":1,"reason":"budget"}` | core `limit-the-tokens-of-a-run` |
| 05 | `{"pausedFor":"send_email","executions":1,"text":"Handled the email."}` | core `approve-a-tool-call-and-resume`, tools `ask-approval-before-a-tool-call` |
| 06 | `{"executions":0,"seenByModel":{"code":"denied","message":"not today"}}` | core `approve-a-tool-call-and-resume` |
| 07 | `{"messagesInSecondModelCall":3,"roles":["user","assistant","user"]}` | core `continue-a-conversation` |
| 08 | `{"identical":true}` | testing `pin-the-clock-and-ids` |
| 09 | 1 pass, 0 fail | testing `forbid-network-access-in-tests` |
| 10 | `{"text":"hi","totalTokens":5,"authorization":"Bearer fake-key"}` | provider-http `connect-an-agent-to-a-chat-endpoint` |
| 11 | `{"attempts":3,"lastEvent":"run.error","code":"provider_error"}` | provider-http `handle-endpoint-failures-and-retries` |
| 12 | `{"boatsTopSection":"Boats","offTopicAbstains":true}` | rag `chunk-a-markdown-document`, `retrieve-passages`, `index-documents` |
| 13 | `{"mean":0.5,"cases":2}` | evals `run-a-golden-set-and-read-its-report`, `write-a-scorer-of-your-own` |
| 14 | `{"length":256,"truncated":true}` | tools `cap-the-size-of-a-tool-result` |
| 15 | `{"toolNameSeenByModel":"echo","result":[{"type":"text","text":"ping"}]}` | mcp `connect-to-a-server`, `read-tool-results` |
| 16 | `{"status":200,"events":["RUN_STARTED","STEP_STARTED","TEXT_MESSAGE_START","TEXT_MESSAGE_CONTENT","TEXT_MESSAGE_END","CUSTOM","STEP_FINISHED","RUN_FINISHED"]}` | ag-ui `serve-an-agent-to-an-ag-ui-client` |
| 17 | `{"spans":["chat small","invoke_agent support"],"contentRecorded":false}` | otel `trace-agent-runs`, `record-message-content` |
| 18 | `{"valid":false,"errors":1}` | a2ui `check-a-surface-before-rendering` |
| 19 | `{"seenByModel":{"text":"pong"}}` | a2a `delegate-a-task-to-a-remote-agent` |
| 20 | `{"status":200,"firstEvent":"RUN_STARTED","lastEvent":"RUN_FINISHED"}` | elysia `serve-an-agent-over-http` |

## Gaps and their fixes

Every task succeeded, but the reader had to guess in ten places. Each gap was traced to a usage test and fixed there (main `9be608c`). Each fix extends an existing test; there is no new test. Each new assertion was seen to fail on a break planted by hand in `src/`, which was then restored. Core gained one fault, `min-budget-overshoot-calls-again`. No fault caught before is lost, and the minimality report still flags no test.

| # | What the reader had to guess | Fixed in |
|---|---|---|
| 1 | What the model received for a tool call; it read it through a cast | core `answer-with-a-tool`: the tool-result part of the next model call is narrowed without a cast and equals the `tool.result` output |
| 2 | That a port ignoring its signal keeps the process alive after `aborted` | core `cancel-a-run`: a port that honours `request.signal` and clears its timer, and a comment saying the run does not wait for a port that ignores the signal |
| 3 | What happens when one model call overshoots `maxOutputTokens` | core `limit-the-tokens-of-a-run`: one model call, stop reason `budget` |
| 4 | That `ApprovalRequest.call` is absent for a middleware interrupt | core `approve-a-tool-call-and-resume`: the type is asserted and the code narrows on `call === undefined` |
| 5 | A usage total; retry options through an agent run | provider-http `connect-an-agent-to-a-chat-endpoint`: why there is no total; `maxRetries` and `sleep` through an agent run |
| 6 | How a passage carries its heading; what `mandatoryFilter` is for | rag `retrieve-passages`: `sourceKeys: ['headingPath']`, and a comment saying `mandatoryFilter` is required |
| 7 | How a server tool reads its input | mcp `read-tool-results`: a tool with an input schema reads its arguments |
| 8 | The smallest catalogue | a2ui `check-a-surface-before-rendering`: one `Text` component, no helpers |
| 9 | The remote agent tool's name and input schema | a2a `delegate-a-task-to-a-remote-agent`: the tool as the model sees it |
| 10 | The routes served without `prefix` | elysia `serve-an-agent-over-http`: `POST /agents/<name>/runs` |

### Considered, not changed

- **Counting model calls** (task 01): the reader used the scripted model's `requests.length`. This is the intended way: a run reports usage, not a count of model calls.
- **Choosing `minSimilarity`** (task 12): the reader relied on the comment giving the similarity this embedder yields. A threshold depends on the embedder, so a test can only show how to measure it, which `retrieve-passages` does.
- **The `server/discover` answer** (task 15): this guess was needed only while the sandbox lacked the server SDK. After the repair the program uses the server SDK as the usage tests do.
- **The test root** (task 09): `root = "usage"` belongs to the sandbox's `bunfig.toml`, not to lugos.

## `@lugos/hitl`, tried afterwards

The independent judgment noted that none of the 20 tasks used `@lugos/hitl`. A second fresh agent, under the same rules, worked on the usage tests as they stood after the judge's fixes. It was given two tasks:

21. **Approve later, from another process.** A `refund` tool needs approval through the approval desk with an in-memory store. A second desk over the same store lists the waiting request and approves it with the amount edited from 80 to 50, and the run resumes.
22. **An answer that comes too late.** Requests are answerable for 1 minute, and the clock is moved 2 minutes forward before the answer.

| # | Output | Learned from (`test/usage/`) |
|---|---|---|
| 21 | `{"pending":1,"status":"edited","refundedAmount":50,"executions":1}` | hitl `approve-a-tool-call-later`, `answer-an-approval-request`, `survive-a-process-restart`, `list-a-reviewers-queue` |
| 22 | `{"answer":{"kind":"expired",…},"status":"expired","executions":0}` | hitl `let-unanswered-requests-expire`, `answer-an-approval-request` |

**2 of 2 ok at the first run.** The agent had to guess in three places, each now answered by a comment in the hitl usage tests:

| # | What the reader had to guess | Fixed in |
|---|---|---|
| 11 | When a tool's effect is `write` and when it is `external` | hitl `answer-an-approval-request`: a comment on the tool's effect |
| 12 | How to type a tool's input | hitl `answer-an-approval-request`: a plain `Tool` gives `unknown`; `defineTool` from `@lugos/tools` types it from a schema |
| 13 | How processes share a live store | hitl `survive-a-process-restart`: each process passes the same store to its own `createApprovals` |
