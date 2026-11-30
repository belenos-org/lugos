---
'@lugos/evals': minor
---
Add JSONL datasets, Markdown reports and CI thresholds: `readCases(text)` reads cases from JSONL text, one object per line in file order, and throws `LugosConfigError` naming the bad line; `formatReport(report)` renders a `GoldenSetReport` as deterministic Markdown; `checkThresholds(report, { [scorer]: minimum })` returns pass/fail values with the mean and minimum, where not-scored cases never count as 0 and an unknown scorer throws. New types: `JsonCase`, `ThresholdCheck`.
