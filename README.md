# Night Watch: real-time fraud rule engine (Byte City, Mission 01)

An HTTP service that plays a bank's fraud desk. The grader streams the events of many simulated nights to
`POST /decide`. For every event the service puts the night back in order, keeps the bank's state (balances,
holds, freezes, history), turns the desk's spoken-English rules into exact rules, evaluates them, and answers
synchronously with the one correct response.

- `GET /health` -> `200 {"status":"ok"}`
- `POST /decide` -> one event in, one decision out (spec: `problem_set/Night_Watch_Problem_Statement.pdf`,
  rule language: `problem_set/Night_Watch_Rule_Language.pdf`)

## Technology stack

| Component | Choice |
|---|---|
| Runtime | Node.js 22 LTS in the container (developed on 24), CommonJS output |
| Language | TypeScript 7 (strict) |
| HTTP | Fastify 5 |
| Tests | Vitest 5 (+ Fastify `inject`) |
| State | In memory, one process |
| Container | Docker (multi-stage, non-root) |

No database and no queue. Rules are compiled by a deterministic parser (microseconds). Only rule wording the
parser classifies as `unsupported_syntax` may be sent to OpenAI (see "Hybrid rule compiler"); every transaction
decision is made by the deterministic evaluator and no model call ever happens while a transaction is evaluated.
Request validation is hand written (not Zod) because the grader scores the exact error code and the
MISSING_FIELD / INVALID_FIELD / UNKNOWN_* split.

## Architecture

```
POST /decide
  -> validate (stateless)            400 MALFORMED_JSON / MISSING_FIELD / INVALID_FIELD / UNKNOWN_TYPE
  -> session + account lookup        400 UNKNOWN_SESSION / UNKNOWN_ACCOUNT
  -> idempotency                     replay stored response | 409 PAYLOAD_MISMATCH | 409 STALE_SEQ
  -> per-session reorder buffer      wait for seq == next, give up after gap_timeout_ms
  -> process in seq order (sync)     SESSION_START / RULES_UPDATE -> compile
                                     money in  -> credit, APPROVE ["NONE"]
                                     money out -> frozen? funds? rules -> hold capacity -> freeze -> ledger
                                     verdict   -> release / capture holds, mark fraud payees
                                     other     -> ACK + history
  -> store response under its seq, resolve every waiting request
```

| Module | Responsibility |
|---|---|
| `src/app.ts`, `src/server.ts` | Fastify routes, tolerant JSON parsing, error mapping |
| `src/validate.ts` | Request validation and the 400 error codes |
| `src/engine.ts` | Sessions, ordering buffer, gap timer, idempotency, ledger, decision pipeline (Problem Statement §10) |
| `src/features.ts` | The 49 keyword-table features and the built-in facts, table driven |
| `src/evaluator.ts` | Rule evaluation: operators, strict typing, missing facts, priority, stop, defaults |
| `src/compiler.ts` | English rule text -> compiled rule (Rule Language §1) |
| `src/time.ts` | Strict `+06:00` timestamps, Dhaka hour / calendar day |

## Event processing

- **Order.** Events are processed strictly in `seq` order, one session at a time. Processing is synchronous
  inside a session, so a rush of 30 requests on one account can never double-spend. Different sessions are
  independent. `received_at` is never used; every window and "minutes since" uses `ts`.
- **Gap timeout.** If the next seq is missing while later events wait, the wait is `config.gap_timeout_ms`.
  Then that seq is given up and processing continues. A late copy of a given-up seq gets `409 STALE_SEQ`.
  Every wait is capped at 6 s so each answer stays inside the 8 s limit.
- **Duplicates.** The same seq with the same payload replays the stored response byte for byte (even after a
  rules change). `received_at` is ignored when comparing payloads (a re-delivery arrives later). A different
  payload gets `409 PAYLOAD_MISMATCH`. A duplicate that arrives while the first is still buffered shares its answer.
- **Invalid events** (400) change nothing and do not take their seq's turn.
- **History** for features is every processed, valid, non-duplicate event in seq order, whatever decision it
  got, whichever ruleset was live. A rule introduced by a `RULES_UPDATE` therefore sees the whole night.

## Rule engine

Rule texts are compiled when `SESSION_START` / `RULES_UPDATE` is processed:

1. Quoted strings, parentheticals, lists of event kinds and comparator phrases are masked into atoms.
2. The outcome is extracted: decision (`approve/hold/decline`), reason, `freeze`, `stop`.
3. The condition skeleton is parsed: `both…and`, `either…or`, `all of these:`, `any one of these:`,
   `N things:`, `it is not the case that`, flat `and`/`or` lists.
