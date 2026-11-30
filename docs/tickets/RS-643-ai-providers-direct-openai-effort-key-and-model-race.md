---
id: RS-643
title: "AI providers: direct OpenAI effort, key and model races, unfinished web searches, missing prices"
type: bug
status: in-progress
priority: P2
created: 2026-11-29
reporter: jinhu
branch: fix/ai-provider-fixes
pr:
version:
related: []
---

## Ask

> Pls review all merged code in the past weeks and also deep review the error code in the railway. Identify all issues and create an detailed fix implementation plan.

## Context

The 2026-11-29 review found ten problems in the AI provider layer (AI-2 to
AI-11 in `docs/review-2026-11-29/findings/3-ai-obs.md`). The one that can fail
a scan: direct OpenAI calls send reasoning effort `minimal`, which OpenAI's
model pages no longer list for anything after the first GPT-5 family, so a
workspace with only an OpenAI key very likely gets a 400 on every label.

## Acceptance criteria

- [x] AI-2: direct OpenAI calls send `low` beyond `gpt-5` / `-mini` / `-nano`, and a 400 that names the effort is retried once without it and remembered for the process.
- [x] AI-3: a malformed `AI_MODEL` is logged by the import and no longer stops the boot.
- [x] AI-4: the boot waits for the env import's database half; the tracker push runs behind the listener.
- [x] AI-5: saving a key while another provider has one writes the model in use into *Default model* first, and the row says so.
- [x] AI-6 (PATCH half): `PATCH /api/workspace` checks keys from the table, not the 30 s cache, under an advisory lock key saves also take.
- [ ] AI-6 (DELETE half) and AI-5 on removal: the key removal's guard and delete in one transaction under the same lock. Not in this PR, see Notes.
- [x] AI-7: a web search still paused after six legs is one `IncompleteTurnError`; the JSON re-ask goes out without the search tool.
- [x] AI-8: an OpenAI refusal or `incomplete` answer is an error once, not asked twice.
- [x] AI-9: prices for Opus 4.7, 4.6, 4.5, Sonnet 4.5, Fable 5 and the three Mythos models; Haiku 5.5's long-prompt rate; a warn when Anthropic lists a model with no price.
- [x] AI-10: a model whose `capabilities` lacks a key is read as lacking the feature.
- [x] AI-11: an OpenAI key that answers 403 on the model list is saved, with a note.
- [ ] One real `openai:gpt-6-luna` scan on dev returns fields (owner step).

## Out of scope

- Moving `gpt-6-luna` to effort `none`: needs the label benchmark re-run.
- Filling the pickers for an OpenAI key that can't list models.

## Notes

Plan: `docs/review-2026-11-29/plans/WP11-ai-config-ops.md`, section A.

- **AI-6's DELETE half is written and tested but not merged.** Another lane
  is changing the same `DELETE /api/ai/keys/:provider` handler and had not
  landed when this shipped. The commit is on the local branch
  `fix/ai-key-removal-race`. Until it lands, removing one of several keys can
  still move unpinned features to another provider, and a removal can still
  cross a model save.
- **AI-2 was fixed from OpenAI's docs, with no real call.** The owner's check
  is in the plan's A.4: the same request with `"effort":"minimal"` and then
  `"low"`.
- The plan's `refusesEffort` matched the error message only; OpenAI's message
  for this case quotes the value, not the parameter, so the check reads
  `error.param` too.
- The Mythos ids and `claude-fable-5` were confirmed against Anthropic's
  models reference before adding them.
