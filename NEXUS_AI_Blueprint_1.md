# NEXUS AI - Project Blueprint (Hardened v1)

## 1. Document Purpose
This blueprint defines a decision-complete v1 implementation plan for NEXUS AI.

Goals of this version:
- Convert the prior vision doc into an executable product specification.
- Lock v1 scope to Core + Security + Learning.
- Implement BYOK (Bring Your Own Key) only for external model providers.
- Define concrete API contracts, schema contracts, controls, and test gates.

Non-goals for v1:
- Multi-agent debate mode.
- Full Vault ingestion (documents, URLs, YouTube).
- Advanced animation polish beyond core UX quality.

## 2. Product Definition
NEXUS is a self-learning AI assistant platform that:
- Streams chat responses through the API gateway using an Ollama-first routing policy.
- Learns from explicit and behavioral feedback.
- Builds a per-user memory graph of entities and relationships.
- Adapts ranking and selection behavior within strict safety bounds.

Primary v1 user value:
- Persistent memory and relevance over time.
- Transparent response traces (sanitized, not raw chain-of-thought).
- Secure, user-controlled provider connectivity via BYOK settings.

## 3. Locked Decisions
1. API key model: BYOK only.
2. v1 scope: Core chat, auth, memory graph, learning loop, security hardening.
3. Runtime order: Ollama-first via API gateway, optional external providers only if user adds keys.
4. Browser direct-to-local Ollama is optional convenience mode only and disabled by default.
5. Streaming transport for v1 is SSE only.
6. Data isolation: strict app-enforced tenant isolation per user across API, SQL, vector DB, and cache.
7. Chain-of-thought policy: never expose raw reasoning; only safe trace summaries.

## 4. Architecture Overview
## 4.1 Services
- Frontend: Next.js 14 + TypeScript (strict mode), Framer Motion, D3.js.
- API Gateway: FastAPI + Pydantic v2, JWT auth, rate limiting, SSE streaming.
- SQL store: Turso/libSQL for user settings, conversations, feedback, and audit metadata.
- Vector store: Qdrant only for memory embeddings and similarity retrieval (no vectors in Turso).
- Cache and limits: Upstash Redis for ephemeral sessions, quotas, and throttling.
- Inference:
  - Primary: API-routed Ollama endpoint (self-hosted via tunnel/reverse proxy).
  - Optional convenience mode: browser direct local Ollama after explicit user opt-in + connectivity test.
  - Optional (BYOK): OpenAI-compatible, Anthropic-compatible, HuggingFace-compatible.

## 4.2 Data Flow (Chat)
1. Client sends prompt to `/v1/chat/stream` with conversation context.
2. API authenticates JWT, resolves user settings, checks privacy mode and limits.
3. API resolves provider routing: Ollama first unless user configuration selects otherwise.
4. API composes bounded prompt with memory retrieval and style policy.
5. Model output streams tokens + sanitized trace events.
6. Conversation and telemetry are persisted.
7. Feedback events later update learning profile and prompt policy weights.

## 4.3 Operating Modes
Mode defaults are explicit to reduce routing/privacy ambiguity:
- `local_first`: Ollama-first, `privacy_mode=local_only`, no cloud fallback calls allowed.
- `hosted_ollama`: API routes to hosted/tunneled Ollama, `privacy_mode=standard`, cloud fallback optional.
- `byok_cloud`: user-supplied provider keys enabled, fallback order configurable, local fallback optional.

## 5. API Contracts
All routes are under `/v1` and require JWT except health endpoints.

## 5.1 Chat
### `POST /chat/stream`
Purpose:
- Stream assistant tokens and trace events.

Request body:
```json
{
  "conversation_id": "optional-uuid",
  "message": "string",
  "provider_preference": "auto|ollama|openai|anthropic|huggingface",
  "model": "optional-model-id",
  "temperature": 0.2,
  "max_tokens": 1024
}
```

Stream event types:
- `token`
- `trace_summary`
- `usage`
- `final`
- `error`

