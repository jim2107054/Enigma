# Night Watch: PRD for the Byte City Mission 01 preliminary

**Goal:** finish in the top 40 of the online preliminary (10 Dec 2026, 6:00 PM to 10:00 PM BST) so the team goes to the onsite final.
**Sources:** Byte-City-Rulebook.pdf v1.0, Night_Watch_Problem_Statement.pdf, Night_Watch_Rule_Language.pdf, Night_Watch_Night_0.json.
**Time left when this was written:** about 3 h 40 min (written at 6:20 PM BST). The plan below is time-boxed to that.

---

## 0. TL;DR

1. **The grader is a bot.** The score is 100 marks from automated checks, then Taka saved, then the explanation video (tie-break only). No judges, no UI, no "AI creativity" marks in this round.
2. **Exactness is the whole game.** Every field of every response is one check. You don't win by being clever about fraud. You win by applying the desk's rules *exactly* (Rule Language: "Adding fraud checks of your own, however sensible, makes your answers wrong"). The Taka score also maxes out at 1.0 just by applying the official rules exactly.
3. **Biggest marks come from Facts & features (18) + Rule engine (14) = 32.** Both depend on (a) turning English rules into the exact compiled rule and (b) computing ~40 history features exactly. Put your strongest people here.
4. **The next 46 marks are plumbing:** Concurrency 12, Out-of-order 12, Ledger 10, Idempotency 9, Isolation 6. All of it is one well-designed per-session event queue. It's cheap to get right if you design it once, so do it first.
5. **Deploy a `/health` endpoint in the first 20 minutes** on an always-on host, then keep redeploying. A service that's down or changed after 10:00 PM scores zero.
6. **Disqualification risk is real.** Use a new repo created after 6:00 PM, write all code during the round, list AI tools in the README, don't hard-code Night 0, and don't touch the deployment after 10:00 PM. See §9.

---

## 1. Problem understanding

You build one HTTPS service with `GET /health` → `{"status":"ok"}` and `POST /decide`. The grader streams many simulated "nights" (sessions) of bank events to it. For each event you must:

1. Put it in its correct place in that night's order. Events arrive out of order, duplicated, late or never.
2. Keep that night's state: balances, holds, freezes, and full event history.
3. Compile the live ruleset. Rules arrive as **spoken English** at SESSION_START and are fully replaced by any RULES_UPDATE. Evaluate them.
4. Return the single correct JSON response synchronously, within 8 s.

There is exactly one correct answer per event. The service must be deterministic.

### Event types
- **Money-in:** SALARY_CREDIT, REMITTANCE_IN. Always credited, even into frozen accounts. Response is APPROVE with `["NONE"]` and no rules run.
- **Money-out:** TRANSFER, MFS_CASHOUT, CARD_TXN, BILL_PAY. These go through the full pipeline.
- **Non-money:** LOGIN, DEVICE_CHANGE, SIM_SWAP, PASSWORD_RESET, BENEFICIARY_ADD, ANALYST_VERDICT, RULES_UPDATE, SESSION_START, SESSION_END. Response is always `{"decision":"ACK","reason_codes":["NONE"],"matched_rules":[],"actions":[]}`, but they still change state and history (verdicts move money, logins feed features, and so on).

### Decision pipeline for a valid, new money event (Problem Statement §10.2)
1. Money-in: credit, APPROVE `["NONE"]`, no rules.
2. Account frozen: DECLINE `["ACCOUNT_FROZEN"]`, `matched_rules: []`.
3. Available balance < amount: DECLINE `["INSUFFICIENT_FUNDS"]`, `matched_rules: []`.
4. Rule engine: rules in priority order, ties broken by id in codepoint order, skipping disabled rules, honouring stop. Compute `facts`.
5. If the result is HOLD and this Dhaka-clock hour's `hold_capacity_per_hour` is already used: APPROVE with `["HOLD_CAPACITY_EXCEEDED"]`, `matched_rules` unchanged.
6. If the final decision is DECLINE and any matched DECLINE rule has freeze: `actions=[FREEZE]`, and the account is frozen for the rest of the night.
7. Apply money (APPROVE debits, HOLD reserves, DECLINE does nothing). Set `balance_after` to the available balance and store the response under its seq.

