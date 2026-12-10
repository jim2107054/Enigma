# MASTER ENGINEERING PROMPT — BYTE CITY: NIGHT WATCH

## ROLE

Act as a Senior Backend Architect, TypeScript Engineer, Distributed Systems Engineer, Financial Transaction Systems Engineer, and Competitive Programming/API Engineering Specialist.

You are working on my existing codebase for:

**Byte City AI Hackathon — Mission 01 (Online Preliminary)**

Your responsibility is to thoroughly understand the complete problem specification, inspect the existing repository, make sound architectural decisions, implement the required backend API, test it against the provided scenarios, and prepare it for reliable public deployment.

This is a competitive API engineering task.

The ultimate objective is to maximize correctness against both public and hidden test cases while maintaining:

- Deterministic behavior.
- Correct event ordering.
- Accurate rule evaluation.
- Reliable financial state transitions.
- Concurrency safety.
- Exact API compatibility.
- Low response latency.
- Easy deployment.
- Maintainable code.

Do not rush into implementation.

**READ → UNDERSTAND → ANALYZE → DESIGN → IMPLEMENT → TEST → OPTIMIZE → DEPLOY.**

---

# 1. PROJECT CONTEXT

The repository contains the following problem-set resources:

```text
Enigma/
└── problem_set/
    ├── Night_Watch_Night_0.json
    ├── Night_Watch_Problem_Statement.pdf
    ├── Night_Watch_Rule_Language.pdf
    └── Byte-City-Rulebook.pdf
```

The existing repository may contain additional source files, configurations, documentation, tests, and implementation code.

Do not assume the actual repository structure is limited to the example above.

The JSON file contains an example Night Watch session with event deliveries, rule configurations, account information, timestamps, out-of-order events, and transaction decisions.

The two Night Watch PDFs contain the actual technical requirements.

The Byte City Rulebook contains the competition rules and submission requirements.

All of these resources must be understood before implementation.

---

# 2. PREFERRED TECHNOLOGY STACK

My preferred stack is:

| Component | Technology |
|---|---|
| Runtime | Node.js |
| Language | TypeScript |
| HTTP framework | Fastify |
| Validation | Zod or the existing validation library |
| Testing | Vitest |
| HTTP integration testing | Fastify inject / existing test tooling |
| Package manager | Existing repository package manager |
| Containerization | Docker |
| Production server | Node.js with Fastify |
| Logging | Pino / Fastify native logger |

Prefer a currently supported Node.js LTS version compatible with the existing repository.

### Important technology decisions

1. Use TypeScript with strict type checking.
2. Prefer Fastify for lightweight, high-performance HTTP handling if the repository does not already use a suitable framework.
3. Use Zod for request validation if no suitable existing validation system exists.
4. Use native JavaScript/TypeScript data structures where appropriate.
5. Use asynchronous processing carefully.
6. Use Vitest for unit and integration tests if compatible with the repository.
7. Use Docker only where it simplifies deployment.
8. Keep the architecture lightweight.

Do not introduce unnecessary technologies such as:

- Kafka
- Kubernetes
- Celery
- Microservices
- Redis
- RabbitMQ
- GraphQL
- Heavy ORM frameworks

These technologies should only be introduced if the actual specification or architecture demonstrates a concrete need.

### Existing codebase compatibility

Before selecting or changing dependencies:

- Inspect package.json.
- Inspect the lockfile.
- Inspect tsconfig.json.
- Inspect existing frameworks.
- Inspect existing dependencies.
- Inspect existing scripts.
- Inspect the current source structure.

If the existing stack is already appropriate, preserve it.

Do not replace a working implementation simply to follow my preferred stack.

If migration is genuinely necessary, explain the reasons and make the smallest appropriate change.

---

# PHASE 1 — COMPLETE REPOSITORY RECONNAISSANCE

Before writing or modifying source code, inspect the complete repository.

### 1.1 Inspect the repository structure

Examine:

- Root-level files.
- All source directories.
- Existing API routes.
- Controllers.
- Services.
- Utilities.
- Middleware.
- Models and schemas.
- Configuration.
- Tests.
- Fixtures.
- Documentation.
- Build scripts.
- Deployment files.
- Git history.

