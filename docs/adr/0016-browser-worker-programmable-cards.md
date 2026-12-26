# Run programmable card scripts only in a browser Worker and keep Card generation declarative

Post-v1 programmable **Note Types** run their `prepare`, `grade`, and `generator` scripts in QuickJS-WASM inside a host-managed browser Web Worker, both online and offline, and never on the **Instance**. **Card** generation stays declarative: a script cannot decide which **Cards** a **Note** produces. Built-in interactive **Note Types** (`mcq`, `match`, `order`, `numeric`, `math`, `free`, `draw`) are native TypeScript behind one new `interactive` runtime kind, separate from `standard` and `programmable`.

We chose this because an **Instance** is shared by several **Users**, so one **User**'s script must not be able to exhaust its CPU or memory, and because **Collection** commands generate **Cards** inside synchronous `bun:sqlite` transactions that cannot wait for an async script.

## Considered Options

- **Running scripts on the server, as Etude does**: Keeps grading in one place, but exposes a multi-user **Instance** to untrusted code and lets server and browser results drift apart. Offline study would need the browser runtime anyway.
- **Running scripts inside the card iframe**: Needs no Worker, but puts private fields and the answer key where template code can read them.
- **Scripted Card generation (Etude's `facesWhen`)**: More expressive, but breaks synchronous transactions, **Orphaned Card** reconciliation, and offline **Note** authoring.
- **Building the interactive types as scripts, or adding them to `standard`**: Scripts would make common question types depend on QuickJS. Extending `standard` would end its lossless mapping to Anki templates.

## Consequences

- The **Instance** checks a script's size and structure when it is saved but never executes it, so it cannot vouch for a script's grading result. The learner still chooses every rating (ADR-0004).
- Deployments that set their own CSP must allow `'wasm-unsafe-eval'` for the host app.
- `.apkg`/`.colpkg` export turns `interactive` **Note Types** into static question-and-answer templates and omits `programmable` ones. Both are reported to the **User**.

Decision details: [Decide programmable cards (QuickJS-WASM) & extended interactive Note Types](https://github.com/soodoh/openstudy/issues/376).
