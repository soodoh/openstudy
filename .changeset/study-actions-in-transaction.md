---
"openstudy": patch
---

The study screen's Bury, Suspend, Set Due Date, Reset and Delete to Trash, and their Undo, are now planned on the Instance inside the write transaction.

- Undoing Bury or Suspend lifts only the burial or suspension and keeps any later change to the Card. Siblings that were already buried or suspended are left as they were. Suspending a buried Sibling still ends its burial, and Undo does not bury it again.
- Bury, Suspend and their Undo no longer make offline browsers download the whole Collection again.
