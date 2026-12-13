# Decisions

## 0001 Role And Task Artifacts

- Role definitions live in `.agents/roles/`.
- Machine-readable routing metadata lives in `.agents/roles.json`.
- Runtime task state belongs under `.runtime/agents/` and is ignored by Git.
- Sub Agents do not commit or push. The Coordinator owns integration and delivery.
