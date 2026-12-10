# Night Watch — Postman testing package

Files in this folder:

| File | Purpose |
|---|---|
| `Night-Watch.postman_collection.json` | The collection **Night Watch — Complete API Testing** (15 folders, 402 requests, about 2,330 assertions) |
| `Night-Watch.postman_environment.json` | The environment **Night Watch — Local** (`baseUrl`, `sessionId`, `accountId`, `customerId`, `lastSeq`, `manualSeq`) |
| `README.md` | This guide |

Nothing in this folder contains an API key. The OpenAI key stays in your local, git-ignored `.env.local` and is read only by the server.

---

## A. Prerequisites

* Node.js **20 or newer** (`package.json` → `engines`; developed on 24, the Dockerfile uses 22) and npm.
* Postman (desktop app or web with the desktop agent; the API runs on your machine, so use the desktop app or the Postman Agent).
* For folder **E** (OpenAI fallback) and request **E7**: a configured model path (section B). Everything else works without it.

## B. Environment setup (server side)

The server reads these variables from the process environment, or from `.env.local` (then `.env`) in the project root; both files are ignored by Git and Docker. Variables that are already set in the shell win.

```env
OPENAI_API_KEY=<your key, only in .env.local, never in Postman>
OPENAI_MODEL=gpt-6.2-sol
OPENAI_REASONING_EFFORT=medium
OPENAI_TIMEOUT_MS=6000
```

* `.env.example` holds the placeholders: copy it to `.env.local` and fill it in.
* The model path is enabled only when **both** `OPENAI_API_KEY` and `OPENAI_MODEL` are set. On start the server prints one line:
  * `rule compiler: deterministic parser + model for unsupported wording` → model path on.
  * `rule compiler: deterministic parser only` → model path off (folders E1/E2/E7 will correctly answer `422`).
* Never paste the key into a Postman variable, a request or a screenshot.

## C. Local server startup (exact commands from `package.json`)

| Purpose | Command |
|---|---|
| Install dependencies | `npm install` (or `npm ci`) |
| Development server (watch mode) | `npm run dev` → `tsx watch src/server.ts` |
| Production build | `npm run build` → `tsc -p tsconfig.json` |
| Production server | `npm start` → `node dist/server.js` (run `npm run build` first) |
| Automated tests | `npm test` → `vitest run` |
| Typecheck | `npm run typecheck` |
| Live OpenAI integration test (optional, uses your key) | `npm run test:live` |
| Night 0 replay script | `npm run replay -- http://localhost:8080` |

The server listens on `PORT` (default **8080**) on `HOST` (default `0.0.0.0`), see `src/server.ts`. The collection and the environment default to `http://localhost:8080`; if you start the server with another port, change `baseUrl` in the environment.

State is in memory in one process. **Restarting the server gives a pristine state.** There is no reset endpoint (by design).

## D. Postman import

1. Open Postman → **Import** → select `postman/Night-Watch.postman_collection.json`.
2. **Import** again → select `postman/Night-Watch.postman_environment.json`.
3. Top-right environment selector → choose **Night Watch — Local**.
4. Check `baseUrl` (environment → `baseUrl`) matches your server.
5. Send **A — Basic API and Health / A1 — Health check**: expect `200 {"status":"ok"}`.

Every request URL is `{{baseUrl}}/...`.

## E. Execution order

Run folders **A → M, then O** in order with the **Collection Runner** (right-click the collection → *Run collection*; keep *Persist responses* off; do **not** enable "Run in parallel"). Or run one folder at a time.

