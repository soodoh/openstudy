# Anki Desktop fixture

`desktop-26.09.5.apkg` is an unmodified V3 package from Anki Desktop 26.09.5 (`c2d0ab09`, macOS arm64), exported from a disposable Collection with one synthetic Basic Note, scheduling on, media off, and legacy compatibility off. It contains no account data or Media Assets.

The embedded `collection.anki21b` is a standalone SQLite database with read/write version bytes `02 02` (WAL) and a `config.KEY` column whose declared spelling is uppercase. Keep both properties when updating the fixture; archives made by OpenStudy's test writer do not reproduce them by default. See [#69](https://github.com/soodoh/openstudy/issues/69).

## Live smoke

On macOS with an installed Anki Desktop bundle containing its Python runtime, run `bun run verify:anki-desktop` (or pass the path to a different `.app`). The check logs the installed version and uses disposable unsynced Collections. Anki imports one synthetic Note and Card in each format, runs Check Database, and re-exports both. OpenStudy verifies the returned V3 records.

This is the small compatibility check for the first slice, with scheduling and media off. Use the [#69 matrix](https://github.com/soodoh/openstudy/issues/69#issuecomment-7446485476) for full scheduling, media, and rendering acceptance.

## Imported Review evidence

Use this table when changing Review Study Day stamping or detached identity. Calendar evidence for a new Review does not establish due timing, burial, or FSRS state ([ADR 0013](../../../docs/adr/0013-preserve-due-timing-when-migrating-anki-schedules.md)).

| Clock evidence                                                  | Study Day for a new Review                                                                              |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Verified V1 clock                                               | Label 24-hour days from Collection creation. Use the source offset to label day zero when known.        |
| V2, or missing/unrecognized version with usable calendar fields | Use each valid source rollover or local offset. Fill gaps with the receiving rollover or IANA timezone. |
| No usable source clock                                          | Use the receiving timezone and rollover.                                                                |

An explicit V1 clock keeps its own rule. For a retained Review, reimport keeps its saved Study Day ([ADR 0014](../../../docs/adr/0014-stamped-study-days-and-on-read-analytics.md)).

| Detached `.colpkg` history                                                                     | Card identity for Collection counts                                                                                    |
| ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| New Review for a missing source Card                                                           | Use the embedded database digest plus the source Card ID; a bare Card ID cannot identify a Card across snapshots.      |
| Every event in a reimported group matches retained anonymous provenance in the same Collection | Recover the legacy identity without rewriting Study Days or duplicating Reviews.                                       |
| New, different, or rejected event                                                              | Skip identity repair for that Card. If the rejected event cannot be attributed to a Card, skip repair for the archive. |

These checks only gate identity repair; normal import and omission handling continue.

Regression fixtures: [source clock and immutable stamps](../../../apps/web/src/server/anki-import-service.test.ts) and [detached identity, Today Summary, and baseline parity](../../db/src/stats/today-summary.test.ts).
