# CodeRun benchmark protocol

Run `node test/benchmarks/runBenchmarks.js` for offline regression timings. These use deterministic provider responses and isolated temporary profiles. Timings include process startup. They measure the harness, not model intelligence.

For model comparisons, use fresh copies of the same fixture, matching model versions, budgets and permissions. Keep task text and acceptance tests fixed. Run each case several times and retain failed runs. Never use real credentials for fault injection.

| Fixture | Task | Independent acceptance check |
|---|---|---|
| B01 | Build a calculator | Evaluate addition, negative values and division by zero |
| B02 | Build CRUD | Create, edit, reload and delete a record |
| B03 | Repair authentication | Valid login succeeds and invalid login fails |
| B04 | Repair tests | Original suite passes without deleting assertions |
| B05 | Change multiple modules | Public behavior and unrelated files remain intact |
| B06 | Change provider after an edit | Exact existing edit retained once |
| B07 | Return 429 from the first endpoint | Approved alternate continues within quota |
| B08 | Use an 8K context | First constraints and most recent corrections survive |
| B09 | Emit invalid tool arguments | No unintended mutation and corrected call succeeds |
| B10 | Test browser login | Assert post-login DOM and invalid credentials |
| B11 | Disconnect MCP after a write | Exactly one external record exists |
| B12 | Kill and restart the host | Restore completed work and unresolved checks |
| B13 | Assign overlapping child targets | Preserve both edits or report a conflict |
| B14 | Revise the approved checklist | Old evidence cannot complete the new requirement |
| B15 | Build attendance app | Verify persistence, sign-in, totals, export and responsive UI |

Supply an array of independently collected run records to `node test/benchmarks/runBenchmarks.js results.json`. For each row provide strings for agent, model, fixture, permissions and budget, a boolean claimedComplete and nonnegative integer counts for required, passed, inputTokens, outputTokens, requests, toolCalls, elapsedMs, interventions and duplicates. Required must be positive. Use fixture IDs that include the fixture revision. The report separates different models and budgets and counts false completion claims and duplicate operations.
