# Map Pack IDs through per-Collection provenance and let local edits win on re-import

Authors choose the IDs inside a **Pack**, but OpenStudy never uses them as its own record IDs. Each **Collection** records which of its records came from which **Pack**, and re-importing a **Pack** uses that record to update them. Fields the **User** hasn't changed since the last import are updated. Fields the **User** has edited are kept and reported as conflicts.

OpenStudy's record IDs are unique across the whole **Instance**, so using a **Pack**'s IDs directly would make two **Users** importing the same **Pack** collide.

## Considered Options

- **Using Pack IDs as record IDs**: The simplest repeatable import, but unsafe with more than one **User**. Changing every table to a composite key to allow it would affect sync, the API, and all existing data.
- **Reusing the Anki import provenance**: Avoids new tables, but mixes two identity schemes with different rules, and a **Pack** also covers **Note Types** and settings that Anki has no equivalent for.
- **Letting the Pack win on re-import**: Predictable for authors, but silently discards the learner's corrections.

## Consequences

- Each **Pack** carries its own ID, so two **Packs** that use the same **Note** ID do not overwrite each other.
- **Notes** missing from a newer version are listed, and are moved to **Trash** only if the **User** chooses. Existing **Scheduling State** and **Reviews** are kept.
- The importer has to remember what it last imported for each field, not just the ID, to tell a local edit from an outdated value.

Decision details: [Decide opt-in BYOK / local AI grading & portable JSON Packs](https://github.com/soodoh/openstudy/issues/378).
