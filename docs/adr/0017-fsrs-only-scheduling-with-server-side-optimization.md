# Keep scheduling FSRS-6 only, optimize weights on the server, and gate prerequisites only in the queue

**Scheduling State** stays FSRS-6 only, with no scripted or alternative schedulers. Post-v1 weight optimization and workload simulation run `fsrs-rs` compiled to WASM in a server-side Bun `Worker`, are online only, and never reschedule **Cards** without a separate confirmation. Opt-in prerequisite gating, driven by `concept::` and `needs::` **Tags**, affects only which **New Cards** the Study Queue offers. It is deliberately not part of **Rating Admission**.

Optimization belongs on the server because lifetime **Reviews** are never sent to the offline replica (ADR-0014). Gating stays out of **Rating Admission** because activity on another device could otherwise cause a genuine offline **Review** to be rejected on sync.

## Considered Options

- **Scripted schedulers**: Conflict with never running **User** scripts on the **Instance** (ADR-0016), with replaying offline ratings, and with Anki export.
- **Built-in Leitner or drill modes**: Deferred. **Filtered Decks** that don't reschedule already cover unrated practice without splitting statistics and schema.
- **Optimizing in the browser**: Would require downloading lifetime **Reviews**, and multithreaded WASM needs cross-origin isolation headers.
- **Native `fsrs-rs` bindings**: Faster, but tie the container image to per-architecture binaries.
- **Implicit reviews of prerequisite Cards**: One rating would change several **Cards**, which breaks single-**Card** Undo and offline sync.

## Consequences

- An offline device can rate a **New Card** whose prerequisite is no longer met. The rating is accepted, as it is for daily limits.
- Missing prerequisites and dependency cycles leave **Cards** available and show a warning, so a **Tag** mistake can't silently hide **Cards**.
- Optimization jobs need per-**User** limits on concurrency, time, and memory, because they share the **Instance** with everyone's study traffic.

Decision details: [Decide advanced scheduling (FSRS optimizer, pluggable schedulers, prerequisite DAGs, adaptive decks)](https://github.com/soodoh/openstudy/issues/377).