Behavior:
- Enforces per-user and per-IP limits.
- Applies privacy mode (`local_only` blocks cloud providers).
- Returns actionable provider errors without exposing secrets.

### `Trace Event Schema` (SSE)
Each trace event must include:
```json
{
  "run_id": "uuid",
  "timestamp": "ISO-8601",
  "event_type": "policy_check|retrieval|routing|generation|guardrail|finalize",
  "duration_ms": 12,
  "provider": "ollama|openai|anthropic|huggingface",
  "model": "string",
  "retrieval_hits": 3,
  "token_in": 1200,
  "token_out": 240,
  "status": "ok|warn|blocked",
  "message": "safe summary"
}
```

### `POST /chat/feedback`
Purpose:
- Store explicit feedback signals for learning loop.

Request body:
```json
{
  "conversation_id": "uuid",
  "message_id": "uuid",
  "score": 1,
  "signal_type": "thumbs_up",
  "reason": "optional string"
}
```

Response:
- `202 Accepted` with feedback event id.

## 5.2 Memory
### `GET /memory/graph`
Purpose:
- Return user memory nodes and edges with relevance.

Query params:
- `conversation_id` (optional)
- `limit_nodes` (default 200)
- `min_confidence` (default 0.35)

Response body:
```json
{
  "nodes": [
    {
      "id": "node_id",
      "label": "string",
      "type": "entity|topic|preference",
      "confidence": 0.92,
      "relevance": 0.81,
      "first_seen_at": "ISO-8601",
      "last_seen_at": "ISO-8601"
    }
  ],
  "edges": [
    {
      "id": "edge_id",
      "source": "node_id",
      "target": "node_id",
      "relation": "mentions|prefers|related_to",
      "confidence": 0.79,
      "weight": 0.66,
      "last_seen_at": "ISO-8601"
    }
  ]
}
```

## 5.3 Settings - Providers (BYOK)
### `GET /settings/providers`
Returns provider connection status without secrets.

Response body:
```json
{
  "providers": [
    {
      "provider": "openai",
      "status": "connected|missing|invalid|error",
      "fingerprint_suffix": "a1b2",
      "last_validated_at": "ISO-8601",
      "default_model": "gpt-4o-mini"
    }
  ],
  "fallback_order": ["ollama", "openai"],
  "local_only": false
}
```

### `POST /settings/providers/{provider}/key`
Stores or rotates user API key.

Request body:
```json
{
  "api_key": "secret",
  "default_model": "optional",
  "validate_now": true
}
```

Behavior:
- Encrypts key at rest.
- Stores fingerprint suffix only for display.
- Emits immutable audit event (`created` or `rotated`).

### `DELETE /settings/providers/{provider}/key`
Revokes provider key.

Behavior:
- Deletes encrypted key, invalidates provider cache, emits `deleted` audit event.

### `POST /settings/providers/{provider}/validate`
Validates existing key with low-cost provider ping.

Response body:
```json
{
  "provider": "openai",
  "valid": true,
  "status": "connected",
  "checked_at": "ISO-8601"
}
```

## 5.4 Settings - Profile
### `GET /settings/profile`
Returns user defaults and safety settings.

### `PATCH /settings/profile`
Request body:
```json
{
  "default_provider": "auto",
  "default_model": "llama3.1:8b",
  "temperature": 0.3,
  "max_tokens": 1024,
  "style_pref": "concise",
  "privacy_mode": "standard|local_only",
  "retention_days": 180,
  "fallback_order": ["ollama", "openai"]
}
```

Validation rules:
- `temperature` in `[0.0, 1.0]`.
- `max_tokens` bounded by server global cap.
- `retention_days` minimum 1, maximum 3650.

## 5.5 Data Governance
### `POST /data/export`
- Queues full user export job and returns job id.

### `DELETE /data/account`
- Deletes all user SQL, vector, and cache artifacts.
- Returns deletion receipt id for audit trail.

## 6. Schema Contracts
## 6.1 UserSettings
Fields:
- `user_id`
- `default_provider`
- `default_model`
- `temperature`
- `max_tokens`
- `style_pref`
- `privacy_mode`
- `retention_days`
- `fallback_order_json`
- `created_at`
- `updated_at`

