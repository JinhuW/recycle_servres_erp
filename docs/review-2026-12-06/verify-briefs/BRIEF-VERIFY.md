# Verifier brief (read fully, then read /private/tmp/claude-501/s/034919934314/scratchpad/BRIEF-COMMON.md for where the code is and what not to touch)

You are an independent verifier. Other reviewers reported the candidate defects in your batch file. They may be wrong. Your job is to check each one against the code at origin/dev (the read-only export at `/private/tmp/claude-501/s/034919934314/scratchpad/erp-dev`) and return exactly one verdict per candidate:

- **CONFIRMED**: you can name the inputs/state that trigger it and the wrong output or crash. Quote the line(s) that do it.
- **PLAUSIBLE**: the mechanism is real but the trigger is uncertain (timing, environment, config, external API behavior). Say what would confirm it.
- **REFUTED**: factually wrong (the code doesn't say that) or guarded elsewhere. Quote the line that proves it.

Rules:
- Read the actual code paths yourself (callers, callees, migrations, frontend). Don't trust the candidate's quotes; re-open the files. Line numbers in candidates refer to the export; if they drifted, find the right ones.
- Check whether a later commit already fixed it (the export is the latest dev). Check for guards elsewhere (middleware, DB constraints, triggers, UI preventing the input) before confirming.
- Where a quick throwaway script settles it (regex behavior, URL normalization, date math, arithmetic replay), write and run it under `/private/tmp/claude-501/s/034919934314/scratchpad/work/<your-agent-name>/`. No test suites, no installs, no network calls to production/dev services, no DB connections.
- For each candidate also judge **origin**: "introduced" (added by the commit named, or re-exposed by it), or "pre-existing" (the change only fails to fix it), and **severity** using these definitions:
  - `important`: a bug that should be fixed before merging/releasing because the change adds it or makes it worse. A rare trigger does not lower severity if someone can hit it.
  - `nit`: minor, worth fixing but not blocking: a broken CLAUDE.md/AGENTS.md rule, a misleading log line, a bug that harms nobody.
  - `pre_existing`: a real bug that the change did not introduce.
- Also give a one-line **fix** you would recommend (correct the candidate's fix if it is wrong or incomplete), and the **test** that would prove the fix.

Output (final message): a JSON array, one object per candidate, nothing else of substance:

```json
[
  {
    "id": "<candidate id>",
    "verdict": "CONFIRMED | PLAUSIBLE | REFUTED",
    "origin": "introduced (<sha/RS>) | pre-existing",
    "severity": "important | nit | pre_existing",
    "proof": "quoted line(s) with file:line and the concrete trigger -> wrong result (or, for REFUTED, the line that proves it wrong; for PLAUSIBLE, what would confirm it)",
    "fix": "one or two sentences",
    "test": "the test to add"
  }
]
```
