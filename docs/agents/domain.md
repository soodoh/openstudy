# Domain Docs

How the engineering skills should consume this repo's domain documentation when exploring the codebase.

## Before exploring, read these

- **`GLOSSARY.md`** at the repo root, or
- **`GLOSSARY-MAP.md`** at the repo root if it exists: it points at one `GLOSSARY.md` per context. Read each one relevant to the topic.
- **`docs/adr/`**: read ADRs that touch the area you're about to work in. In multi-context repos, also check `src/<context>/docs/adr/` for context-scoped decisions.

If any of these files don't exist, **proceed silently**. Don't flag their absence; don't suggest creating them upfront. The `/domain-modeling` skill (reached via `/grill-with-docs` and `/improve-codebase-architecture`) creates them lazily when terms or decisions actually get resolved.

## File structure

Single-context repo (most repos):

```
/
├── GLOSSARY.md
├── docs/adr/
│   ├── 0001-event-sourced-orders.md
│   └── 0002-postgres-for-write-model.md
└── src/
```

Multi-context repo (presence of `GLOSSARY-MAP.md` at the root):

```
/
├── GLOSSARY-MAP.md
├── docs/adr/                          ← system-wide decisions
└── src/
    ├── ordering/
    │   ├── GLOSSARY.md
    │   └── docs/adr/                  ← context-specific decisions
    └── billing/
        ├── GLOSSARY.md
        └── docs/adr/
```

## Use the glossary's vocabulary

When your output names a domain concept (in an issue title, a refactor proposal, a hypothesis, a test name), use the term as defined in `GLOSSARY.md`. Don't drift to synonyms the glossary explicitly avoids.

If the concept you need isn't in the glossary yet, that's a signal: either you're inventing language the project doesn't use (reconsider) or there's a real gap (note it for `/domain-modeling`).

## Flag ADR conflicts

If your output contradicts an existing ADR, surface it explicitly rather than silently overriding:

> _Contradicts ADR-0007 (event-sourced orders), but worth reopening because…_

## Blueprint & ADR index

Use this index during exploration instead of crawling GitHub issues to locate settled design decisions:

| Area                                   | Local ADRs                                               | Blueprint issue (`soodoh/openstudy`) |
| -------------------------------------- | -------------------------------------------------------- | ------------------------------------ |
| Auth, OIDC & Instance Admin            | `docs/adr/0001-bind-oidc-users-to-issuer-and-subject.md` | `#7`                                 |
| Monorepo, Pure-Bun Testing & Releases  | `docs/adr/0002-pure-bun-testing-stack.md`                | `#8`                                 |
| Core Domain Model & Glossary           | `GLOSSARY.md`, `docs/adr/0003..0005`                     | `#9`                                 |
| Scheduler, Study Day, Fuzz & Undo      | `docs/adr/0006`, `docs/adr/0007`, `docs/adr/0015`        | `#10`                                |
| Storage, Local Volume & Media          | `docs/adr/0008`                                          | `#11`                                |
| Offline Replica & Command Sync         | `docs/adr/0009`                                          | `#12`, `#18`                         |
| Card Runtime, Sandbox & Rich Authoring | `docs/adr/0010`, `docs/adr/0011`                         | `#13`                                |
| Public REST API & PATs                 | `docs/adr/0009`                                          | `#14`                                |
| `.apkg` / `.colpkg` Interop            | `docs/adr/0003`, `docs/adr/0013`                         | `#15`                                |
| Self-Hosting Ops & Cold Restore        | `docs/adr/0008`, `docs/adr/0012`                         | `#16`                                |
| Statistics & On-Read Analytics         | `docs/adr/0014`                                          | `#17`                                |
| Core Study UX, Browser & Mobile        | —                                                        | `#19`                                |
| Post-v1 Card Runtime                   | `docs/adr/0016`                                          | `#376`                               |
| Post-v1 Scheduling & FSRS Optimization | `docs/adr/0017`                                          | `#377`                               |
| Post-v1 AI Grading                     | `docs/adr/0018`                                          | `#378`                               |
| Post-v1 JSON Packs                     | `docs/adr/0019`                                          | `#378`                               |
| Post-v1 API, CLI & MCP                 | —                                                        | `#375`                               |
