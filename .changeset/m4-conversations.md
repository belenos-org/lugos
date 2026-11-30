---
'@lugos/core': minor
---
Add conversations: a type-only `ConversationStore` port and `ConversationExchange`; `RunOptions.conversation: { store, id?, last? }` loads the last exchanges (default 10) before a new run as user and assistant messages and appends the run's exchange when it ends with `end`, as the run's commit point; a store failure ends the run with `run.error` code `conversation_failed`; `SerializedRunState` carries the conversation (still version 1).