## 6.2 ProviderKey
Fields:
- `user_id`
- `provider`
- `encrypted_key`
- `key_fingerprint`
- `status`
- `last_validated_at`
- `created_at`
- `updated_at`

Notes:
- Unique key on (`user_id`, `provider`).
- `encrypted_key` never returned in API responses.

## 6.3 Conversation
Fields:
- `id`
- `user_id`
- `messages_json`
- `model_used`
- `provider_used`
- `tokens_in`
- `tokens_out`
- `latency_ms`
- `created_at`

## 6.4 FeedbackEvent
Fields:
- `id`
- `user_id`
- `conversation_id`
- `message_id`
- `score`
- `signal_type`
- `reason`
- `created_at`

## 6.5 MemoryNode and MemoryEdge
MemoryNode fields:
- `id` (deterministic hash from canonicalized label + type + user namespace)
- `user_id`
- `label`
- `type`
- `source_ref`
- `confidence`
- `first_seen_at`
- `last_seen_at`

MemoryEdge fields:
- `id` (deterministic hash from source + target + relation + user namespace)
- `user_id`
- `source`
- `target`
- `relation`
- `confidence`
- `weight`
- `source_ref`
- `first_seen_at`
- `last_seen_at`

## 6.6 LearningProfile
Fields:
- `user_id`
- `prompt_policy_weights_json`
- `recent_score_window_json`
- `last_retrain_at`
- `last_micro_update_at`
- `bounds_json`

## 7. Settings UX Specification (BYOK)
## 7.1 Settings > Providers
Provider cards for:
- Ollama
- OpenAI-compatible
- Anthropic-compatible
- HuggingFace-compatible

Each card includes:
- `Connect Key`
- `Validate`
- `Rotate`
- `Remove`
- `Status`

## 7.2 Key Handling UX
- User pastes key once.
- UI never displays full key again.
- UI shows masked state and `fingerprint_suffix` only.
- API never returns plaintext keys.

## 7.3 Routing and Fallback UX
- User sets fallback order.
- User sets default model per provider.
- Failure shows scoped messages (`invalid key`, `quota exceeded`, `provider unavailable`).
- Optional local fallback toggle is controlled by `fallback_order` + `privacy_mode`.

## 7.4 Privacy UX
- `local_only` mode disables all cloud provider calls even if keys exist.
- Banner clearly indicates local-only enforcement.

## 7.5 Onboarding UX
First-run wizard sequence:
1. Verify Ollama connectivity.
2. Optional add-one-provider step for BYOK cloud fallback.
3. Choose response style and default model.
4. Start first chat.

## 8. Self-Learning Engine (v1)
## 8.1 Signals
Scoring inputs:
- Explicit: thumbs up/down and optional reason.
- Behavioral: follow-up re-ask rate, thread continuation, latency-adjusted engagement proxy.

## 8.2 Update Cadence
- Micro-updates: applied after explicit feedback events.
- Retraining: weekly scheduled policy retrain.

## 8.3 Allowed Changes and Safety Bounds
Learning engine v1 is restricted to ranking and selection:
- Allowed: prompt template ranking, retrieval `top_k` ranking, provider/model route ranking.
- Not allowed: automatic changes to security policies, tool permissions, or hard guardrails.
- Not allowed: silent prompt/policy text mutation without versioning.

Bounded runtime adjustments:
- Temperature adjustment bound per update: max delta 0.1 within configured min and max.
- Context window adjustment remains inside configured min and max.
- Any policy artifact change increments a policy version and is reversible.

## 8.4 Output Control
- Learning system emits structured recommendations.
- Runtime applies only recommendations that pass safety validator.
- Prompt/policy version promotion to production requires explicit human approval.

## 9. Security Specification
## 9.1 Authentication and Authorization
- JWT verification includes issuer, audience, expiration, and signature.
- Optional revocation check via cache-backed denylist.
- All routes enforce user scoping from auth context, never from client-provided user id.
- Tenant isolation is app-enforced (not database-native RLS): every query path must include mandatory `user_id` filtering.