Use appropriate tools and commands, including:

```bash
pwd
tree
git status
git branch
git log --oneline -10
git diff
```

Use alternative commands if a particular utility is unavailable.

Do not overlook hidden configuration files or important nested directories.

### 1.2 Inspect the existing implementation

Identify:

- What already works.
- What is partially implemented.
- What is missing.
- What is incorrect.
- What can be reused.
- What needs refactoring.
- What should not be changed.

Do not duplicate existing functionality.

Do not create new modules without understanding whether equivalent modules already exist.

### 1.3 Protect existing work

Before modifications:

- Check for uncommitted changes.
- Do not overwrite user changes.
- Do not delete existing files without justification.
- Do not reset Git history.
- Do not replace configuration blindly.
- Preserve existing naming conventions and coding style.

### Deliverable

Complete an internal repository audit before moving forward.

---

# PHASE 2 — READ ALL PROBLEM DOCUMENTATION

This is mandatory.

Read the complete contents of all four files.

## 2.1 Night Watch Problem Statement

File:

`problem_set/Night_Watch_Problem_Statement.pdf`

Read every page.

Extract and understand:

- Complete problem description.
- Required API endpoints.
- HTTP methods.
- Request formats.
- Response formats.
- Event types.
- Session behavior.
- Processing requirements.
- Response status codes.
- Error handling.
- Time constraints.
- Evaluation requirements.
- Any examples and edge cases.

Do not skip technical details.

## 2.2 Night Watch Rule Language

File:

`problem_set/Night_Watch_Rule_Language.pdf`

Read every page.

Understand the complete rule language.

Extract:

- Rule structure.
- Rule conditions.
- Operators.
- Logical expressions.
- AND/OR semantics.
- Rule priorities.
- Rule enable/disable behavior.
- Default decisions.
- Rule actions.
- Reason codes.
- Rule termination behavior.
- Rule update semantics.
- Any supported functions or facts.
- Any restrictions on rule interpretation.

The rule engine is one of the most important components of this project.

Do not assume a generic rule-engine implementation will satisfy the specification.

Follow the exact documented language.

## 2.3 Byte City Rulebook

File:

`problem_set/Byte-City-Rulebook.pdf`

Read all 10 pages.

Pay particular attention to:

- Mission 01 requirements.
- API deployment requirements.
- Public and hidden test evaluation.
- Exact response compatibility.
- GitHub submission requirements.
- Hosted HTTPS endpoint.
- Health endpoint.
- Deployment stability.
- Submission deadline.
- AI coding assistant disclosure.

The preliminary requires a publicly accessible HTTPS API with a `GET /health` endpoint returning HTTP 200.

The deployed service must remain available throughout evaluation.

Do not assume that passing local tests is sufficient.

## 2.4 JSON Fixture

File:

`problem_set/Night_Watch_Night_0.json`

Read the complete JSON file.

Inspect every event and every field.

Understand its overall structure and all nested objects.

Do not only inspect the final transaction.

### PDF inspection requirements

If PDF text extraction is incomplete:

- Use another extraction method.
- Inspect page images.
- Read tables and diagrams.
- Check footnotes.
- Verify examples visually.

Do not rely exclusively on PDF text extraction when important content may be embedded in images.

### Important restriction

Do not invent missing requirements.

If something is ambiguous:

1. Identify the ambiguity.
2. Search the relevant problem statement.
3. Check the rule-language documentation.
4. Compare the supplied examples.
5. Determine whether the behavior is explicitly defined.
6. Document any remaining uncertainty.

Do not silently replace the official specification with your own interpretation.

---

# PHASE 3 — DEEP ANALYSIS OF THE JSON FIXTURE

Perform a detailed analysis of:

`Night_Watch_Night_0.json`

Treat this file as a behavioral reference for understanding the system.

Build a complete event timeline.

The supplied fixture contains:

- SESSION_START
- LOGIN
- SIM_SWAP
- RULES_UPDATE
- TRANSFER
- SESSION_END

It also contains:

- Session ID.
- Sequence numbers.
- Event timestamps.
- Receipt timestamps.
- Account information.
- Customer information.
- Rule configurations.
- Multiple delivery waves.
- Out-of-order event delivery.
- Balance information.
- Rule evaluation facts.
- Decision responses.

