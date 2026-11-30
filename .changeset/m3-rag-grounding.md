---
'@lugos/rag': minor
---

`@lugos/rag` adds the grounding guard `groundedCitations({ cited, tool?, feedback? })`: a middleware that discards a reply citing a passage id that no earlier result of the retrieval tool returned in the run, including its tool calls, and guides the model with feedback naming those ids. A truncated retrieval result grounds nothing.