## 9.2 Encryption and Secrets
Envelope encryption is the single cryptographic approach for v1:
- Per-user DEK encrypts sensitive payloads.
- KEK wraps DEKs and lives in environment-managed secret manager/KMS.
- KEK rotation quarterly; re-wrap job rotates active DEKs without plaintext persistence.
- Secrets never stored in source control or logs.

Encrypted columns/fields:
- `ProviderKey.encrypted_key` (required).
- Conversation raw text at rest (optional by mode; required in `byok_cloud` mode).
- Sensitive memory payload text in Qdrant payload metadata (if stored).

Compromise response:
- Force key rotation, invalidate old wraps, and emit incident audit event.

## 9.3 Abuse and Injection Controls
- Route-specific limits (per-user and per-IP).
- Input validation using strict Pydantic schemas.
- Prompt and ingestion sanitization with deny rules for known injection patterns.

## 9.4 Browser and API Hardening
- CORS strict allowlist.
- CSP with nonce-based script policy.
- CSRF protection for state-changing browser requests.
- Security headers: HSTS, X-Content-Type-Options, X-Frame-Options.

## 9.5 Privacy and Data Governance
- Retention jobs enforce `retention_days` policy.
- Export and delete operations are auditable with receipt ids.
- Raw chain-of-thought is not stored or returned.

## 9.6 Immutable Audit Events
Audit event types:
- `provider_key_created`
- `provider_key_validated`
- `provider_key_rotated`
- `provider_key_deleted`
- `data_export_requested`
- `account_deleted`

Required metadata:
- `event_id`
- `user_id`
- `event_type`
- `occurred_at`
- `ip_hash`
- `request_id`

## 10. Execution Plan
## Phase A - Spec and Scaffolding
Definition of done:
- Repo structure exists for frontend/backend/shared.
- Env templates documented for local, staging, prod.
- API and schema contracts documented in code and docs.

## Phase B - Auth and Core Chat
Definition of done:
- JWT middleware and tenant isolation enforced.
- `/v1/chat/stream` functional with Ollama.
- Basic usage telemetry persisted.
- Automated negative tests prove user A cannot read user B data via API or DB access paths.

## Phase C - BYOK Settings APIs
Definition of done:
- Provider key store/update/delete/validate routes implemented.
- Encryption and audit event pipeline active.
- Settings UI provider cards operational.

## Phase D - Persistence and Feedback
Definition of done:
- Conversations persisted with token and latency metadata.
- `/v1/chat/feedback` persists events idempotently.
- Initial scoring pipeline computes per-user quality signal.

## Phase E - Memory Graph
Definition of done:
- Entity and relation extraction pipeline implemented.
- Memory nodes and edges persisted with confidence scores.
- `/v1/memory/graph` powers Brain view with relevance filtering.

## Phase F - Learning Profile
Definition of done:
- LearningProfile updates from micro-feedback.
- Weekly retrain task updates bounded policy weights.
- Runtime consumes validated policy recommendations.

## Phase G - Hardening and Release Gates
Definition of done:
- Security and reliability test suites pass.
- Observability dashboards and alerts configured.
- Release checklist approved for staging to production.

## 11. Test Plan and Acceptance Criteria
1. Auth isolation: user A cannot read/write user B resources.
2. API key lifecycle: add/validate/rotate/revoke with no plaintext leakage.
3. Chat fallback: provider failure follows configured fallback or local-only block.
4. Learning loop: feedback changes policy inside bounds.
5. Memory graph determinism: same canonical input yields stable node/edge ids.
6. Security abuse: malformed JWT, injection payloads, and bursts are blocked.
7. Streaming resilience: reconnect, timeout, and duplicate feedback handling are correct.
8. Privacy mode: local-only guarantees zero cloud provider calls.
9. Data governance: export completeness and delete completeness validated.
10. E2E onboarding: first-run wizard reaches successful first response and graph update.

## 12. Operations and Rollout
## 12.1 Environments
- Local, staging, production with isolated credentials and data stores.

