// Not part of the shipped runtime. Exercise the gated path in a disposable HTTPS Instance.
import { startInstance } from "./start";

await startInstance({ offlineNoteEdits: true });