4. Every leaf is mapped to a keyword of the table by concept matching (metric, event kinds, window, "including
   this one"), including the irregular feature names (`f.out_cnt_60m`, `f.failed_25m`, `f.card_cnt_5m`, …).
   Windows the table does not define, and quantities it does not know, read as missing, as the spec requires.

Evaluation follows Rule Language §1.4 exactly: strict JSON types (booleans are not numbers), any leaf on a
missing/null/mistyped fact is false (including `neq` / `not_in`; only an enclosing `not` flips it), `all([])`
is true, `any([])` is false, rules run by `(priority, id)` in code-point order, disabled rules are skipped, a
stop rule that matches ends evaluation. `facts` echoes every table fact read by an enabled rule (never
`event.*`), `null` when missing.

A rule that cannot be translated fails the whole ruleset: `422 {"error":"COMPILATION_FAILED"}` (Rule Language §1.8).
See "Implementation assumptions" below for what counts as a failure.

## Implementation assumptions

Official requirements (problem statement and Rule Language) are implemented as written. The points below are **not
defined by the documents**; they are my choices and may change if the organisers clarify.

1. **Several matching rules: maximum severity.** Rules run in `(priority, id)` order and every match is recorded in
   `matched_rules`; a matching stop rule ends evaluation. The final decision is the most severe matched decision
   (DECLINE > HOLD > APPROVE). Documents say only "reason_codes: from the matched rules, order matters" and "final
   decision is DECLINE and any matched DECLINE rule has freeze"; they never define the combination.
2. **Reason codes: all matched rules.** `reason_codes` lists the reasons of every matched rule in evaluation order,
   de-duplicated; `NONE` is dropped when another reason is present and is the only code when nothing else is
   (problem statement: `["NONE"]` when there is nothing to report). FREEZE applies only when the final decision is
   DECLINE and a matched DECLINE rule has `freeze` (problem statement §10.2 step 6).
   `NW_COMBINE=first` (opt-in, never the default) takes only the first matched rule, for controlled comparison.
3. **`received_at` is ignored in duplicate comparison.** "Same seq, same payload" does not say whether the delivery
   timestamp counts, and it differs per delivery. A changed business field still gives `409 PAYLOAD_MISMATCH`.
4. **Gap handling.** The configured `gap_timeout_ms` is applied once per missing seq, and a single wait or a run of
   waits is capped at 6 s in total so that every answer stays inside the 8 s limit. The cap is my choice.
5. **Compile failure versus undefined quantity.** A rule fails (422) when it has no readable decision, reason,
   stop/continue statement or condition, when a part of the condition cannot be read at all, or when its logical
   structure is malformed (the desk always states decision, reason and stop/continue, Rule Language §1.7). A
   condition that is clearly a comparison about a quantity or window the keyword table does not define (for example
   "risk score is 80 or more", or a 15-minute failed-login window) is **not** a failure: it compiles to an
   undefined fact that reads as missing (Rule Language §1.6 item 5). An undefined quantity is never mapped onto a
   known fact. Where a real quantity is worded in a way the compiler does not recognise, it is indistinguishable
   from an undefined one; that residual risk is covered by the round-trip tests, not eliminated.
6. **Session initialisation after a failed `SESSION_START`.** Follows Rule Language §1.8: 422, the seq is consumed,
   the night exists with its config and accounts, and events reaching the engine get the ruleset's default. A failed
   `RULES_UPDATE` leaves the previous ruleset active and also consumes its seq. Both replay the same 422 on a
   duplicate. A partially compiled ruleset is never installed.

## Project structure

```
src/        app, server, engine, validate, features, evaluator, compiler, time, types
test/       fixture replay (Night 0), engine scenarios, compiler cases, wording variants,
            desk-speaker round trip, 422 / duplicate / gap-timeout regression tests
scripts/    replay.ts (Night 0 against a URL), load.ts (concurrent bursts)
problem_set/  the released Night 0 files and PDFs
Dockerfile  multi-stage production image
```

## Installation and development

```bash
npm ci
npm run dev          # tsx watch, http://localhost:8080
npm run typecheck
npm test             # Vitest: Night 0 replay + engine + compiler
npm run build && npm start
npm run replay -- http://localhost:8080   # replay Night 0 against any base URL (also the deployed one)
npm run load                              # shuffled 30-request bursts on several concurrent nights
```

### Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `8080` | Listen port (hosts such as Render/Railway/Fly set it) |
| `HOST` | `0.0.0.0` | Bind address |
| `NW_COMBINE` | `severity` | `severity` (default) or `first` (opt-in): how several matched rules combine; see assumptions |
| `OPENAI_API_KEY` | unset | Key for the rule-wording translator; read from `.env.local` / `.env` (git- and docker-ignored) or the environment. Unset: parser only |
| `OPENAI_MODEL` | unset | Model for the translator (required together with the key; no default) |
| `OPENAI_REASONING_EFFORT` | `medium` | `none`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max`; an invalid value turns the model path off |
| `OPENAI_TIMEOUT_MS` | `6000` | Per-call cap; the remaining /decide budget (7.5 s from the oldest waiting request) can only lower it |
| `NW_LOG` | unset | `1` enables Fastify request logging |
| `NW_DEBUG` | unset | Set to print compiler warnings about undefined quantities |

## API

`GET /health` -> `200 {"status":"ok"}`.

`POST /decide` takes one event (envelope `session_id, seq, type, ts, received_at` plus the fields of its type).

```json
{ "session_id": "S-014", "seq": 6, "type": "TRANSFER",
  "ts": "2026-12-10T23:20:00+06:00", "received_at": "2026-12-10T23:20:03+06:00",
  "customer": { "id": "C-113", "segment": "SALARIED", "age_band": "26-35", "account_age_days": 1460,
                "last_active_days": 1, "avg_monthly_out": 30000, "home_geo": "Rajshahi" },
  "account_id": "A-113", "amount": 15000, "rail": "NPSB", "device_id": "D-ff02", "geo": "Dhaka",
  "counterparty": { "account_id": "X-771", "bank": "Eastern Bank", "name": "Rakib Traders", "first_seen": null } }
```

```json
{ "decision": "HOLD", "reason_codes": ["ACCOUNT_TAKEOVER"], "matched_rules": ["R-ATO-03"], "actions": [],
  "balance_after": 65000,
  "facts": { "f.mins_since_sim_swap": 15, "counterparty.is_new": true, "f.out_count_10m": 0, "f.failed_logins_45m": 2 },
  "explanation": "HOLD by R-ATO-03 (ACCOUNT_TAKEOVER); facts: …" }
```

Non-money events answer `{"decision":"ACK","reason_codes":["NONE"],"matched_rules":[],"actions":[]}`.
Errors are `{"error": CODE}` with 400 (`MALFORMED_JSON`, `MISSING_FIELD`, `INVALID_FIELD`, `UNKNOWN_TYPE`,
`UNKNOWN_SESSION`, `UNKNOWN_ACCOUNT`), 409 (`PAYLOAD_MISMATCH`, `STALE_SEQ`) or 422 (`COMPILATION_FAILED`, not
produced in practice, see above).

## Deployment

The service keeps all sessions in memory, so it must run as **one instance, one process, always on** (no
autoscaling, no free tier that sleeps, no restarts during the evaluation window).

```bash
docker build -t night-watch .
docker run -p 8080:8080 night-watch
curl http://localhost:8080/health
```

or without Docker: `npm ci && npm run build && PORT=8080 node dist/server.js`.

On Render / Railway / Fly.io: create a web service from this repository using the `Dockerfile` (or build
command `npm ci && npm run build`, start command `node dist/server.js`), keep exactly one instance, disable
auto-stop/sleep, and use the platform's HTTPS URL as the base URL. Do not redeploy after the submission deadline.

## AI tools disclosure

- Claude Code (Anthropic Claude Sonnet 5.5) was used as a coding assistant to design and write this code and
  its tests during the round. No pre-written project code was used.

## Dependencies and credits

- [Fastify](https://fastify.dev) (HTTP server), [TypeScript](https://www.typescriptlang.org),
  [Vitest](https://vitest.dev), [tsx](https://github.com/privatenumber/tsx), `@types/node`. All MIT licensed.
- Problem statement, rule language and Night 0 fixture: RUET CSE Fest 2K27 Byte City organisers.

## Hybrid rule compiler

`classifyText` (src/compiler.ts) returns one of: `ok`, `undefined_quantity` (compiled to a missing fact, never sent
to a model), `unsupported_syntax` (outcome read, condition wording not understood) or `malformed` (no decision /
reason / stop statement; fails at once). Only `unsupported_syntax` rules are sent to OpenAI (Responses API, strict
Structured Outputs, `maxRetries: 0`, `store: false`), with the static rule-language documentation and the rule text
only. The reply is validated locally (facts and operators from the one registry in `src/features.ts` plus the
event-field allowlist in `src/llm/facts.ts`, no `undefined.*`, literals must appear in the text, nesting <= 5) and its
decision / reason / freeze / stop must equal the deterministic extraction, otherwise the whole ruleset fails with
`422 COMPILATION_FAILED`. A ruleset is compiled atomically. Successful results are cached by
`sha256(model + prompt version + normalised text)`; failures are never cached.

A SESSION_START / RULES_UPDATE waiting for the model keeps its seq slot reserved (never treated as missing, never
skipped); later events wait behind it and no ruleset is activated half-compiled. The gap timer runs concurrently with
the compile. Optional live check with your own key: `npm run test:live`.