## 12.2 Release Gates
- Security suite pass.
- E2E suite pass.
- Performance target met (p95 latency threshold set by environment).
- Zero critical vulnerabilities in dependency/container scans.
- Cross-tenant negative tests must pass for all user-scoped endpoints.

## 12.3 Telemetry
Track:
- Request id, user id hash, route, status.
- Provider latency and error class.
- Token usage in/out.
- Key validation outcomes.
- Learning score trend and policy revision id.

## 12.4 Incident Readiness
Playbooks:
- Provider outage and fallback behavior.
- Key compromise response and forced rotation.
- User-facing status communication workflow.

## 13. Cost and Platform Constraints
- v1 targets free-tier friendly deployment.
- All free-tier quotas are treated as non-guaranteed.
- Alerts fire before quota exhaustion for critical services.

## 13.1 Budget and Hard Limits (v1 defaults)
- Max requests/day per user: 500.
- Max requests/min per IP: 60.
- Max conversation messages retained per user: 25,000 (oldest-first compaction).
- Max memory nodes per user: 10,000.
- Max memory edges per user: 40,000.
- Max vector storage per user: 150 MB logical budget in Qdrant.
- Audit retention: 90 days hot, 365 days cold export only.
- Export artifact retention: 24 hours.

## 14. Baseline Repository Structure
```text
nexus/
|-- frontend/
|   |-- app/
|   |   |-- arena/
|   |   |-- brain/
|   |   `-- settings/
|   |-- components/
|   `-- lib/
|-- backend/
|   |-- api/
|   |   |-- chat.py
|   |   |-- memory.py
|   |   |-- settings.py
|   |   `-- data.py
|   |-- core/
|   |   |-- auth.py
|   |   |-- security.py
|   |   `-- provider_router.py
|   |-- ml/
|   |   |-- scorer.py
|   |   |-- graph_builder.py
|   |   `-- policy_optimizer.py
|   `-- db/
|       |-- models.py
|       `-- migrations/
`-- .github/
    `-- workflows/
