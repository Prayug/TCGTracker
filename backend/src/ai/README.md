# AI layer

Every figure, date, id and probability a reader sees is computed by code. A model may only
choose which evidence to cite and word it; its sentences are checked before display, and
whenever a model is not configured, not allowed, not answering or not believable, the same
evidence is written up deterministically. Tests run against `testing/fakeProvider.ts`; no
test opens a socket.

## Inventory of entry points

| Entry point                                                                                                                                                                                                | Data actually supplied                                                                                                                                                                                        | Output                                                                                                                                                                                                                                | Deadline, cache, budget                                                                                                                                                                                                    | Without a key                                                                                        |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Prediction explanation: `GET /api/market-insights/card/:id/explanation` and `GET /api/slab-insights/card/:id/explanation`, through `services/aiExplanationService.ts` and `tasks/predictionExplanation.ts` | The prediction row (rating, confidence, risk, 7/30/90-day central estimates, price), set age, and up to 4 stored outside items whose titles are sanitised; injection-like titles are withheld from the prompt | `AiResult`, schema `prediction_explanation.v1`. The routes store and return `text`; model-worded text starts with `[AI checked] `                                                                                                     | 8 s deadline; cached by input version in memory and `ai_output_cache` (7 days, rejected answers 15 min); 20 calls an hour per account (public scope when signed out), 300 overall; breaker opens for 60 s after 3 failures | Deterministic copy from the same evidence (`mode: 'deterministic'`, `fallbackReason: 'no_provider'`) |
| Why did this move: `tasks/whyMoved.ts` (`explainMove`)                                                                                                                                                     | Two dated prices in cents, optional observation count, set median, listing counts, dated outside events                                                                                                       | `WhyMovedResult`, schema `why_moved.v1`: verdict `measured_driver`, `contemporaneous_only` or `unknown`, with separate driver and contemporaneous lists                                                                               | Same runtime                                                                                                                                                                                                               | Deterministic. Library only: no route calls it yet                                                   |
| Binder planner prompt ("binder translation", which used to send the prompt to Groq): `services/binderPlannerService.ts`, `planner/parser.ts`                                                               | The typed prompt, the local catalog, the account's lots                                                                                                                                                       | Validated constraints and a page plan                                                                                                                                                                                                 | Local                                                                                                                                                                                                                      | No model involved                                                                                    |
| Buy thesis copy: `services/buyThesis/reasoning.ts`                                                                                                                                                         | Buy-thesis signals and scores                                                                                                                                                                                 | Fixed collector copy per category                                                                                                                                                                                                     | Local                                                                                                                                                                                                                      | No model involved                                                                                    |
| Outside signals: `services/scrapers/*`, `services/externalSignalService.ts`                                                                                                                                | Public news, Reddit, YouTube and set-calendar pages                                                                                                                                                           | Stories in `external_market_signals`, sources in `external_signal_sources`: syndicated copies folded, copied or repeated chatter flagged, source dates and disagreement kept, each story tied to a card, character, set or the market | 10 s per fetch; scheduled jobs are off in isolated mode                                                                                                                                                                    | No model involved. The text is untrusted input to the tasks above                                    |
| Local LLM grader: `card-scanner-backend` `/api/grade-card-llm`, `ollama_grader.py`                                                                                                                         | Card photos, sent to an Ollama model on the same machine                                                                                                                                                      | Experimental grade; never changes the photo grade                                                                                                                                                                                     | Off unless `SCANNER_ENABLE_LLM=1`; no request deadline                                                                                                                                                                     | Answers "not ready" and points to `/api/grade-card`                                                  |
| Photo identification and grading: `card-scanner-backend`                                                                                                                                                   | Photos                                                                                                                                                                                                        | Match and grade reports                                                                                                                                                                                                               | Local vision models                                                                                                                                                                                                        | Not a language model; no provider                                                                    |

The only outbound model call is `createGroqProvider` in `provider.ts`, used when `GROQ_API_KEY`
is set (isolated mode blanks it).

## How a task runs

`runner.ts` `runAiTask(spec, runtime, { userId, consent })`:

1. The task (`tasks/*`) turns inputs into `EvidenceItem`s with stable ids and typed facts
   (`facts.ts`: integer cents, rounded percents, ISO dates; unknown inputs give no fact,
   never a zero) and a deterministic writer.
2. Scope: evidence marked `private` (built from one account's collection) needs the account
   and is cached under it; public evidence is cached for everyone.
3. Privacy (`privacy.ts`): private items reach a provider only when `consent.evidenceIds`
   names them; account ids, images and base64 payloads never do. Suspicious outside text
   (`untrusted.ts`) never enters a prompt, and emails, phone numbers, handles and links in
   the rest are redacted.
4. Breaker, then the account's rate budget (`budget.ts`), then the provider under a deadline.
5. Validation (`validate.ts`, `claimCheck.ts`): strict JSON in the versioned shape, the same
   subject id, then each sentence: cited ids must be ones it was shown; every amount,
   percent, date, count, multiple, card id and variant must match a cited fact at no more
   precision than the fact has; directions must agree with the figure they describe;
   comparisons need a computed ratio; future talk needs a
   forecast item, likelihood words a probability, causal wording a `basis` or
   `proved_driver` item that no other source contradicts. Spelled-out figures, non-ASCII
   digits, hidden characters, bare web addresses, invented attributions ("analysts say")
   and pressure to buy now are withheld. Withheld sentences are counted
   (`withheld[].codes`), never shown.
6. Nothing usable left, or any failure above: the deterministic writer's copy, which passes
   the same checks (copy that fails them throws `NoCheckableCopyError` rather than showing a
   blank).

Results are `AiResult` (`types.ts`): `text`, `claims` with their evidence ids, the cited
evidence in a browser-safe shape, `withheld`, code-written `notes`, `mode`,
`fallbackReason`, `inputVersion`. Bump a task's `schemaVersion` or `promptVersion`, or
`VALIDATOR_VERSION` in `runner.ts`, when behaviour changes; each is part of the cache key.
`ai_run_log` records counts, codes and versions only: no prompt, output or evidence.

## Golden evaluations

```
cd backend && npx jest --maxWorkers=2 src/ai src/services/scrapers src/services/__tests__/externalSignalService.test.ts
```

`__tests__/golden.test.ts` and `__tests__/adversarial.test.ts` script the fake provider with
fabricated card and evidence ids, swapped variants, false precision, bad arithmetic,
irrelevant citations, malformed JSON, contradictory evidence, prompt injection inside a
listing, empty output and downtime. `__tests__/runtime.test.ts` covers privacy, cache
isolation, budgets and the breaker; `__tests__/whyMoved.test.ts` the driver and "we don't
know" rules.
