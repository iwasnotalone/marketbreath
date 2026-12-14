# Architecture Memory

## Project Entrypoints

- React and TypeScript enter through `src/main.tsx`.
- Express enters through `server/index.mjs`.
- Python collection and research workers live under `scripts/`.

## Research tool orchestration

PostgreSQL analysis with `agentTools` calls `runAgent` → LangGraph model/tools nodes by default. `RESEARCH_AGENT_ENGINE=legacy` selects the loop before execution. See [boundaries and rollback](../../docs/api/research-graph.md).

## Backend Modes

- `AGENT_STACK=postgres` enables the platform implementation under `server/platform/`.
- Without it, the SQLite implementation remains active.
- A task touching research, storage, login or queues must identify its mode before editing.

## Domain Notes

- Breadth history uses the current Shanghai and Shenzhen A-share universe for historical backfill and has survivor bias.
- `covered` includes up, down and flat records. `total` is the sum of up and down in the current breadth payload.
- Excluded records and actual trading dates must remain visible in validation.