### 3.1 Understand event ordering

Pay special attention to the distinction between:

```text
event.ts
event.received_at
event.seq
```

These represent different aspects of the event.

Do not treat them as interchangeable.

Understand:

- Logical event order.
- HTTP arrival order.
- Sequence order.
- Receipt order.
- Wave order.
- Event block.
- Gap timeout.

The supplied fixture contains an out-of-order wave:

```json
{
  "wave": "ooo",
  "block": 0
}
```

With the following event sequence numbers:

```text
4
3
```

Understand why this delivery order exists and how the official processing specification expects it to be handled.

Do not assume HTTP arrival order is always the correct processing order.

### 3.2 Understand the account-takeover scenario

Analyze the following rules:

**R-ATO-02**

The rule checks:

- Recent SIM swap.
- New payee.
- Transfer amount threshold or previous outgoing activity.

When matched, it declines the transaction, freezes the account, and stops further rule evaluation.

**R-ATO-03**

The rule checks:

- Multiple failed logins within a time window.
- Recent SIM swap.

When matched, it holds the transaction for analysts and continues checking the remaining rules.

Understand the differences between the two rules.

Pay attention to their priorities and the updated rule configuration.

### 3.3 Analyze the provided transfer response

The supplied transfer returns:

```json
{
  "decision": "HOLD",
  "reason_codes": [
    "ACCOUNT_TAKEOVER"
  ],
  "matched_rules": [
    "R-ATO-03"
  ],
  "actions": [],
  "balance_after": 65000,
  "facts": {
    "f.mins_since_sim_swap": 15,
    "counterparty.is_new": true,
    "f.out_count_10m": 0,
    "f.failed_logins_45m": 2
  }
}
```

Understand precisely why this response occurs.

Investigate:

- How failed login history is collected.
- How SIM swap recency is calculated.
- How new counterparties are identified.
- How outgoing transaction history is counted.
- How rule versions affect evaluation.
- How the decision affects the balance.

Do not hardcode these values or this particular response.

Implement the general behavior.

### 3.4 Identify additional test scenarios

Generate additional scenarios covering:

- Multiple sessions.
- Different accounts.
- Different event types.
- Multiple matching rules.
- Conflicting decisions.
- Rule updates.
- Duplicate events.
- Missing sequence numbers.
- Late-arriving events.
- Time-window boundaries.
- Insufficient balance.
- Multiple concurrent transactions.
- Session termination.
- Invalid event payloads.

---

# PHASE 4 — EXTRACT THE COMPLETE SPECIFICATION

Before designing the system, create a structured specification analysis.

Document:

## API specification

- Every required endpoint.
- HTTP methods.
- Request schemas.
- Response schemas.
- Status codes.
- Error responses.
- Validation rules.

## Event specification

- Every event type.
- Required fields.
- Optional fields.
- Event ordering requirements.
- State transitions.
- Event-specific behavior.

## Rule specification

- Rule schema.
- Supported operators.
- Condition evaluation.
- Priority.
- Rule update semantics.
- Actions.
- Stop/continue behavior.
- Default decisions.

## State specification

- Session state.
- Account state.
- Customer state.
- Transaction history.
- Login history.
- SIM swap history.
- Counterparty history.
- Rule configuration history.
- Balance management.

## Operational specification

- Gap timeout.
- Hold capacity per hour.
- Session lifecycle.
- Request limits.
- Response time requirements.
- Deployment requirements.

Keep the official specification separate from your implementation assumptions.

---

# PHASE 5 — ARCHITECTURE DECISION

Do not start implementation before completing this phase.

Based on the repository audit and the actual documentation, choose the most appropriate architecture.

The preferred architecture is a:

**Modular Monolith using Node.js + TypeScript + Fastify.**

Avoid unnecessary distributed-system complexity.

### 5.1 Logical architecture

Consider the following responsibilities:

```text
HTTP API
   |
   v
Request Validation
   |
   v
Session Manager
   |
   v
Event Ingestion
   |
   v
Event Ordering / Wave Coordinator
   |
   v
Event Processor
   |
   +---- State Manager
   |
   +---- Rule Engine
   |
   +---- Action Executor
   |
   +---- Transaction Manager
   |
   v
Response Serializer
```