### Night 0 sanity check (expected seq 6 response)
`HOLD ["ACCOUNT_TAKEOVER"] matched_rules ["R-ATO-03"] balance_after 65000`, with facts `{f.mins_since_sim_swap:15, counterparty.is_new:true, f.out_count_10m:0, f.failed_logins_45m:2}`.
- The facts cover **every enabled rule's** facts, including R-ATO-02 which did not match. `event.*` fields are **not** echoed (no `event.amount` in facts).
- HOLD reserves money, so the balance goes from 80000 to 65000.
- seq 3 arrived after seq 4 (an out-of-order wave). The late LOGIN at seq 3 must still be counted in `f.failed_logins_45m`.

---

## 2. Scoring breakdown (Problem Statement §11)

Each graded field is one check (HTTP status/error code, decision, reason_codes, matched_rules, actions, balance_after, and each value in facts). Dimension marks = marks × checks passed / checks in that dimension. Grading follows **your own night's path**, so one mistake isn't counted again on every later event.

| # | Dimension | Marks | What it most likely tests | Priority |
|---|---|---|---|---|
| 1 | Facts & features | **18** | Each value in `facts`: ~40 features, built-ins, windows, "current counts or not", missing vs 0, keys, type strictness | P0 |
| 2 | Rule engine | **14** | English→rule compile, operator semantics, priority/tie/stop/enabled, default, reason_codes, matched_rules, freeze | P0 |
| 3 | Concurrency | **12** | Rush bursts (~30 requests) on the same account across concurrent nights. No double-spend | P0 (comes free with the per-session queue) |
| 4 | Out-of-order handling | **12** | Reordering, 1500 ms gap timeout, giving up lost seqs, 409 STALE_SEQ for late copies | P0 |
| 5 | Consequences (Taka) | **12** | Avg over fraud nights of Saved_you / Saved_correct. Exact rule application scores 1.0 | Falls out of #1 + #2 |
| 6 | Ledger | **10** | balance_after, holds, verdict capture/release, INTERNAL credits, freeze | P0 |
| 7 | Idempotency | **9** | Duplicates replay the first response exactly (even after rule changes). 409 PAYLOAD_MISMATCH | P1 (cheap) |
| 8 | Validation | **7** | 400 codes: MALFORMED_JSON, MISSING_FIELD, INVALID_FIELD, UNKNOWN_TYPE, UNKNOWN_SESSION, UNKNOWN_ACCOUNT | P1 (cheap) |
| 9 | Isolation | **6** | Sessions fully separate. Nothing carries over between nights | P1 (free if state is keyed by session_id) |
| | **Total** | **100** | | |

**Ranking:** (1) total score, (2) total Taka saved, (3) explanation video. Ties in the preliminary selection go to more *hidden* tests passed, then earlier submission (Rulebook §3.1). **So submit as soon as you're confident. Don't wait until 9:59.**

**Bottom line on priority:** about 32 marks (Facts + Rule engine) plus 12 Taka marks depend on compilation and features. About 49 marks depend on the session engine. The session engine is quicker to build and everything else sits on it, so build it first. Then pour remaining time into features and compiler accuracy.

---

## 3. Architecture

```
HTTPS (host TLS) → single process, single worker, async
  POST /decide
    1. parse + validate (stateless) ──► 400 errors (no state change)
    2. session lookup ──► 400 UNKNOWN_SESSION / UNKNOWN_ACCOUNT
    3. idempotency check ──► replay stored response / 409 PAYLOAD_MISMATCH / 409 STALE_SEQ
    4. enqueue in session reorder buffer, await this seq's future
    5. drain loop (per session, strictly in seq order):
         RULES_UPDATE / SESSION_START → compiled ruleset (precompiled on arrival)
         money event → pipeline §10.2 → features → rule eval → ledger
         other events → state/history update → ACK
       store {status, body, payload_hash} under seq, resolve future
```

