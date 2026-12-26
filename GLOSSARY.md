# OpenStudy

The core spaced-repetition domain for OpenStudy, an open-source, self-hostable, multi-user web/PWA flashcard application.

## Language

### Ownership & Organization

**Instance**:
An independently administered OpenStudy service and the authority for its **Users** and their **Collections**.
_Avoid_: Host, Container

**User**:
An authenticated person with an isolated **Collection** on an OpenStudy **Instance**.
_Avoid_: Account, Profile, Tenant

**Collection**:
The complete, isolated set of study data and collection-wide preferences belonging to a single **User**.
_Avoid_: Workspace, Profile, Vault

**Personal Access Token (PAT)**:
A revocable, scoped bearer secret a **User** creates (shown once, stored only as a hash) so scripts can call the public REST API (`/api/v1`) on their **Collection**; it never acts as a browser session, and it stops working when revoked, expired, or its **User** is disabled.
_Avoid_: API Key, Session Token

**Deck**:
A named node in a **User**'s hierarchical tree of study containers that holds **Cards**.
_Avoid_: Folder, Category

**Home Deck**:
The canonical **Deck** to which a **Card** permanently belongs, unchanged when the **Card** is temporarily studied in a **Filtered Deck**.
_Avoid_: Original Deck, Base Deck

**Filtered Deck**:
A dynamic, search-backed study container that temporarily pulls **Cards** for focused or cram study without altering their **Home Deck**.
_Avoid_: Cram Deck, Virtual Deck, Smart Deck

**Deck Preset**:
A reusable, named configuration of spaced-repetition parameters, daily limits, and weekday load-balancing rules explicitly assigned to one or more **Decks**.
_Avoid_: Deck Options, Options Group, Config

**Exam Deadline**:
An optional target date and lead-time margin attached to a **Deck** (applying to its descendant subdecks unless overridden) that caps review intervals ahead of an exam.
_Avoid_: Due Date, Goal, Milestone

**Tag**:
A hierarchical, `::`-delimited label attached to a **Note** and shared across all of its **Cards**.
_Avoid_: Label, Category, Flag

### Offline Work

**Pending Change**:
A change to a **Collection** saved on a device but not yet accepted by its Instance. It remains pending if it needs the **User** to resolve a conflict.
_Avoid_: Draft

**Unsupported Pending Change**:
A queued **Pending Change** whose envelope this version of OpenStudy cannot read, usually saved by a newer version before a rollback. It never uploads from this version. It blocks offline ratings until a newer version uploads it or the **User** discards it in Sync Hub.

**Reseed**:
A trusted browser replaces its local **Collection** replica with a full download, because its checkpoint can't be brought forward from recorded replica history.
_Avoid_: Resync, Full sync

### Content & Card Generation

**Note**:
A structured content unit owned by a **User**, consisting of named field values and tags governed by a single **Note Type**.
_Avoid_: Item, Fact, Flashcard

**Note Type**:
A definition governing a **Note**'s field schema, shared styling, runtime kind, and rules for generating **Cards**.
_Avoid_: Model, Card Type, Schema

**Card Template**:
A single card-generating rule within a **Note Type** that produces one or more **Cards** from a **Note**.
_Avoid_: Face, Card Type, Layout

**Card**:
An individual schedulable study unit generated from one **Note** and assigned to one **Home Deck**.
_Avoid_: Flashcard (when referring to a **Note**), Prompt

**Occlusion Group**:
One or more mask shapes sharing a stable identity on an Image Occlusion **Note** field that generate a single **Card** and preserve its identity across shape or base-image edits.
_Avoid_: Mask Set, Shape Group

**Orphaned Card**:
A **Card** whose generating **Card Template**, cloze ordinal, or **Occlusion Group** no longer produces output after a **Note** edit; moved to **Trash** rather than auto-deleted, and reactivated with its **Scheduling State** intact if restored before purge.
_Avoid_: Empty Card, Leftover Card, Dead Card