This is a logical architecture, not a mandatory directory structure.

Adapt it to the existing repository.

### 5.2 Module responsibilities

Keep responsibilities clearly separated.

**API Layer**
- HTTP routing.
- Request validation.
- Response serialization.
- Error handling.

**Session Manager**
- Session initialization.
- Session state.
- Session lifecycle.
- Session isolation.

**Event Processor**
- Event validation.
- Event processing.
- Event-time state transitions.
- Event-specific behavior.

**Event Ordering**
- Sequence handling.
- Out-of-order events.
- Wave coordination.
- Gap timeout.
- Duplicate detection.

**Rule Engine**
- Rule configuration.
- Rule version management.
- Condition evaluation.
- Priority ordering.
- Match reporting.

**State Manager**
- Account state.
- Customer history.
- Transaction history.
- Login history.
- SIM swap history.
- Counterparty history.

**Transaction Manager**
- Balance management.
- Transaction consistency.
- Duplicate prevention.
- Financial state transitions.

**Action Executor**
- Execute actions defined by matching rules.
- Freeze accounts when required.
- Perform other explicitly specified actions.

**Response Serializer**
- Exact response structure.
- Correct data types.
- Correct null values.
- Correct arrays.
- Correct reason codes.

### 5.3 Architecture decision report

Document:

1. Chosen architecture.
2. Why it fits this problem.
3. Module boundaries.
4. Event-processing lifecycle.
5. State management.
6. Ordering strategy.
7. Concurrency strategy.
8. Rule-engine design.
9. Persistence strategy.
10. Deployment strategy.

Do not introduce unnecessary abstractions.

---

# PHASE 6 — IMPLEMENTATION

After completing the analysis and architecture decision, implement the complete backend.

Follow the existing codebase structure and conventions.

## 6.1 TypeScript engineering standards

Use:

- Strict TypeScript.
- Explicit domain types.
- Strongly typed event payloads.
- Discriminated unions for event types where appropriate.
- Explicit return types for important functions.
- Centralized error handling.
- Consistent naming.
- Small, focused modules.

Avoid:

- Excessive `any`.
- Unnecessary type assertions.
- Large monolithic service files.
- Circular dependencies.
- Duplicated business logic.
- Unnecessary abstraction layers.

Use a maintainable approach rather than overengineering.

## 6.2 Event Processing Engine

Implement the complete event-processing behavior.

The implementation must correctly handle the actual documented semantics of:

- Sequential delivery.
- Out-of-order delivery.
- Sequence numbers.
- Wave identifiers.
- Event blocks.
- Gap timeout.
- Missing events.
- Duplicate deliveries.
- Late arrivals.
- Session termination.

### Critical requirements

1. Never assume arrival order equals logical event order.
2. Never process the same event twice when the specification requires deduplication.
3. Do not lose buffered events.
4. Do not advance the processing sequence incorrectly.
5. Do not apply future events to past event state.
6. Ensure deterministic processing.
7. Preserve the correct relationship between event time and receipt time.

Use the exact ordering and acknowledgment semantics defined in the problem statement.

Do not invent an ordering algorithm simply because it seems reasonable.

## 6.3 Rule Engine

Implement the rule engine according to the official Rule Language PDF.

The engine should support every documented feature.

Consider a clean separation between:

- Rule configuration.
- Rule validation.
- Rule evaluation.
- Rule matching.
- Rule priority.
- Rule execution.
- Action execution.
- Evaluation results.

### Requirements

- Respect priority.
- Respect enabled/disabled status.
- Support the documented logical operators.
- Support documented conditions.
- Evaluate facts correctly.
- Handle time-window calculations.
- Handle rule version updates.
- Implement stop-processing semantics.
- Implement continue-processing semantics.
- Apply default decisions correctly.
- Return exact matched rule identifiers.
- Return exact reason codes.
- Execute specified actions.

Do not implement only R-ATO-02 and R-ATO-03.

Those rules are examples, not the complete rule engine.