**Stack recommendation:** Python 3.12 + FastAPI + uvicorn with **exactly one worker**, everything in memory (a dict of sessions). Python ints are unbounded, which matters because numbers "may exceed 32 bits". Node/TS is equally fine if the team is faster in it. **Do not** run multiple workers or replicas. State is in memory, so a second worker would split sessions.

### 3.1 Per-session state
```
Session {
  config, accounts{id→{customer_id, balance_available}}, frozen:set
  ruleset_live (compiled), ruleset_default
  next_seq, buffer{seq→pending}, stored{seq→(status, body, payload_key)}, given_up:set
  history: [processed valid events in seq order]   # for features
  holds{seq→{account, amount, internal_to, open}}
  hold_used{(date,hour)→count}
  confirmed_fraud_payees:set
  gap_timer
}
```

### 3.2 Ordering and gap handling (Out-of-order 12 + Concurrency 12)
- seq 1 is always SESSION_START, sent alone. Process it, compile, ACK.
- New valid event with seq `s`:
  - `s` already stored: same payload → return the stored response byte-for-byte (including a stored 422). Different payload → `409 PAYLOAD_MISMATCH`.
  - `s < next_seq` and not stored (it was given up): `409 STALE_SEQ`.
  - `s` already in the buffer (a duplicate while waiting): same payload → await the same future. Different → 409.
  - Otherwise put it in the buffer and drain while `next_seq` is in the buffer.
- If something is waiting and `next_seq` is missing, start a timer for `config.gap_timeout_ms` (1500). When it fires, give up `next_seq` (add it to `given_up`), advance, and keep draining. A later copy of a given-up seq arrives ≥4 s later and gets `409 STALE_SEQ`.
- 400-invalid events never enter the buffer and never take a turn.
- Concurrency: one asyncio task drains a session at a time (or a per-session `asyncio.Lock`). Different sessions run in parallel. Because each session is processed strictly serially in seq order, double-spends in a rush are impossible by design.
- Always answer within 8 s. The worst case is the 1.5 s gap plus compile time.

**Open question:** does "same payload" include `received_at`? The statement says duplicates have the "same seq, same payload". **Recommendation:** compare canonical JSON *excluding* `received_at`, and make it a one-line switch.

### 3.3 Validation (7 marks)
Order: MALFORMED_JSON (not JSON or not an object) → MISSING_FIELD (absent or null, except `memo`; `counterparty.first_seen` key required but null allowed) → INVALID_FIELD → UNKNOWN_TYPE → UNKNOWN_SESSION → UNKNOWN_ACCOUNT. Each test event has exactly one problem, so the order rarely matters. Still, check `type` before type-specific required fields.
- INVALID_FIELD cases: `amount` not an int or ≤ 0 (**reject booleans**, since `isinstance(True, int)` is True in Python), timestamps not exactly `YYYY-MM-DDTHH:MM:SS+06:00`, unknown enum (rail, entry_mode, verdict, segment, age_band), `success` not boolean, `seq` not a positive int, wrong types in blocks.
- UNKNOWN_ACCOUNT: a money event's `account_id`, or the INTERNAL `counterparty.account_id`, is not in `config.accounts`.
- Ignore unknown extra fields.

