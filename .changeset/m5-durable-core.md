---
'@lugos/core': minor
'@lugos/tools': minor
---
Durable runs, first part. `RunOptions.durable` takes a `SavePort`: the run writes its record at the created, model, reply, interrupt and end save points, and ends with `run.error` `lease_lost` or `run_store_failed`. New types `RunStore`, `RunRecord`, `RunWrite`, `Lease`, `JournalEntry`, `RunEnd`, `Save`, `SavePort`. `SerializedRunState.saved` marks a checkpoint, which resumes only with `durable`. Every tool call gets `ctx.idempotencyKey` (`runId:step:index`). **Breaking:** `ToolContext.idempotencyKey` is required, so code that builds a `ToolContext` by hand must set it. `Tool.idempotent` declares an idempotent tool, and `defineTool` passes `idempotent` through.
