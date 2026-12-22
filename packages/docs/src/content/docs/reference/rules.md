---
title: Rules
description: What askright checks in each prompt.
sidebar:
  order: 2
---

| Rule | Fires when |
|---|---|
| `gen/vague-request` | A prompt that opens its session is under 5 words. Mid-session prompts are never flagged: the conversation holds their context. Replies are exempt too, even when they open a session: affirmations ("yes", "continue"), option picks ("option 2", "write both", "go with the second one") and plan steps ("start step 2", "next step") |
| `gen/no-target` | A change request (add, fix, update, remove, rename, move, …) names no file or symbol |
| `gen/no-acceptance` | A change request has no success criterion |
| `gen/repeated-correction` | You corrected the agent 2+ times |
| `gen/fix-without-error` | You say something fails, is broken or shows an error, but paste no error message, output or code |
| `gen/multiple-tasks` | One prompt asks for 3 or more separate changes (`info`) |
| `gen/test-runner` | You name a test runner other than the one the project uses: Vitest, Jest, Mocha or Jasmine/Karma from `package.json`, RSpec or Minitest from the `Gemfile` |

Every rule runs in every repo, whatever the language or framework. `gen/test-runner` only compares runners from the same ecosystem, and stays quiet when askright can't find a runner. Prompts that move away from the other runner toward the project's own are not flagged, since naming the other runner is the point: "remove jest", "replace jest with vitest", "switch from `jest` to `vitest`", "convert the jest specs in `a.test.ts` to vitest", "use vitest instead of jest". Moves the other way ("replace vitest with jest", "switch to jest") and other mentions ("jest tests with vitest mocks", "refactor `cart.ts` and write jest tests") are flagged.

askright 0.3.1 and earlier had Angular-only `ng/*` rules. They were removed; opening an older repo database drops their findings and their AGENTS.md suggestions you hadn't decided yet.

## How prompts are scored

Each prompt gets a score; higher means more worth improving, and 0 means nothing to improve. It adds:

- 2 for each follow-up correction
- 2 for each time you stopped the agent: pressing Esc, or rejecting one of its actions. Read from Claude Code, Codex and Copilot CLI logs; Grok Build doesn't record stops
- 1 for each `warn` finding (`info` findings don't count)
- 2 if the prompt was retried (corrected or stopped) or got no reply

The outcome can refute a finding. A prompt the agent answered with no correction and no stop went fine, so findings that only judged the prompt's shape (`gen/vague-request`, `gen/no-target`, `gen/no-acceptance`, `gen/fix-without-error`, `gen/multiple-tasks`) stop counting toward its score; a real mismatch like `gen/test-runner` still counts.

Retries the agent caused don't count against you. When Claude Code logs an API error, askright records it on the prompt (reports show "N agent errors (not the prompt's fault)") instead of blaming the prompt. Right after such an error, resending the prompt — or the correction the error interrupted — and bare failure complaints ("still failing", "same error", "try again") are retries, not follow-up corrections. A message that revises the task ("no, use signals for the list") still counts as a correction, even right after an error. A session abandoned on such an error scores 0, shape findings included, as long as you corrected and stopped the agent nowhere along the way — a correction or stop keeps its normal score, and only a content mismatch like `gen/test-runner` counts even then. Other agents' logs don't mark these errors, so there askright can't tell yet.

Prompts imported before stops were counted show none until you run `askright scan --rebuild`; the same rebuild fills in session positions and agent errors for older prompts.