**Trash**:
A per-**Collection** soft-delete holding area for deleted **Notes**, **Cards**, **Decks**, and **Orphaned Cards** awaiting manual restoration or scheduled permanent purge while pinning referenced **Media Assets** and preserving historical **Reviews**.
_Avoid_: Recycle Bin, Archive, Graveyard

**Media Asset**:
An immutable file (such as an image, audio clip, video, or template font) belonging to one **Collection** that can be referenced by multiple **Notes** or **Note Types**. Its identity is independent of its original filename, which is retained for archive export.
_Avoid_: Attachment, Blob, Media File

**Pack**:
A portable, versioned bundle of **Decks**, **Notes**, **Note Types**, and their **Media Assets** that can be imported into a **Collection** repeatedly without duplicating content. It never contains a learner's **Scheduling State**, **Attempts**, or **Reviews**.
_Avoid_: Bundle, Deck Package, Shared Deck

### Study & Scheduling

**Scheduling State**:
The current mutable spaced-repetition state of a **Card**, including its study queue, due timing, FSRS memory parameters, step progress, and suspension or burial status.
_Avoid_: Progress, Card Data

**Attempt**:
A single learner interaction with a **Card**—capturing the prompt seed, submitted answer, and any automated grading result—decoupled from spaced-repetition rating.
_Avoid_: Submission, Trial

**Grading Mode**:
How an **Attempt** is assessed before the learner chooses a rating: manual, script, AI, or hybrid (script first, AI only when the script can't decide). A **Note Type** declares the modes it supports, and a **Deck** may select among them.
_Avoid_: Grader, Answer Mode, Scoring Mode

**Review**:
An immutable, append-only record of a rated or logged spaced-repetition event on a **Card**, optionally linked to an **Attempt**, retained for lifetime statistics even if the **Card** or **Note** is deleted.
_Avoid_: Revlog, Rating Event

**Study Day**:
A calendar day bounded by a **User**'s timezone and daily rollover hour, used to group interday due dates, daily limits, and burial expiry without clock or DST drift.
_Avoid_: Rollover Day, Day Offset

**Rating Admission**:
The check that the Study Queue for the target **Deck** would have offered a **Card** at the answer time. Both online and offline ratings must pass it, except ratings inside a **Filtered Deck**.
_Avoid_: Rating Eligibility

**Sibling**:
Another **Card** generated from the same **Note**, eligible for cross-deck burial during study so related prompts are not reviewed on the same **Study Day**.
_Avoid_: Related Card, Twin

**Leech**:
A **Card** whose review lapse count has crossed its **Deck Preset**'s threshold, triggering a `leech` **Tag** on its **Note** and optional automatic suspension.
_Avoid_: Problem Card, Stuck Card

**Easy Day**:
A weekday configured with a reduced review-load weight in a **Deck Preset**, shifting eligible due dates within the FSRS fuzz window toward lighter days.
_Avoid_: Rest Day, Load Balance Day

**Young Card**:
A `review`-state **Card** whose scheduled interval is under 21 days, or a historical `review`-kind **Review** taken from a pre-review scheduled interval under 21 days.
_Avoid_: Learning Card, New Review Card

**Mature Card**:
A `review`-state **Card** whose scheduled interval is 21 days or more, or a historical `review`-kind **Review** taken from a pre-review scheduled interval of 21 days or more.
_Avoid_: Mastered Card, Learned Card

**True Retention**:
The pass rate (`Hard`, `Good`, or `Easy`) across non-undone, interday `review`-kind **Reviews**—excluding learning, relearning, cram, manual, rescheduled, and proven same-day repeat reviews—used to compare actual recall against a **Deck Preset**'s desired retention.
_Avoid_: Accuracy, Overall Pass Rate

**Retrievability**:
The FSRS-6 estimated probability that a **Card** with initialized memory will be recalled on the current **Study Day**, evaluated from its Stability, its **Deck Preset** decay, and elapsed **Study Days** since its last **Review**.
_Avoid_: Recall Score, Memory Strength
