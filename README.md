# NEXUS AI Website (v1 Implementation)

This repository now includes a working Next.js 15 TypeScript implementation aligned to the hardened blueprint phases.

## Implemented screens
- `/arena`: Single + Compare mode SSE streaming, side-by-side response lanes, per-lane trace, and winner feedback.
- `/brain`: D3 memory graph visualization backed by persisted conversation extraction.
- `/settings`: BYOK provider controls, model defaults, privacy mode, and retention policy.
- `/ops`: telemetry and audit counters for runtime observability.

## Implemented API routes
- `POST /api/v1/chat/stream` (SSE)
- `POST /api/v1/chat/feedback`
- `GET /api/v1/memory/graph`
- `GET /api/v1/settings/providers`
- `POST /api/v1/settings/providers/{provider}/key`
- `DELETE /api/v1/settings/providers/{provider}/key`
- `POST /api/v1/settings/providers/{provider}/validate`
- `GET /api/v1/settings/profile`
- `PATCH /api/v1/settings/profile`
- `POST /api/v1/data/export`
- `DELETE /api/v1/data/account`
- `GET /api/v1/ops/metrics`
- `GET /api/v1/providers/ollama/models`
- `GET /api/v1/providers/ollama/diagnostics`
- `POST /api/v1/arena/compare/stream`
- `POST /api/v1/arena/feedback`
- `GET /api/v1/personas`

## Security and tenancy model in this scaffold
- API routes require `x-user-id` (simulated auth context for prototype tenancy).
- Tenant isolation is enforced in server-side storage paths by `user_id`.
- BYOK keys are encrypted at rest in the local prototype store.
- Privacy mode `local_only` blocks cloud provider routing.

## Ollama integration details
- Chat streaming uses `POST {baseUrl}/api/chat` with `stream: true`.
- Model listing uses `GET {baseUrl}/api/tags`.
- Base URL and active model are user-scoped settings (`ollama_base_url`, `default_model`).
- Browser never calls Ollama directly; all Ollama calls are proxied through server routes.

## Install and switch models
```bash
ollama pull llama3.1:8b
ollama pull mistral:7b
ollama list
```

Then in `Settings`:
- Set `Ollama Base URL` (default `http://localhost:11434`).
- Click `Refresh Models`.
- Select a model and save profile.

If model is missing, chat stream emits actionable error:
- `MODEL_NOT_FOUND: Model '<name>' is not installed. Install with: ollama pull <name>`

## Persistence
- Server state is persisted to `data/nexus-store.json` via `lib/server-store.ts`.
- File includes conversations, feedback events, memory graph state, telemetry, and audit events.

## Run locally
```bash
npm install
npm run dev
```

Then open `http://localhost:3000`.

## Validation commands
```bash
npm run typecheck
npm run lint
npm run test
npm run build
```

## Automated tests implemented
- Cross-tenant feedback isolation.
- Feedback idempotency.
- Privacy mode routing block behavior.
- Memory graph deterministic term presence.

## Notes
- This is a production-shaped prototype using local file persistence.
- Next backend phase should swap file persistence for Turso/Qdrant/Redis with the same contracts.