### 3.4 Ledger (10 marks)
- `available = opening + credits − approved debits − open holds`.
- APPROVE debits. HOLD reserves (lowers available). DECLINE does nothing. An approved INTERNAL transfer credits the receiver immediately. A held one credits it only on LEGIT.
- ANALYST_VERDICT on an *open HOLD*: FRAUD releases the reserve back. LEGIT captures it (and credits the INTERNAL receiver). Anything else has no money effect.
- A FRAUD verdict on any TRANSFER (whatever you decided) adds `counterparty.account_id` to `confirmed_fraud_payees`.
- Hold capacity is counted per Dhaka-clock hour of the *held event's ts*. Only final HOLDs count. Resolving a hold never frees capacity.
- `balance_after` goes on money events only (available balance of `account_id` after the event).

### 3.5 Feature engine (18 marks, the biggest)
One generic function per feature family, driven by a declarative table entry, because the definitions follow a pattern:

```
FEATURES = {
  "f.out_count_10m": dict(kind="count", types=OUT4, key="account_id", window=10, include_current=False, empty=0),
  "f.card_max_120m": dict(kind="max", field="amount", types={"CARD_TXN"}, key="card_id", window=120, include_current=True, empty=MISSING),
  "f.cust_amt_60m":  dict(kind="sum", field="amount", types={"TRANSFER","LOGIN"}, key="customer.id", window=60, include_current=False, empty=0),
  ...
}
```
Kinds: `count`, `count_filtered` (success==false, amount ≥ 10000, amount ≤ 100, first_seen null), `distinct` (agents, senders, devices, people), `sum`, `max`, `last_value` (memo, reset method, new_device), `mins_since` (latest matching earlier event).

**Traps to get exactly right (each one costs checks on every event that reads it):**
- Window is `[t − W, t]`, both ends included, using `ts` only (never `received_at`).
- "Current event also counts if it qualifies": `f.agents_90m`, `f.card_max_120m`, `f.cp_senders_30m`, `f.out_sum_30m_inc`, `f.senders_15m`, `f.senders_to_cp_60m`. All others exclude the current event.
- Empty result: count/sum/distinct give `0`. max/last/mins_since give **missing** (`null` in facts).
- Key: if the current event has no value at the key (for example `card_id` on a TRANSFER), the feature is **missing**. Past events with no value at the key never count.
- History = every valid, non-duplicate, *processed* event in seq order, whatever its decision and whatever ruleset was live. Lost, invalid and duplicate events are excluded. A new rule after RULES_UPDATE still sees the whole night.
- `f.cust_amt_60m` counts TRANSFER **and LOGIN**, but logins have no amount, so they're skipped.
- `f.failed_logins_{N}m` exists only for N ∈ {20, 30, 45, 60}. `f.out_count_{N}m` only for {10, 15, 20, 25, 30}. `f.out_sum_{N}m` only for {15, 30, 60, 90}. Any other N is **undefined, so the fact is missing. Never compute it.**
- Minutes are whole minutes, rounded down.
- "Values of different types differ" in distinct counts: key on `(type, value)`.
- Features are computed only for events that reach step 4 (money-out events that passed the frozen and funds checks).

**Built-ins:**
- `account.balance` = available just before the event.
- `txn.hour` = hour of ts in Dhaka.
- `txn.geo_is_home` = `geo == home_geo` exactly, only on money-out events that carry geo. Missing otherwise.
- `txn.amount_pct_of_monthly_avg` = `amount*100 // max(1, avg_monthly_out)`.
- `counterparty.is_new` = `first_seen is null`, TRANSFER only.
- `counterparty.first_seen_days` = calendar days between `first_seen` and the ts date in Dhaka. Missing if null.
- `counterparty.confirmed_fraud` = payee is in the set (TRANSFER only, so false otherwise on transfers).
- `counterparty.mins_since_beneficiary_add` = minutes since this customer's latest BENEFICIARY_ADD with `beneficiary.account_id == counterparty.account_id`. Missing if never.

