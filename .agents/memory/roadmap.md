# Multi-Agent Roadmap

## V1 Completed

- Role definitions
- Role routing metadata
- Delegation, integration and review protocols
- Task and handoff templates
- Architecture memory and decision records

## V2 Completed As A Protocol

- Task lifecycle states
- Dependency gating
- Write-scope ownership
- Failure and retry fields
- Runtime task and event locations

## Next Implementation Step

Build a small coordinator command that reads `.agents/roles.json`, validates task files, reports ready tasks and records state transitions under `.runtime/agents/`.
