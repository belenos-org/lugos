---
'@lugos/testing': minor
---
`approvalStoreContract` gains a case: a record keeps its `elicitation`, and an answer its `content` and `action`, through `answer` and every read. Third-party approval stores that drop these fields now fail the contract.
