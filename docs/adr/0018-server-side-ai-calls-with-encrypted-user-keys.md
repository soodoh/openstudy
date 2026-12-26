# Make AI grading calls from the Instance with encrypted per-User keys and a fixed provider list

Post-v1 AI grading is off until the **Instance** admin supplies an encryption key file and a **User** opts in. Each **User**'s provider keys are stored encrypted on the **Instance**, which makes the provider calls. **Users** pick from a fixed list of providers, and only the admin can configure a custom or local model address, because a **User**-supplied URL would let them make the **Instance** send requests into its private network. Preparing a restored **Instance** deletes all stored provider keys, along with the sessions and **Personal Access Tokens** that ADR-0012 already invalidates.

## Considered Options

- **Calling providers from the browser**: Keeps keys off the **Instance**, but most providers advise against exposing keys in browsers and at least one prohibits it. Local models are also blocked in Safari and largely unreachable from phones.
- **User-supplied model URLs with address filtering**: More flexible, but filtering has to withstand DNS rebinding and redirects, and one mistake exposes the host's network.
- **One shared Instance key**: Simpler, but makes the admin pay for and answer for every **User**'s requests.
- **Keeping keys across a restore**: More convenient, but could bring back a key its **User** had already removed.

## Consequences

- An admin who controls the host can decrypt stored keys. Encryption protects database copies and backups that do not include the key file, not **Users** from their own admin.
- **Users** must enter their provider keys again after a restore.
- AI is never required to study. Offline, on error, or without consent, the learner rates the answer themselves, and an AI grade only suggests a rating.

Decision details: [Decide opt-in BYOK / local AI grading & portable JSON Packs](https://github.com/soodoh/openstudy/issues/378).
