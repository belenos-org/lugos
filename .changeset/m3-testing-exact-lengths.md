---
'@lugos/testing': patch
---

`hashEmbedder` and `memoryVectorPort` compute vector lengths as a sum of squares and `Math.sqrt` instead of `Math.hypot`, whose precision each engine chooses, so embeddings and similarities are identical on Bun and Node.