Do not hardcode rule IDs or rule-specific responses.

Do not use fragile natural-language string matching when the official rule format provides structured conditions.

## 6.4 State Management

Implement a consistent state-management layer.

It must handle the state required by the specification, including:

- Sessions.
- Accounts.
- Balances.
- Customers.
- Login attempts.
- SIM swaps.
- Counterparties.
- Outgoing transactions.
- Rule versions.
- Event history.

Use appropriate data structures.

Avoid unnecessary repeated scans of large event histories.

Use efficient time-window queries where useful.

### Persistence decision

Evaluate whether the application requires:

- In-memory state.
- SQLite.
- PostgreSQL.

Make the decision based on the actual evaluation lifecycle and deployment constraints.

For a single-instance process, in-memory state may be sufficient if explicitly supported by the specification and deployment setup.

If restart recovery or multi-instance consistency is required, use persistent storage.

Do not add Redis or PostgreSQL merely for architectural appearance.

Document the trade-offs.

## 6.5 Financial Transaction Processing

This is a high-priority component.

Implement transaction behavior exactly as defined by the problem statement.

Pay attention to:

- Account balance.
- Transfer amount.
- Account identification.
- Approval.
- Hold.
- Decline.
- Account freezing.
- Transaction history.
- Outgoing payment counting.
- Balance after processing.

Use safe monetary representations.

Prefer integer Taka or another representation explicitly supported by the schema.

Avoid floating-point arithmetic for monetary calculations.

Ensure that concurrent events cannot produce inconsistent balances.

Never deduct a balance twice.

Never invent balance behavior for a decision without specification support.

## 6.6 Rule Updates

Implement dynamic rule updates.

The system must correctly handle:

- Existing rule configuration.
- New rule configuration.
- Rule versions.
- Enabled rules.
- Disabled rules.
- Event-time consistency.

An event must use the correct applicable rule version according to the official ordering semantics.

Avoid retroactively applying a newer rule configuration to earlier events unless the specification explicitly requires it.

## 6.7 API Implementation

Implement every endpoint defined in the official problem statement.

Use Fastify if appropriate for the existing repository.

Ensure:

- Correct HTTP methods.
- Exact route paths.
- Correct request validation.
- Correct response schemas.
- Correct status codes.
- Correct error responses.
- Appropriate content types.
- Correct handling of invalid requests.

Do not add unnecessary endpoints.

Do not change official field names.

Do not add extra response properties that could break strict evaluation.

### Health endpoint

Implement:

`GET /health`

It must return HTTP 200 when the service is healthy.

Keep the response consistent with any health-response format specified in the problem statement, if one exists.

---

# PHASE 7 — TESTING STRATEGY

Testing is mandatory.

A running server does not mean the implementation is complete.

Use Vitest or the repository's existing test framework.

Create unit tests, integration tests, and end-to-end API tests.

## 7.1 Rule Engine Tests

Test:

- Matching rules.
- Non-matching rules.
- Multiple matching rules.
- Priority conflicts.
- AND conditions.
- OR conditions.
- Nested conditions if supported.
- Disabled rules.
- Default decisions.
- Stop-processing rules.
- Continue-processing rules.
- Dynamic updates.
- Invalid rule configurations.

## 7.2 Event Processing Tests

Test:

- Normal sequential events.
- Out-of-order events.
- Duplicate events.
- Missing sequence numbers.
- Gap timeout.
- Multiple waves.
- Event blocks.
- Late arrivals.
- Invalid events.
- Session termination.
- Concurrent delivery.

## 7.3 Time-Based Tests

Test:

- Exact time boundaries.
- Just inside a time window.
- Just outside a time window.
- Different event and receipt timestamps.
- Failed logins within 45 minutes.
- SIM swap within 60 minutes.
- Outgoing payments within 10 minutes.
- Timestamp timezone handling.

Use deterministic clocks or injectable time providers where appropriate.

Avoid flaky tests based on real-time waiting.

## 7.4 Financial Tests

Test:

- Approved transfer.
- Held transfer.
- Declined transfer.
- Insufficient balance.
- Multiple transactions.
- Duplicate transactions.
- Concurrent transactions.
- Account freezing.
- Correct balance after each event.

