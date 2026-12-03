# Keep SQLite and private media on one local volume

A v1 instance runs one OpenStudy container against a local persistent volume, with Drizzle over `bun:sqlite` for relational data and private files for Media Asset bytes. We chose this over PostgreSQL, dual dialects, object storage, or SQLite BLOBs to make small deployments self-contained without burdening the database with large media. The trade-off is no shared-volume replicas and a maintenance window to back up the database and media as one recovery unit.

## Consequences

- A supported restore starts with the original image and a cold copy of the entire data volume, plus separately preserved configuration and required secrets. Anki exports are for Collection portability, not instance recovery.
- Startup applies forward migrations before serving. Rollback means restoring the pre-upgrade volume with the old image, not running an old image on a newer schema.
- The filesystem is not a public media directory. SQLite tracks Collection ownership and references; OpenStudy mediates reads and keeps live references (including those in Trash) safe from cleanup.

Decision details: [Decide storage, media & self-hosting database architecture](https://github.com/soodoh/openstudy/issues/11).