* Every flow (sub-folder) generates **fresh session ids** in the pre-request script of its first request (`sid_*` collection variables), so independent flows never collide and the whole collection **can be re-run without restarting the server**. Restart only if you want a pristine state.
* Inside a flow the requests are **stateful and ordered**: run the flow top to bottom. Running a single request out of order (for example, a `seq 3` before its flow's `seq 2`) can legitimately return `409 STALE_SEQ` or wait for a gap timeout.
* Folder **N** is manual-only (section G); the runner will execute it too, which is harmless (its tests only check that a response arrived).

| Folder | What it covers | Stateful? |
|---|---|---|
| A | Health and every stateless validation error | A0 creates the session the others use |
| B | Every non-money event (exact ACK), session isolation | yes |
| C | Order, duplicates, stale, missing seqs, parallel scenarios | yes (C5, C8, C9, C10 are parallel) |
| D | Deterministic parser: operators, structures, facts, undefined quantities | one fresh session per case |
| E | OpenAI fallback, cache, malformed rules, undefined quantity, pending compile | yes; E1/E2/E7 need the model path |
| F | RULES_UPDATE: replace, duplicate, failed update, history seen by new features | yes |
| G | Priority, stop, disabled, defaults, combination of several matches | one fresh session per case |
| H | SALARY_CREDIT / REMITTANCE_IN, also into a frozen account | yes |
| I | TRANSFER, MFS_CASHOUT, CARD_TXN, BILL_PAY pipeline, new/known payee, INTERNAL | yes |
| J | HOLD, FRAUD / LEGIT verdicts, duplicate verdicts, odd references | yes |
| K | Hold capacity per Dhaka hour | yes |
| L | One request per documented error code | yes |
| M | Night 0, complete replay with the official expected responses | yes |
| O | Compiler semantic regressions (negation, dropped conditions, value binding, password-reset facts, `neither/nor`) and the timestamp format | yes; O10-O14 accept either a correct compile (model path on) or a fail-closed 422 |
| N | Manual helper requests | manual |

Timing notes: C6, C7 and L8a intentionally wait for the 1.5 s gap timeout (C7 waits about 1.5 + 3 + 4.5 s). E1 takes about 3–6 s the first time (real OpenAI call). A whole run takes about one minute.

### Clean run

1. Stop the server (Ctrl+C), start it again (`npm start`).
2. Select the environment, open the Collection Runner, run all folders.

## F. OpenAI fallback testing

* The deterministic parser compiles almost every spec-conformant rule by itself. A rule reaches OpenAI only when `classifyText` returns `unsupported_syntax`.
* **E1** uses a Rule Language §1.7 conformant sentence that the parser cannot read ("the number of different customers who logged in or sent transfers from the same device in the 60 minutes before this one is 2 or more …"). It is the keyword `f.dev_people_60m`. The model compiles it; the outcome (decision, reason, freeze, stop) always comes from the deterministic extractor and a mismatch would fail the ruleset with 422.
* **How to tell which compiler ran:**
  * time: a deterministic compile answers in a few milliseconds; the first model compile takes about 3–6 s (`E1.1`, console shows the time); the same text again (`E2.1`, a new session) is a cache hit, again milliseconds;
  * `facts`: E1.4 echoes `f.dev_people_60m: 2`, the feature the compiled rule reads, and `matched_rules: ["R-E1"]`;
  * server side: with `NW_DEBUG=1` the server logs compiler warnings; the start-up line tells whether the model path is on.
* **E4** (malformed rules → 422, no model call), **E5** (undefined quantity: `200 ACK` in milliseconds, the rule just never matches) and D50–D52 (undefined quantities) show the three-way distinction: malformed / unsupported / deliberately undefined.
* **E7** proves ordering during an asynchronous compile (see G, scenario 4).
* **E3 (timeout / API failure) and E6 (outcome mismatch) are not Postman requests** because they need a controlled fake model. They are covered by the mocked automated tests; run them with:
  ```
  npx vitest run test/llm-compiler.test.ts test/llm-engine.test.ts
  ```
  (API timeout, per-call cap, 8 s budget, refusal, incomplete / malformed output, 404 / 403 / 429 / 500 errors, outcome mismatch for decision / reason / freeze / stop, atomic activation, "no partial ruleset after failure".) The optional live test is `npm run test:live`.
* To see a real failure path manually, start the server once with `OPENAI_TIMEOUT_MS=300` (`PORT=8081 OPENAI_TIMEOUT_MS=300 npm start`, set `baseUrl` to port 8081) and run E1: the `SESSION_START` answers `422 COMPILATION_FAILED` quickly and E1's later steps then run under the default ruleset.

## G. Manual concurrency testing

A normal Collection Runner run is **sequential** and does not by itself prove concurrency. The collection therefore contains six automated parallel checks (C5, C8, C9, C10, E7 and the out-of-order wave of M) which fire several `POST /decide` calls at once from a test script with `pm.sendRequest`. They are real parallel HTTP requests, but they are issued from one Postman script; use the manual scenarios below for an independent check. For heavier parallelism the project's own suite is authoritative (`npm test`, files `test/engine.test.ts`, `test/llm-engine.test.ts`).

Prepare once (folder **N**): set the environment variable `sessionId` to a **fresh** value (for example `PM-MANUAL-2`), `manualSeq` to `2`. `ts` and `received_at` are derived from `manualSeq` automatically (they increase with the seq, as the spec requires). Send **N1** (SESSION_START, `gap_timeout_ms` is 6000 in this template; the server never waits longer than 6 s).

**Scenario 1 — concurrent requests on the same session**
1. Duplicate request N2 into three tabs (right-click → Duplicate). In each tab edit the raw body: replace the bare `{{manualSeq}}` after `"seq":` by 2, 3 and 4 respectively, and set `"amount"` to `70000` in all three (leave the `ts` / `received_at` placeholders alone).
2. Click **Send** in all three tabs as fast as you can (or use *Send* then switch tabs quickly).
3. Expect: exactly one `APPROVE` (the lowest seq, balance 30000) and `DECLINE` / `INSUFFICIENT_FUNDS` for the others, balance never below 30000. Evidence: `decision`, `reason_codes`, `balance_after` of the three responses.
(Automated equivalent: **C9**.)

**Scenario 2 — different sessions in parallel**
1. Make two environments or two sessions by duplicating N1 with two different `session_id` values; send both `SESSION_START`s.
2. Send one transfer to each at the same moment, both seq 2, same account id.
3. Expect two independent `balance_after` values (99000 each). (Automated equivalent: **C10**.)

**Scenario 3 — out-of-order events**
1. Fresh session, send N1.
2. Tab 1: N2 with seq **3**. Tab 2: N2 with seq **2**. Click Send on tab 1, then on tab 2 **within 6 s** (the template's gap timeout).
3. Expect: tab 1 waits, tab 2 answers `200` at once, tab 1 answers right after. Evidence: `balance_after` of seq 2 is 99000 and of seq 3 is 98000 (seq 2 was processed first even though it arrived second).
4. Wait without sending seq 2 → the request for seq 3 is answered after the gap timeout and a later seq 2 gets `409 STALE_SEQ`. (Automated: **C5**, **C6**, **C7**.)

**Scenario 4 — compilation pending (needs the model path)**
1. Fresh session; send N1, then N3 (LOGIN, `manualSeq` 2) to create device history.
2. Set `manualSeq` to 3 and send **N4** (RULES_UPDATE with wording only the model understands). It takes several seconds.
3. While N4 is still running, switch tabs, set `manualSeq` to 4 and send **N5** (TRANSFER on the same device).
4. Expect: N5 does **not** answer before N4; when it answers it is `HOLD` with `matched_rules: ["R-MAN"]` and `facts["f.dev_people_60m"] = 1` — evaluated under the new rule, never the old empty ruleset. If it were `APPROVE` with no matched rule, ordering would be broken. (Automated: **E7**.)

**Scenario 5 — duplicate while buffered**
1. Fresh session, N1. Tab 1: N2 with seq 3 (it waits for seq 2). Tab 2: a duplicate of tab 1 (same body, including the same `manualSeq`, do not change anything). Send tab 1, then tab 2.
2. Then send seq 2 (a third tab or edit `manualSeq`) within 6 s.
3. Expect: both seq-3 responses are identical and the balance reflects **one** debit. (Automated: **C8**.)

## H. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `Could not get response`, ECONNREFUSED | Server not running or wrong `baseUrl`. Start it (`npm start`), check the port in the start-up output. |
| Port already in use (`EADDRINUSE`) | Another process owns 8080. Stop it or start with `PORT=8081 npm start` and change `baseUrl`. |
| Folder E1/E2/E7 fail with `422` on SESSION_START / RULES_UPDATE | Model path off. The start-up line says `deterministic parser only`; set `OPENAI_API_KEY` and `OPENAI_MODEL` in `.env.local` and restart. |
| E1 `422` although the path is on | OpenAI error. Authentication / model access (401 / 403 / 404), rate limit (429), or a timeout above `OPENAI_TIMEOUT_MS` (6000). The server answers 422 and keeps the previous ruleset; nothing partial is installed. Retry; check key, model name and network. |
| E1 occasionally times out | The model answers in about 3–6 s against the 6 s cap; a rare timeout is expected behaviour (422, no fabricated rule). Re-run E1 (a successful result is cached). |
| `409 PAYLOAD_MISMATCH` | You re-sent a seq of the same session with different content. Flows use fresh ids, so this appears only when you re-send a single request by hand. |
| `409 STALE_SEQ` | The night already moved past that seq (its gap timed out). Use a new session id. |
| `400 UNKNOWN_SESSION` | You sent an event for a session whose SESSION_START was not run (or the server was restarted in between). Re-run the flow from its first request. |
| Unexpected `balance_after` | A flow was run partly or out of order, or a previous partial run reused the session. Re-run the whole flow (new ids are generated by its first request). |
| Many failures in folder C timing assertions | The machine is slow or busy; the gap-timeout assertions allow some slack but not unlimited. Re-run. |
| `ReferenceError` / script errors | Use a current Postman version (script API `pm.sendRequest`, `pm.collectionVariables`). |

---

## Implementation assumptions and observations (documented, not fixed)

These are **not** officially confirmed behaviours; the collection asserts them where noted:

1. **Several matched rules** (G2, G3, G9, G10): the spec is silent. The implementation takes the most severe decision (DECLINE > HOLD > APPROVE), reasons of all matched rules in evaluation order (deduplicated, `NONE` dropped when a real reason exists), freeze if any matched DECLINE rule says freeze. Labelled *PROVISIONAL* in the request names.
2. **Duplicate comparison ignores `received_at`** (C4): a re-delivery whose only difference is `received_at` is replayed, not rejected.
3. **Gap waiting** (C7): each missing seq is given up after its own gap timeout (max 6 s in total per request).
4. **Timestamp format** (K1.11, O20): only `YYYY-MM-DDTHH:MM:SS+06:00` is accepted; `Z`, `+00:00`, a missing offset, fractional seconds, `T24:00:00` and impossible dates are `INVALID_FIELD`. This follows Problem Statement 7.2 ("always sent as ... +06:00", "a malformed timestamp" is `INVALID_FIELD`); K1.11 is labelled an assumption because the spec does not spell out what to do with a valid ISO offset other than `+06:00`. Night 0 uses `+06:00` only and is unaffected.
5. **Night 0 explanation text** (M): the fixture's `explanation` is reproduced exactly, and the replay asserts it, although the spec says it is not scored.

Parser observations from the semantic audit were **fixed** (see folder O): `the transfer was not sent by RTGS` (negation lost), `it is a transfer sent by RTGS` (rail dropped), `... whose source is "ACME Ltd"` (bound to `event.type`), `neither ... nor ...` and a pronoun-only leaf (`... and it was 30 minutes ago or less`) are now `unsupported_syntax` (model fallback, or `422` when the model path is off or refuses), and the method of the *last* password reset maps to `f.last_reset_method`. Known limitation: wording outside Rule Language 1.7 may now answer `422` where it used to compile (wrongly) in silence.

## What was and was not verified when this package was created

| Item | Status |
|---|---|
| Collection and environment are valid Postman v2.1 JSON | Verified (parsed; imported and executed by Newman, which uses the same collection format) |
| Imported into the Postman desktop app | **Not verified** (Postman is not available in the build environment) |
| All 402 requests executed against the real local server, including the real OpenAI calls of E1/E2/E7 and O10-O14 | Verified with Newman (0 failed assertions) |
| Assertions can fail | Verified by mutation (changed expected values → failures) |
| Manual concurrency scenarios G.1–G.5 | **Not executed**, they need hand-timed sends in Postman; the automated parallel equivalents C5/C8/C9/C10/E7/M were executed |