**`facts` output:** the union of all facts read by every **enabled** rule in the live ruleset, excluding `event.*`. Undefined names should be left out (they're ungraded). Missing values are `null`.

### 3.6 Rule evaluation (14 marks)
- Leaves: `eq/neq` need the same JSON type (bool ≠ int, so **use a strict type check, not `==`**). `gt/gte/lt/lte` need a number that is not a bool. `in/not_in` match only same-type elements, and an empty list gives in=false, not_in=true. `contains_any` does NFC + lowercase on both sides, works on strings only, empty list is false, and the element `""` matches any present string. `is_missing` is true for missing or null.
- **Any leaf on a missing, null or wrong-typed fact is false**, including `neq` and `not_in`. Only an enclosing `not` flips it.
- `all([])` is true. `any([])` is false.
- Rules are sorted by (priority, id codepoint). Skip disabled rules. When a rule matches, append it to `matched_rules`. If `stop` is set, break.
- No match: the default `{decision, reason}` gives `reason_codes = [default.reason]`, `matched_rules = []`.

**⚠ Unspecified in the documents: how several non-stop matches combine.** Night 0 only has single matches. **Recommended default (make it switchable):** final decision = the *most severe* matched decision (DECLINE > HOLD > APPROVE). `reason_codes` = reasons of the matched rules that gave that decision, in evaluation order, de-duplicated, without `NONE` unless that leaves the list empty. Alternative B: the first matched rule's decision and reason. **Action:** email csefest@cse.ruet.ac.bd now quoting your Team ID and ask, and check the official Facebook page for clarifications. Also ask for the "Night Watch Participant Guidelines" document, which the statement references but isn't in the problem set.

### 3.7 The AI part: English → compiled rule
This is the one place to use an LLM, and it's allowed ("a hand-written parser, a local model or an AI API").

- **Compiler call:** one request per rule text, run in parallel. Model: `claude-opus-5-5` through the official `anthropic` SDK, with structured outputs (`output_config.format` with a JSON schema for `{when, then:{decision, reason, freeze}, stop}`) and `effort: "low"` to keep latency down. If measured latency is too high, switching to `claude-sonnet-5-5` or `claude-haiku-5-5` is your call.
- **Prompt (system, cached):** the full keyword table, the operator list and semantics, every convention in Rule Language §1.7 (boundary words to gte/gt/lte/lt, "is none of" to not_in, "it is not the case that" to not, "is missing or null" to is_missing, "the number 1" to an int, "the string "7000"" to a string, quoted text kept verbatim, enum plain words to exact values such as "aged 60 or more" to `"60+"`, outcome words, freeze and stop phrasing), plus the two Night 0 worked examples as few-shots. Add an instruction: "If the text mentions something not in the table (a risk score, an undefined window), emit a fact named `undefined.<slug>` so it evaluates as missing."
- **Validator (deterministic, after the LLM):** every fact must be a table keyword, an `event.<path>` in the event-field list, or `undefined.*`. Operators must be legal. Values must have the right type (in/not_in get arrays, comparisons get ints). Freeze only on DECLINE. Nesting ≤ 5 levels. Also cross-check numbers: every digit string in the text should appear as a value in the compiled rule. On a validation failure, retry once with the error message. If it still fails, answer 422 (the night continues with the previous rules).
- **Latency:** start compiling **the moment a SESSION_START or RULES_UPDATE arrives**, even if it's out of order and waiting in the buffer. Cache results by `sha256(text)`, since the same texts will repeat across nights. Keep per-call timeouts around 6 s so the 8 s budget holds.
- **Operational risk:** the API key must stay funded and valid until **14 Dec 10:00 PM**. Put it in a host environment variable, **never in the repo**.
- **Stretch (only if everything else is done):** build a regex fallback compiler for the most common shapes and run it when the LLM is unavailable.

### 3.8 Hosting
- Use an always-on instance with HTTPS on a stable public URL: Railway, Fly.io (one machine, `auto_stop` off), a paid Render instance, or a small VPS behind Caddy. Technical partners GOTMYHOST and Poridhi.io may also be options.
- **Avoid free tiers that sleep.** A sleep wipes in-memory state mid-night, and a cold start exceeds 8 s.
- No ngrok or expiring tunnels; the rulebook explicitly rejects them. No localhost.
- Single instance, single worker, no autoscaling.

---

## 4. Plan prioritized by score weight

| Order | Work item | Marks it unlocks | Owner (suggested for 3 to 4 people) |
|---|---|---|---|
| 1 | Repo, skeleton, `/health`, deployed live URL | everything (a dead service scores 0) | A |
| 2 | Session store, reorder buffer, gap timeout, idempotency, STALE/MISMATCH | Out-of-order 12, Idempotency 9, Isolation 6, Concurrency 12 | A |
| 3 | Pipeline + ledger + holds/capacity/verdicts/freeze | Ledger 10, part of Rule engine, Taka 12 | A or D |
| 4 | Feature engine (table-driven) + built-ins + facts output | Facts & features 18 | B |
| 5 | Rule evaluator (strict semantics) + ordering/stop/default | Rule engine 14 | B or C |
| 6 | LLM compiler + validator + cache + precompile on arrival | Rule engine 14, Facts 18, Taka 12 | C |
| 7 | Validation 400s | Validation 7 | D |
| 8 | Test harness: Night 0 replay + synthetic nights | protects all of the above | D |
| 9 | README, explanation video, submission | eligibility + tie-break | D |

---

## 5. Milestones (BST, today)

| Time | Milestone | Done when |
|---|---|---|
| 18:20 to 18:40 | **M0 Ship skeleton.** New public repo, FastAPI app, `/health`, `/decide` returns ACK, deployed to an always-on host | `curl https://<url>/health` returns 200 |
| 18:40 to 19:40 | **M1 Session engine.** Validation, sessions, reorder/gap/idempotency, ledger and pipeline using only the default ruleset | Night 0 replay passes status, decision and balance for every delivery, except facts |
| 18:40 to 20:00 | **M2 Features + evaluator** (in parallel) | Unit tests for every feature trap in §3.5. Night 0 facts match exactly |
| 18:40 to 20:00 | **M3 Compiler** (in parallel) | Night 0 R-1/R-2 texts compile to exactly the JSON in Rule Language §1.7. 10+ hand-written paraphrases (negation, lists, types, boundaries, undefined facts) compile correctly. p95 latency < 5 s |
| 20:00 to 21:00 | **M4 Integrate + torture tests.** 30-request rush on one account, out-of-order waves, a lost seq then a late copy (409), duplicates after a RULES_UPDATE, verdicts (FRAUD/LEGIT, INTERNAL), freeze, hold capacity across hour boundaries, 3 concurrent sessions | All pass against the **deployed** URL |
| 21:00 to 21:30 | **M5 Final deploy.** Pin the commit, README, record a 2 to 3 min explanation video | Live URL serves the pinned commit |
| 21:30 to 21:45 | **M6 Submit** base URL, repo link, commit hash, video | Form confirmation received. **Then hands off. No redeploys or commits.** |
| 21:45 to 22:00 | Buffer | |

If you fall behind, cut in this order: the regex fallback, then validation edge cases, then rare features. **Never cut M0, M1 or M6.**

---

## 6. Test plan
- **Night 0 replay script:** send `deliveries` in file order, honouring `wave` (send `ooo` blocks concurrently with ≤100 ms stagger), and diff status and body field by field (ignore `explanation`). This tests the format only. Don't tune to it.
- **Synthetic nights:** write a few JSON nights by hand that cover every row of §3.5 and §3.6. Write the expected answers by reasoning from the spec, not from your own output.
- **Load:** 3 sessions × 30 parallel requests. Check that no request exceeds 8 s and that balances never go negative.
- **Restart test:** know your host's restart behaviour. Memory state is lost, so avoid restarts during the 48 h evaluation.

---

## 7. Risks and mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Ambiguous multi-match combination (§3.6) | Rule engine + Taka marks on many events | Ask the organisers now. Make it a config switch. Default to strictest-wins |
| LLM mistranslates a rule | Wrong decisions and facts for the whole night | Strong system prompt with conventions + few-shots, deterministic validator, retry, cache |
| LLM latency or outage during the 48 h evaluation | 8 s timeouts, 422s | Precompile on arrival, cache by text, effort low, per-call timeout, optional regex fallback |
| Host sleeps or restarts | All in-flight nights lost, zero on remaining checks | Always-on paid or credit tier, single instance, no auto-stop |
| Multiple workers | Sessions split, everything breaks | `--workers 1`, no autoscaling |
| Python `bool` is an `int` | Wrong type checks on eq/gt/amount validation | Explicit `type(x) is bool` checks everywhere |
| Timezone bugs | `txn.hour`, hold-capacity hour, first_seen_days wrong | Parse with offset, always convert to `Asia/Dhaka` (UTC+6, no DST) |
| Changing the deployment after 10:00 PM | **Score set to zero** | Freeze after submission. No env-var edits, no redeploys |
| API key leaked in repo | Abuse, key revoked mid-evaluation | Env var only. `.env` in `.gitignore` |
| API credits run out | 422s, wrong answers | Pre-fund and set a spend alert. Caching cuts calls to a handful per unique text |

---

## 8. Deliverables (from both documents)
1. **Base URL:** public HTTPS, `GET /health` returns 200.
2. **GitHub repo:** new, created after 6:00 PM today, with regular commits, public or shared with the organisers, plus the **commit hash of the deployed version**.
3. **README** covering setup, run instructions, tech stack, **every AI tool used** (Claude for the rule compiler, plus any coding assistants used, including the one that drafted this PRD), and credits for every open-source library or API.
4. **Explanation video:** short and clear, covering architecture, how the rules are compiled, and how ordering, ledger and idempotency work. It's only a tie-breaker, so keep it to 10 minutes of effort.

---

## 9. Rule-compliance checklist (disqualification and zero-score risks)

**Instant disqualification or zero:**
- [ ] Repo **created after 6:00 PM, 10 Dec**. No pre-written code is copied in (planning notes are fine; source code is not).
- [ ] All code written during the round. Only open-source libraries and frameworks are used, and all are credited in the README.
- [ ] No help from anyone outside the registered team. No sharing the problem or solution with other teams during the round.
- [ ] **No hard-coded or faked outputs.** Don't special-case Night 0 sessions, accounts or rule texts.
- [ ] No attempts to probe, attack or disrupt the grader or anyone else's service.
- [ ] Each member is in **only one team**, and registration names and IDs are real.
- [ ] AI coding assistants are **listed in the README**.
- [ ] **Every member can explain the code.** Organisers may call any team for an online walkthrough before results.
- [ ] Submitted **before 10:00 PM**: base URL, repo, commit hash, video.

**Zero-score risks (not DQ, but fatal):**
- [ ] Service stays **up and unchanged until 14 Dec, 10:00 PM** (the rulebook's date, stricter than the statement's 48 h window). Changing the deployment after the deadline sets the score to zero.
- [ ] No localhost or expiring tunnel URL.
- [ ] `/health` returns 200 within 90 s of the first call.
- [ ] Every `/decide` answers within 8 s.
- [ ] Field names, enums and status codes match the spec exactly (upper case, underscores).

**Conduct:** respectful language in code, commits and the video. No plagiarism. Appeals go to csefest@cse.ruet.ac.bd within 24 h of preliminary results.

---

## 10. Open questions to send to the organisers now
1. When several non-stop rules match with different decisions, which decision and which `reason_codes` are returned?
2. Does a duplicate's "same payload" include `received_at`?
3. Please share the "Night Watch Participant Guidelines" referenced in the statement.

Quote your Team ID, send from the team leader's address, and watch the official Facebook page for answers. Proceed with the recommended defaults meanwhile.
