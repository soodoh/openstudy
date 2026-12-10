---
"openstudy": patch
---

Offline sync now runs through one replica lifecycle and sync loop that unit tests drive against an in-memory replica, covering lost acknowledgements, a reseed mid-pass, a grant change mid-upload and late responses after opt-out. No behavior change.
