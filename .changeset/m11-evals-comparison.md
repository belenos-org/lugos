---
"@lugos/evals": minor
---

Report comparison (M11, ADR 0014, section 8): `compareReports(base, candidate, { random?, resamples?, level? })` pairs two reports by case id and scorer name and gives, per scorer, the mean difference, the improved and regressed cases, an exact sign-test p-value and, with the caller's random source and resample count, a bootstrap interval. `formatComparison` renders it as deterministic Markdown.