```

## 15. Final Statement
This blueprint is the authoritative v1 spec for implementation. Any v1 change that affects API contracts, schema contracts, security controls, or learning bounds requires an explicit blueprint update and review.

## 16. Change Log (Living)
Update policy:
- Every blueprint-affecting decision must add a new entry in this section on the same day it is made.
- Entries must include date, owner, scope, decision summary, and reason.
- Do not rewrite historical entries; append only.

### 2026-02-15 - Codex - Blueprint Hardening Round 2
Scope:
- Runtime architecture, transport, security controls, learning guardrails, operations budgets.

Changes:
- Set API-routed Ollama as the primary inference path.
- Set browser direct-to-local Ollama as optional opt-in mode only.
- Locked v1 transport to SSE only.
- Clarified tenant isolation as app-enforced (not DB-native RLS).
- Added operating modes (`local_first`, `hosted_ollama`, `byok_cloud`).
- Added trace event schema for sanitized timeline events.
- Restricted learning engine to ranking/selection changes with policy versioning and explicit promotion.
- Consolidated crypto guidance into envelope encryption + rotation/re-wrap policy.
- Added cross-tenant negative tests as release gates.
- Added explicit v1 budget/limit defaults.

Reason:
- Reduce ambiguity and hidden risk while keeping v1 scope controlled and launchable on free-tier constraints.

### 2026-02-15 - Codex - Execution Checkpoint (Phase D Prototype)
Scope:
- Chat and feedback implementation behavior in this repository scaffold.

Changes:
- Implemented file-backed conversation persistence for `/v1/chat/stream`.
- Implemented idempotent feedback ingestion for `/v1/chat/feedback`.
- Added micro-update learning profile score window and average score calculation.
- Added Arena UI feedback controls (thumb up/down) connected to feedback API.

Reason:
- Complete the next execution step from the blueprint with measurable progress toward Phase D definition of done.

### 2026-02-15 - Codex - Full Scaffold Completion (Phases A-G Prototype)
Scope:
- End-to-end implementation sweep across API, UI, persistence, tenancy controls, telemetry, and tests.

Changes:
- Replaced JSON response chat endpoint with SSE streaming (`token`, `trace`, `usage`, `final` events).
- Implemented app-enforced tenant scoping using authenticated user header context (`x-user-id`) across all routes.
- Implemented persistent store for conversations, feedback events, learning profile, memory graph, telemetry, audit events, and limits.
- Implemented privacy mode enforcement that blocks cloud provider routing under `local_only`.
- Implemented provider key lifecycle with encrypted-at-rest storage in the prototype persistence layer.
- Implemented deterministic memory extraction/update during chat runs and served graph from persisted state.
- Implemented ops metrics endpoint and dashboard (`/ops`) for telemetry/audit visibility.
- Added automated test suite covering tenant isolation, feedback idempotency, privacy mode routing behavior, and memory graph consistency.
- Removed legacy mock-data path and updated docs to reflect live scaffold behavior.

Reason:
- Satisfy the request to complete all blueprint steps in the current repository as an executable prototype with validated behavior.

### 2026-02-15 - Codex - Theme Integration from External Concept
Scope:
- Frontend visual system updates using provided `nexus_concept.html` design language.

Changes:
- Replaced global visual tokens with concept-aligned palette, glow system, and glass surfaces.
- Switched typography stack to Syne + Space Mono for brand fidelity.
- Added animated grid background, neon orb lighting, and ambient particle canvas.
- Updated navigation and core panel styling to match terminal-cockpit aesthetic.
- Preserved existing app behavior and route contracts while applying theme changes.

Reason:
- Align product presentation with preferred concept aesthetic while keeping implementation and security behavior unchanged.

### 2026-02-15 - Codex - Ollama Streaming + Model Switching Fix
Scope:
- Arena streaming pipeline, Ollama integration, settings model controls, diagnostics, and test coverage.

Changes:
- Replaced placeholder reply behavior with real streamed Ollama `/api/chat` NDJSON forwarding over SSE.
- Added structured runtime logs for request intake, routing policy, upstream Ollama call, first chunk, token count, completion, and errors.
- Added robust SSE error semantics (`error` + `done { ok:false }`) and removed silent placeholder masking on upstream failures.
- Added user-scoped Ollama model discovery endpoint (`/api/v1/providers/ollama/models`) using `/api/tags`.
- Added diagnostics endpoint (`/api/v1/providers/ollama/diagnostics`) and Settings diagnostics UI controls.
- Added model/base URL controls in Settings (`default_model`, `ollama_base_url`) with persistence and refresh flow.
- Added Arena active model display and live error surfacing from stream events.
- Added automated tests for model listing, token streaming, model-not-found errors, and tenant-scoped base URL/model isolation.

Reason:
- Resolve “no reply tokens” failure mode, provide explicit operator visibility, and support reliable model switching across local or custom Ollama hosts.

### 2026-02-15 - Codex - Arena Compare Mode (Multi-Model + Multi-Persona)
Scope:
- Arena UX, compare streaming API, persona registry, feedback signals, SSE robustness, and tests.

Changes:
- Added compare SSE endpoint with multiplexed lane events: `POST /api/v1/arena/compare/stream`.
- Added lane-level token, trace, done, and error events with single shared SSE stream and `laneId`.
- Added SSE heartbeat (`: ping`) and anti-buffer headers (`X-Accel-Buffering: no`) for proxy robustness.
- Added persona registry endpoint (`GET /api/v1/personas`) with versioned safe system prompts.
- Added arena feedback endpoint (`POST /api/v1/arena/feedback`) and persisted compare learning signals.
- Upgraded Arena UI with mode switch (Single/Compare), contender selection (2-3 lanes), per-lane model + persona, side-by-side streamed lanes, per-lane rating, and winner selection.
- Added compare-mode tests for 2-lane streaming, partial lane failure tolerance, persona application, and unknown model rejection messaging.

Reason:
- Elevate Arena into a true battleground workflow where models/personas compete live while preserving v1 guardrails and observability.
