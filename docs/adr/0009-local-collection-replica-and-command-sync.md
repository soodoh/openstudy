# Replicate the Collection locally and sync domain commands

A trusted browser stores the full structured **Collection** in IndexedDB and records each local mutation with a durable **Pending Change** in the same transaction. The Instance remains authoritative: it validates and applies versioned domain commands idempotently under the same **User**, then streams canonical changes back to the device. We chose this over a review-only cache, TanStack Query mutation persistence, and generic database replication because v1 supports routine Collection changes offline without permitting last-writer-wins data loss or bypassing domain rules.

## Consequences

- The browser can search and edit the Collection after the initial download. Preparing a **Deck** adds a bounded media download, not a separate subset of editable Notes. Bulk Anki archives and identity and Instance administration stay online-only.
- Merge independent edits; preserve incompatible edits and block only their dependents. Replacing a stale replica must not erase Pending Changes. Browser eviction remains possible; only acknowledged changes are backed by the Instance.
- Server replay shares the pure scheduler. A **Review** retains its original answer time; incompatible Scheduling State or rules make it a conflict. Deterministic fuzz reproduces results for identical inputs, not for changed Easy Days load; the latter can change the final due date without invalidating the Review.
- An expired online session does not erase offline work. If revocation is confirmed, lock local access and sync. Never upload one User's changes under another User's session.

Decision details: [Decide PWA offline study & sync architecture](https://github.com/soodoh/openstudy/issues/12).
