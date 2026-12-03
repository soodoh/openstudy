# Treat a cold restore as a break in access and sync history

Restoring an Instance preserves its identity but rewinds its database: access revocations and sync receipts can disappear, and a sequence number can later be reused for a different change. We require explicit host-only recovery before normal traffic resumes: invalidate restored credentials, reconcile access, and mark the restored sync history as distinct. This costs browser reseeding and integration re-enrollment, but a transparent restart could silently resurrect access or replay work that the Instance previously accepted.

Decision details: [Decide the v1 self-hosting operations contract](https://github.com/soodoh/openstudy/issues/16#issuecomment-7375848993).