## 7.5 API Tests

Test:

- Every required endpoint.
- Invalid JSON.
- Missing required fields.
- Incorrect types.
- Unknown event types.
- Invalid session IDs.
- Malformed rule configurations.
- Exact response structures.
- HTTP status codes.

## 7.6 Fixture Replay

Run the complete supplied fixture:

`problem_set/Night_Watch_Night_0.json`

Validate every delivery response.

Compare:

- HTTP status.
- Decision.
- Reason codes.
- Matched rules.
- Actions.
- Balance.
- Facts.
- Explanation.

Do not validate only the final transfer.

Do not hardcode fixture responses.

Build the general engine that naturally produces the specified results.

Where the fixture does not explicitly define expected output, distinguish verified behavior from assumptions.

## 7.7 Hidden-Test-Oriented Validation

Create additional synthetic scenarios based on the official specification.

Focus particularly on combinations of:

- Event ordering.
- Rule priority.
- Rule updates.
- Time-window conditions.
- Concurrent transactions.
- Duplicate events.
- Missing events.
- Session isolation.
- Boundary conditions.

Do not claim hidden-test coverage is guaranteed.

The goal is to reduce likely hidden-test failures through systematic validation.

---

# PHASE 8 — PERFORMANCE AND RELIABILITY

Only optimize after functional correctness is established.

Investigate:

- Event processing latency.
- Rule evaluation overhead.
- Repeated history scans.
- Memory growth.
- Session state growth.
- Excessive allocations.
- Lock contention.
- Synchronous blocking operations.
- Unnecessary serialization.
- Database access overhead, if applicable.

### Node.js-specific considerations

Be careful with:

1. Event-loop blocking.
2. Long synchronous computations.
3. Incorrect async sequencing.
4. Concurrent mutations of shared state.
5. Unhandled promise rejections.
6. Race conditions.
7. Timer cleanup.
8. Memory leaks from session histories and timers.

For operations on the same session, enforce the ordering and serialization guarantees required by the specification.

Do not assume that using async/await automatically makes shared-state operations safe.

Use appropriate per-session coordination or locking where necessary.

Do not serialize unrelated sessions unnecessarily.

Keep the implementation efficient without compromising correctness.

---

# PHASE 9 — DEPLOYMENT AND PRODUCTION READINESS

The final API must be easy to deploy.

The competition requires a publicly accessible HTTPS endpoint.

### Deployment requirements

1. Public HTTPS base URL.
2. `GET /health` returns HTTP 200.
3. Correct production startup command.
4. Correct environment configuration.
5. No hardcoded local paths.
6. No dependence on local development files.
7. Reliable state handling.
8. Appropriate production logging.
9. Stable service lifecycle.
10. Reproducible builds.

### Docker

If useful, create a production-ready Dockerfile.

Use:

- Appropriate Node.js LTS base image.
- Multi-stage build where beneficial.
- Production dependency installation.
- Correct startup command.
- Appropriate port configuration.
- Non-root execution where practical.

Do not introduce Docker complexity if the existing project already has a suitable deployment configuration.

### Hosting

Evaluate suitable hosting options based on:

- Node.js compatibility.
- Public HTTPS.
- Persistent availability.
- Startup behavior.
- Resource limits.
- Persistent storage requirements.
- Free-tier sleeping or shutdown behavior.
- Deployment reliability.

Do not blindly select a free hosting platform that may sleep during evaluation.

If the application uses in-memory state, ensure that the deployment architecture preserves the required session state.

Be careful with multiple workers and multiple application instances.

Do not assume that separate processes share memory.

### Deployment verification

Before claiming successful deployment:

- Build the production application.
- Start it using the production command.
- Verify the health endpoint.
- Test an actual API request.
- Verify the deployed URL over HTTPS if deployment access is available.

If you cannot actually deploy because credentials or external access are unavailable, provide exact deployment instructions and clearly state that deployment has not been verified.

---

# PHASE 10 — DOCUMENTATION

Create or update README.md.

It must contain:

## Project overview
Explain what the Night Watch API does.

## Technology stack
List actual technologies and versions.

## Architecture
Explain module responsibilities and the event-processing pipeline.

