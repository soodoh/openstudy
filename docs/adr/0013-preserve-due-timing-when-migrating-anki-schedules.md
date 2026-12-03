# Preserve due timing when migrating Anki schedules

At the Anki package boundary, preserve a **Card**’s recoverable queue and due timing independently of its FSRS memory state. Translate compatible memory, replay eligible **Reviews**, or estimate from source scheduling evidence, but do not recalculate due dates at import: immediately applying FSRS to the backlog would make the first day’s workload unpredictable. FSRS takes over at the next scheduling action; a merge keeps local state and history unless the **User** opts in and the incoming timeline does not conflict.

Decision details: [Specify .apkg/.colpkg import/export fidelity & migration edge cases](https://github.com/soodoh/openstudy/issues/15#issuecomment-7375987032).
