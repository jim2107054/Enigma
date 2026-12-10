# Night Watch — Real-Time Fraud Rule Engine

**RUET CSE Fest 2K27 · Byte City AI Hackathon — Mission 01 (Online Preliminary)**  
**Team:** Enigma

Night Watch is a real-time, deterministic HTTP fraud rule engine built for Byte City Bank. The grader streams events from multiple concurrent simulated banking nights to `POST /decide`. For every incoming event, the service restores strict `seq` order, maintains isolated per-session state (balances, open holds, freezes, and event history), compiles live spoken-English fraud rules into exact executable ASTs, evaluates them with strict JSON-type semantics, and responds synchronously within the 8-second budget.

- **Live Deployment:** `https://enigma.algo-oasis.com`
- **Status Endpoint:** `GET /` → `200 "Enigma , Server is running"`
- **Health Endpoint:** `GET /health` → `200 {"status":"ok"}`
- **Decision Endpoint:** `POST /decide` → synchronous JSON decision or error response
- **Specifications:** `problem_set/Night_Watch_Problem_Statement.pdf`, `problem_set/Night_Watch_Rule_Language.pdf`, `Byte-City-Rulebook.pdf`

![Night Watch System Overview](diagrams/overview.png)

---

## Table of Contents

1. [Architecture & Request Flow](#architecture--request-flow)
2. [Event Ordering, Concurrency & Idempotency](#event-ordering-concurrency--idempotency)
3. [Hybrid Rule Compiler](#hybrid-rule-compiler)
4. [Decision Pipeline, Ledger & Analyst Verdicts](#decision-pipeline-ledger--analyst-verdicts)
5. [API Contract & Error Codes](#api-contract--error-codes)
6. [Implementation Assumptions](#implementation-assumptions)
7. [Technology Stack & Project Structure](#technology-stack--project-structure)
8. [Setup, Run & Deployment](#setup-run--deployment)
9. [Testing & Verification](#testing--verification)
10. [AI Tools & Models Disclosure](#ai-tools--models-disclosure)
11. [Dependencies & Credits](#dependencies--credits)

---

## Architecture & Request Flow

Night Watch runs as a **single-process, in-memory** Node.js + Fastify 5 service with zero external database or queue overhead. Sessions are completely isolated by `session_id`, and all state mutations for a session execute strictly sequentially in `seq` order—making race conditions and double-spends impossible by construction.

![System Architecture](diagrams/architecture.png)

### End-to-End Request Lifecycle

![End-to-End Sequence](diagrams/end_to_end_sequence.png)

### Module Map

| Module | Responsibility |
|---|---|
| `src/server.ts`, `src/app.ts` | Fastify HTTP server, tolerant JSON parser (`400 MALFORMED_JSON`), `/`, `/health`, `/decide`, idle session cleanup |
| `src/config.ts` | Loads `.env.local` / `.env` and initializes the hybrid rule compiler from environment variables |
| `src/validate.ts` | Hand-written stateless request validation enforcing exact `400` error code priority (`MISSING_FIELD` / `INVALID_FIELD` / `UNKNOWN_TYPE`) |
| `src/engine.ts` | Per-session state, reorder buffer, gap timer, SHA-256 idempotency, ledger, holds, freezes, verdicts, and decision pipeline (§10) |
| `src/features.ts` | Table-driven implementation of all **49 keyword-table features** and **8 built-in facts** |
| `src/evaluator.ts` | Strict-typed operator evaluator (`eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `in`, `not_in`, `contains_any`, `is_missing`), priority/tie-break ordering, `stop`, and `facts` output |
| `src/compiler.ts` | Deterministic spoken-English parser and rule classifier (`ok` / `undefined_quantity` / `unsupported_syntax` / `malformed`) |
| `src/compile-service.ts` | Atomic ruleset compilation orchestrator, deterministic-first routing, SHA-256 caching, and 8s request-budget enforcement |
| `src/llm/*` | Optional OpenAI fallback (`openai-client.ts`, `prompt.ts`, `schema.ts`, `facts.ts`, `grounding.ts`, `validate-output.ts`) |
| `src/time.ts` | Strict `YYYY-MM-DDTHH:MM:SS+06:00` validation and Asia/Dhaka hour/day bucket math |
| `src/types.ts` | Core domain, compiled AST, and HTTP response types |

---

## Event Ordering, Concurrency & Idempotency

Mobile network congestion in Byte City causes events to arrive out of order, duplicated, concurrently in bursts (up to ~30 requests), or dropped altogether.

![Event Ordering Flow](diagrams/event_ordering_flow.png)

- **Strict `seq` ordering:** Events are buffered per `session_id` and drained strictly at `seq == nextSeq`. `received_at` is never used for ordering or time windows; all windows and "minutes since" calculations use `ts`.
- **Gap timeout & stale copies:** When higher sequence numbers are buffered, a session waits `config.gap_timeout_ms` (1500 ms) for the missing range, then advances to the earliest buffered event. A late copy of any skipped event returns `409 STALE_SEQ`. The one-timer-per-range interpretation is an implementation policy.
- **Idempotency:** Every processed `seq` stores its canonical SHA-256 payload hash (excluding `received_at`) and exact HTTP response. Duplicates replay the exact first response byte-for-byte—even after a mid-night `RULES_UPDATE`. Different payloads for the same `seq` return `409 PAYLOAD_MISMATCH`. Duplicates arriving while buffered share the pending promise.
- **Invalid events (`400`):** Rejected without mutating ledger or history state or consuming a `seq` slot. Unknown fields are dropped before replay comparison and rule evaluation.

### Out-of-Order & Routing Behavior

![Out-of-Order Example](diagrams/out_of_order_example.png)

![Event Routing](diagrams/event_routing.png)

---

## Hybrid Rule Compiler

Rules arrive as spoken English in `SESSION_START` and as full replacements in `RULES_UPDATE`. Night Watch uses a **deterministic-first hybrid compiler**. The model can translate unusual phrasing when the parser cannot resolve it, and its output is validated before use.

![Hybrid Rule Compiler](diagrams/rule_compiler.png)

1. **Deterministic classification (`classifyText`):** Every rule is classified into one of four outcomes:
   - `ok` — parsed deterministically in microseconds via masking, outcome extraction, boolean AST parsing (`all`, `any`, `not`, `both…and`, `either…or`, `N things:`), and concept-based keyword-table matching.
   - `undefined_quantity` — clearly references a metric or window not in the keyword table; compiled to a missing fact per Rule Language §1.6 item 5.
   - `unsupported_syntax` — outcome is valid, but condition phrasing is outside deterministic templates; routed to the OpenAI fallback if configured.
   - `malformed` — missing decision, reason, or stop/continue clause; fails immediately with `422 COMPILATION_FAILED`.
2. **Grounded OpenAI fallback (`src/llm/`):**
   - Uses the OpenAI Responses API with strict JSON Schema Structured Outputs (`maxRetries: 0`, `store: false`), sending only the static rule-language spec and the rule text.
   - Every model output is validated deterministically against the single fact registry (`src/features.ts` + `src/llm/facts.ts`), literal grounding checks (`src/llm/grounding.ts` — every literal/threshold must appear in the rule text), max nesting ≤ 5, and exact agreement with the deterministic outcome extractor (`decision`, `reason`, `freeze`, `stop`).
   - A required translation failure returns `422 COMPILATION_FAILED` atomically, leaving the old ruleset intact on `RULES_UPDATE` or using the start event's default on `SESSION_START`. Model translations use the reserved missing-fact keyword for an undefined quantity inside an otherwise valid rule.
   - Valid translations are cached by `sha256(model + promptVersion + normalizedText)`; failures are never cached.
   - Pending async compiles reserve their `seq` slot so subsequent events wait in order and never evaluate against stale rules.
   - Every transaction decision is evaluated **100% deterministically**—no model call ever occurs during transaction evaluation.

---

## Decision Pipeline, Ledger & Analyst Verdicts

### Rule Evaluation & Feature Computation

![Fraud Pipeline — Rule Evaluation](diagrams/fraud_pipeline_rule_evaluation.png)

- **History:** Every valid, non-duplicate, processed event in `seq` order (regardless of its decision or active ruleset). A newly introduced rule after `RULES_UPDATE` immediately sees the entire night's history.
- **Window boundaries:** Inclusive on both ends (`[t - W, t]` using `ts`), whole minutes rounded down, and exact per-feature inclusion semantics (`include_current` for `f.agents_90m`, `f.card_max_120m`, `f.cp_senders_30m`, `f.out_sum_30m_inc`, `f.senders_15m`, `f.senders_to_cp_60m`).
- **Strict typing:** Booleans are never numbers (`true != 1`), strings compare case-sensitively without trimming (except `contains_any`, which applies Unicode NFC + lowercasing), and any leaf on a missing/null/mistyped fact evaluates to `false` (including `neq` and `not_in`; only `is_missing` or an enclosing `not` yields `true`).
- **`facts` output:** Echoes every keyword-table fact read by any enabled rule (excluding `event.*` and undefined names), using `null` for missing values.

### Final Decision, Hold Capacity & Freeze

![Fraud Pipeline — Final Decision](diagrams/fraud_pipeline_final_decision.png)

1. **Money-in** (`SALARY_CREDIT`, `REMITTANCE_IN`): Always credited (even into frozen accounts), returns `APPROVE` with `["NONE"]`, skips rules.
2. **Frozen account:** `DECLINE` with `["ACCOUNT_FROZEN"]`, `matched_rules: []`.
3. **Insufficient funds** (`available < amount`): `DECLINE` with `["INSUFFICIENT_FUNDS"]`, `matched_rules: []`.
4. **Rule engine:** Evaluates enabled rules in `(priority, id)` ascending code-point order, halting on a matching `stop: true` rule.
5. **Hold capacity:** Counted per Asia/Dhaka clock hour (`+06:00`) of the held event's `ts`. If capacity is exhausted, `HOLD` becomes `APPROVE` with `reason_codes: ["HOLD_CAPACITY_EXCEEDED"]` while preserving `matched_rules`. Resolving a hold never frees capacity.
6. **Freeze:** If the final decision is `DECLINE` and any matched `DECLINE` rule has `freeze: true`, emits `{"type":"FREEZE","account_id":...}` and freezes the account for the rest of the night.
7. **Ledger update:** `APPROVE` debits the sender (and immediately credits the receiver on `INTERNAL` transfers); `HOLD` reserves the amount (lowering available balance); `DECLINE` leaves balances unchanged.

### Hold Lifecycle & Analyst Verdicts

![Hold & Analyst Verdict](diagrams/hold_analyst_verdict.png)

- `ANALYST_VERDICT` references an earlier event via `ref_seq` and always returns plain `ACK`.
- On an **open `HOLD`**: `FRAUD` releases the reserved amount back to the sender; `LEGIT` captures the debit permanently (and credits the receiving `A-` account on `INTERNAL` transfers).
- On any `TRANSFER` with a `FRAUD` verdict (regardless of our original decision), `counterparty.account_id` is added to the session's confirmed fraud payees so `counterparty.confirmed_fraud` is `true` for all subsequent transfers to that payee.

---

## API Contract & Error Codes

### Endpoints

| Method | Path | Response |
|---|---|---|
| `GET` | `/` | `200` `"Enigma , Server is running"` |
| `GET` | `/health` | `200` `{"status":"ok"}` |
| `POST` | `/decide` | `200` decision JSON, or `400` / `409` / `422` `{"error":"<CODE>"}` |

### Example Request (`POST /decide`)

```json
{
  "session_id": "S-014",
  "seq": 6,
  "type": "TRANSFER",
  "ts": "2026-12-10T23:20:00+06:00",
  "received_at": "2026-12-10T23:20:03+06:00",
  "customer": {
    "id": "C-113",
    "segment": "SALARIED",
    "age_band": "26-35",
    "account_age_days": 1460,
    "last_active_days": 1,
    "avg_monthly_out": 30000,
    "home_geo": "Rajshahi"
  },
  "account_id": "A-113",
  "amount": 15000,
  "rail": "NPSB",
  "device_id": "D-ff02",
  "geo": "Dhaka",
  "counterparty": {
    "account_id": "X-771",
    "bank": "Eastern Bank",
    "name": "Rakib Traders",
    "first_seen": null
  },
  "memo": "invest bonus"
}
```

### Example Response (`200 OK`)

```json
{
  "decision": "HOLD",
  "reason_codes": ["ACCOUNT_TAKEOVER"],
  "matched_rules": ["R-ATO-03"],
  "actions": [],
  "balance_after": 65000,
  "facts": {
    "f.mins_since_sim_swap": 15,
    "counterparty.is_new": true,
    "f.out_count_10m": 0,
    "f.failed_logins_45m": 2
  },
  "explanation": "HOLD by R-ATO-03 (ACCOUNT_TAKEOVER); facts: f.mins_since_sim_swap=15, counterparty.is_new=true, f.out_count_10m=0, f.failed_logins_45m=2."
}
```

- **Non-money events:** `{"decision":"ACK","reason_codes":["NONE"],"matched_rules":[],"actions":[]}`
- **Error responses:**
  - `400`: `MALFORMED_JSON`, `MISSING_FIELD`, `INVALID_FIELD`, `UNKNOWN_TYPE`, `UNKNOWN_SESSION`, `UNKNOWN_ACCOUNT`
  - `409`: `PAYLOAD_MISMATCH`, `STALE_SEQ`
  - `422`: `COMPILATION_FAILED` (only on `SESSION_START` / `RULES_UPDATE`; consumes `seq` and replays on duplicate)

---

## Implementation Assumptions

All explicitly specified behaviors from the Problem Statement and Rule Language are implemented verbatim. For areas where the documents are silent, we made the following documented choices:

1. **Multiple non-stop matching rules (`NW_COMBINE=severity`, default):** The final decision is the most severe matched decision (`DECLINE > HOLD > APPROVE`). `reason_codes` collects the reasons of all matched rules in evaluation order (de-duplicated, dropping `NONE` when a fraud reason exists). `FREEZE` applies only when the final decision is `DECLINE` and at least one matched `DECLINE` rule sets `freeze: true`. (`NW_COMBINE=first` is available as an opt-in switch.)
2. **Duplicate comparison excludes `received_at`:** Re-deliveries arrive at a later network time, so `received_at` is excluded from the canonical payload hash while all business fields are hashed strictly.
3. **Gap wait cap:** Each missing `seq` waits `config.gap_timeout_ms` (1500 ms), capped at 6 s total per waiting request so no response ever breaches the 8 s HTTP timeout.
4. **Compile failure vs. undefined quantity:** Missing outcome/condition structure fails with `422 COMPILATION_FAILED` atomically; comparisons over quantities or windows absent from the keyword table compile cleanly to missing facts (Rule Language §1.6 item 5).

---

## Technology Stack & Project Structure

| Component | Choice |
|---|---|
| **Runtime** | Node.js 22 LTS (Docker) / Node >= 20, CommonJS output |
| **Language** | TypeScript 7 (strict mode) |
| **HTTP Framework** | Fastify 5 |
| **LLM Fallback SDK** | OpenAI Node SDK (`openai` v7, Responses API with Structured Outputs) |
| **Testing** | Vitest 5 (+ Fastify `inject`), Postman Collection (358 requests / 2,338 assertions) |
| **State** | In-memory per-session maps, single process |
| **Container** | Multi-stage Alpine `Dockerfile` (non-root `node` user, built-in `HEALTHCHECK`) |

```text
├── src/
│   ├── server.ts, app.ts, config.ts     # HTTP entry point, routes, env loader
│   ├── validate.ts, time.ts, types.ts   # Stateless validation, +06:00 time math, types
│   ├── engine.ts                        # Sessions, reorder buffer, ledger, pipeline
│   ├── features.ts, evaluator.ts        # 49 features, 8 built-ins, strict rule evaluator
│   ├── compiler.ts, compile-service.ts  # Deterministic compiler & hybrid orchestrator
│   └── llm/                             # OpenAI client, prompt, JSON schema, grounding & validator
├── test/                                # 14 Vitest suites (431 automated tests + 2 live LLM tests)
├── postman/                             # Complete Postman collections (local + production) & guide
├── scripts/                             # replay.ts (Night 0 replay), load.ts (concurrent burst test)
├── diagrams/                            # System architecture & pipeline diagrams
├── problem_set/                         # Official Problem Statement, Rule Language & Night 0 fixture
└── Dockerfile                           # Production multi-stage container image
```

---

## Setup, Run & Deployment

### 1. Local Development

```bash
npm ci
cp .env.example .env.local   # Optional: set OPENAI_API_KEY and OPENAI_MODEL for LLM fallback
npm run dev                  # Starts watch server at http://localhost:8080
```

### 2. Production Build & Start

```bash
npm ci
npm run build                # Compiles TypeScript -> dist/
npm start                    # Runs node dist/server.js on PORT (default 8080)
```

### 3. Docker Deployment

> **Important:** Because session state is kept in memory, always deploy as **1 instance, 1 process, always on** (disable auto-sleep and horizontal autoscaling).

```bash
docker build -t night-watch .
docker run -p 8080:8080 \
  -e OPENAI_API_KEY=... \
  -e OPENAI_MODEL=... \
  night-watch
curl http://localhost:8080/health
```

### Environment Variables

| Variable | Default | Description |
|---|---|---|
| `PORT` | `8080` | HTTP listen port |
| `HOST` | `0.0.0.0` | HTTP bind address |
| `OPENAI_API_KEY` | unset | OpenAI API key for `unsupported_syntax` rule fallback (unset = deterministic parser only) |
| `OPENAI_MODEL` | unset | OpenAI model name (required together with `OPENAI_API_KEY`) |
| `OPENAI_REASONING_EFFORT` | `medium` | Reasoning effort: `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, or `max` |
| `OPENAI_TIMEOUT_MS` | `6000` | Per-call timeout cap in ms (bounded further by the 8 s `/decide` budget) |
| `NW_CROSS_CHECK` | off | Set to `1` to also ask the configured model to review parser-readable rules. The parser result remains available if the cross-check fails. |
| `NW_COMBINE` | `severity` | Multi-match rule combination mode: `severity` (default) or `first` |
| `NW_LOG` | unset | Set to `1` to enable Fastify request logging |
| `NW_DEBUG` | unset | Set to log compiler warnings for undefined quantities |

---

## Testing & Verification

![Testing Strategy](diagrams/testing.png)

### Commands

```bash
npm run typecheck                                        # Strict TypeScript check
npm test                                                 # 13 Vitest suites (431 tests passing)
npm run test:live                                        # Optional live OpenAI integration test
npm run replay -- http://localhost:8080                  # Replay Night 0 against local server
npm run replay -- https://enigma.algo-oasis.com          # Replay Night 0 against live server
npm run load                                             # 8 concurrent nights × 30 shuffled requests
```

### Verified Results

- **Local automated suite (`npm test`):** Night 0 in both delivery orders, compiler and LLM grounding regressions, strict timestamps, contiguous gap timeouts, exact ledger balances, and atomic ruleset updates.
- **Live Night 0 Replay (`https://enigma.algo-oasis.com`):** `health 200 {"status":"ok"}` and **every delivery matched 100%**.
- **Full Production Postman Suite (`postman/Night-Watch.production.postman_collection.json`):** **358 requests, 2,338 / 2,338 assertions passed, 0 failed, 0 errors** against `https://enigma.algo-oasis.com` (average response time: 236 ms, including live OpenAI fallback and cache verification). See `postman/README.md` for import and manual concurrency instructions.

---

## AI Tools & Models Disclosure

In compliance with the Byte City Official Rulebook (§3.1, §4.1, §6.1, §7):

- **AI Coding Assistants used during the round:**
  - **Claude Code** (Anthropic Claude) — used to design and implement the TypeScript engine, deterministic rule compiler, hybrid LLM integration, and automated/Postman test suites.
  - **Google Antigravity** (Google Gemini) — used for codebase review, debugging, deployment troubleshooting, Postman production setup, and documentation.
  - **ChatGPT / Codex** — used for code and ruleset review, synthetic regression cases, Postman preparation, and local bug fixes.
- **Runtime AI Model / API:**
  - **OpenAI API** (via the official `openai` Node.js SDK, Responses API with Structured Outputs) — translates rules using the model configured by `OPENAI_MODEL`. The model tested locally was `gpt-6.2-sol`.
- The preliminary competition window was 10 December 2026, 18:00–22:00 Bangladesh time. Local maintenance after the lock is separate from the submitted deployment.

---

## Dependencies & Credits

- **Open-Source Libraries & Tooling (MIT / Apache-2.0):**
  - [Fastify](https://fastify.dev) (`fastify`) — HTTP server
  - [OpenAI Node SDK](https://github.com/openai/openai-node) (`openai`) — Structured Outputs fallback client
  - [TypeScript](https://www.typescriptlang.org) (`typescript`), [`@types/node`](https://www.npmjs.com/package/@types/node)
  - [Vitest](https://vitest.dev) (`vitest`) — Test runner
  - [tsx](https://github.com/privatenumber/tsx) (`tsx`) — TypeScript execution & watch mode
  - [Node.js](https://nodejs.org) & [Docker](https://www.docker.com)
- **Competition Material:** Problem Statement, Rule Language, Night 0 fixture, and Official Rulebook by the **Department of CSE, RUET — RUET CSE Fest 2K27 Byte City Organisers** (presented by Pubali Bank PLC).