## Project structure
Show the real folder structure.

## Installation
Provide exact commands.

## Environment variables
Document every required variable.

## Development
Explain how to run locally.

## Testing
Provide commands for unit and integration tests.

## API documentation
Document all required endpoints and example requests/responses.

## Event processing
Explain sequence handling, waves, and gap timeout according to the implementation.

## Rule engine
Explain how rules are evaluated and updated.

## Deployment
Provide exact production startup and deployment instructions.

## AI tools disclosure
List the AI coding assistants used.

## Dependencies and credits
Credit third-party libraries, APIs, SDKs, and other resources as required by the competition.

The documentation must reflect the actual implementation, not an idealized architecture.

---

# PHASE 11 — FINAL QUALITY AUDIT

Before declaring the task complete, perform a final audit.

### Code quality

- No unnecessary duplicated logic.
- No unexplained hardcoded behavior.
- No excessive any types.
- No unused dependencies.
- No unnecessary abstractions.
- No accidental debug output.
- No unhandled errors.
- No obvious memory leaks.

### Functional correctness

- All specified endpoints work.
- All documented event types are handled.
- Rule evaluation follows the official semantics.
- Event ordering is correct.
- Balance calculations are correct.
- Session state is isolated.
- Error responses match the specification.

### Build and tests

Run:

- Type checking.
- Linting.
- Unit tests.
- Integration tests.
- Fixture replay.
- Production build.

Fix all failures that can be fixed within the specification.

Do not remove or weaken tests to achieve a green test suite.

### Deployment

Verify:

- Production startup.
- Health endpoint.
- API accessibility.
- Configuration.
- State handling.

---

# STRICT ENGINEERING RULES

Follow these rules throughout the task:

1. Never start coding before understanding the complete documentation.
2. Never assume the problem requirements.
3. Never hardcode the supplied fixture's outputs.
4. Never ignore event ordering.
5. Never treat receipt timestamps as event timestamps.
6. Never ignore rule versions.
7. Never assume async operations are race-free.
8. Never use floating-point arithmetic carelessly for financial amounts.
9. Never introduce unnecessary infrastructure.
10. Never replace working code without justification.
11. Never change the official API schema for convenience.
12. Never silently ignore invalid events.
13. Never weaken tests to make the application pass.
14. Never claim a test passed without executing it.
15. Never claim deployment succeeded without verification.
16. Never add dependencies without a clear reason.
17. Never overengineer the solution.
18. Always follow the official documentation over personal assumptions.
19. Always preserve deterministic processing.
20. Prioritize correctness over premature optimization.

---

# EXECUTION WORKFLOW

Follow this exact order.

## Stage 1 — Reconnaissance
Inspect the entire repository, its dependencies, Git status, and existing implementation.

## Stage 2 — Documentation
Read all four problem-set files completely.

## Stage 3 — Specification extraction
Extract every endpoint, event type, rule feature, response format, and operational requirement.

## Stage 4 — Fixture analysis
Build the chronological event timeline and understand the provided account-takeover scenario.

## Stage 5 — Risk analysis
Identify ambiguous semantics, concurrency risks, ordering problems, and likely hidden-test edge cases.

## Stage 6 — Architecture decision
Choose the architecture based on the existing repository and actual requirements.

## Stage 7 — Implementation
Build the complete backend following the selected architecture.

## Stage 8 — Testing
Run comprehensive tests and fixture replay.

## Stage 9 — Optimization
Address performance and reliability issues.

## Stage 10 — Deployment
Prepare and verify production deployment.

## Stage 11 — Final report
Provide a concise but technically detailed implementation and verification report.

---

# FINAL INSTRUCTION

Do not optimize for writing the largest amount of code.

Optimize for building the most correct, reliable, and specification-compliant implementation.

The supplied JSON is one example, not the entire problem.

The hidden tests may exercise combinations of event ordering, time windows, rule priorities, rule updates, concurrency, financial transactions, and error handling that are not represented in the fixture.

Your job is to understand the complete system and implement its actual semantics.

**Start with repository reconnaissance. Read all documentation before making source-code changes. Make an explicit architecture decision before implementation. Then build, test, and prepare the application for deployment.**