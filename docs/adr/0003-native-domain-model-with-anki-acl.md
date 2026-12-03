# Clean native domain model with an `.apkg`/`.colpkg` Anti-Corruption Layer

OpenStudy models its core entities cleanly for a multi-user web/PWA from day one—explicit parent-child **Deck** trees, Card-level **Home Deck** ownership, a distinct **Filtered Deck** concept, typed **Note** fields with structured native Image Occlusion geometry, explicit **Scheduling State**, and ID-referenced **Media Assets**—while isolating `.apkg`/`.colpkg` import and export behind an Anti-Corruption Layer (ACL) backed by explicit interop provenance (such as Anki note GUID mappings). No legacy Anki storage quirks (`\x1f`-delimited field strings, `col.crt` day offsets, `did`/`odid` deck swaps, `::` string-encoded deck hierarchy, bitmasked flags, packed `left` counters, overloaded `revlog.factor`, or SM-2 ease columns) are permitted in the native domain model.

## Considered Options

- **Anki-compatible native schema**: Mirroring Anki's Schema V18 tables directly simplifies `.apkg` pass-through, but leaks single-user SQLite encodings, polymorphic columns, and custom `COLLATE unicase` constraints across the entire application and REST API.
- **Note-owned Deck model (Etude-style `Item`/`Face`)**: Attaching deck ownership to the **Note** simplifies authoring, but causes lossy `.apkg` round-tripping whenever sibling **Cards** live in different decks or use template deck overrides.

## Consequences

- Imported custom Anki HTML/CSS/Mustache templates live cleanly as an explicit **Note Type** configuration rendered by `CardRuntime`, without distorting native built-in **Note Types**.
- Re-importing `.apkg` packages remains idempotent via isolated provenance metadata rather than overloading OpenStudy entity primary keys with Anki millisecond timestamps.
- OpenStudy-only native concepts with no Anki equivalent (**Exam Deadlines**, **Attempts**, **Trash** items, and **Orphaned Cards**) are cleanly omitted on `.apkg`/`.colpkg` export, and Anki `cards.flags` are ignored on import.
