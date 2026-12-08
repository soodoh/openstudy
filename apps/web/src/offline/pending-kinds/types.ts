import type {
  Card,
  CollectionSnapshot,
  Deck,
  DomainCommandErrorCode,
  DomainCommandReceipt,
  Note,
  NoteType,
  PendingVersion,
  SupportedPendingChange,
} from "@openstudy/domain";
import type { StudySettingsRow, StudySettingsRows } from "../study-settings";
import type {
  OfflinePendingChange,
  OfflineVerifiedChange,
  PendingChangeProblem,
} from "../sync-ledger";
import type { ReviewOverlay } from "./review-overlay";

/** The saved command of one Pending Change version. */
export type PendingEdit<V extends PendingVersion = PendingVersion> = Extract<
  SupportedPendingChange,
  { version: V }
>;

/** A ledger entry whose command is of one known version. */
export type PendingEntry<E extends SupportedPendingChange = SupportedPendingChange> =
  OfflinePendingChange & { readonly edit: E };

/** A rating's local scheduling result, saved with it as `localRating`. */
export type OfflineLocalRating = NonNullable<OfflinePendingChange["localRating"]>;

/**
 * What one saved Pending Change wrote on this device, as later changes on this device read it
 * (`pending-dependencies.ts`). It is derived from the saved command and its side records, so every
 * saved entry has one; it is not `TrashFootprint`, the rows a Trash change read and wrote, which
 * is one of its inputs.
 */
export interface PendingFootprint {
  readonly notes: readonly NoteWrite[];
  readonly cards: readonly CardWrite[];
  readonly decks: readonly DeckWrite[];
  /** Study settings keys read and written (`collection.*`, `preset:<id>…`, `deck:<id>.…`). */
  readonly settings: { readonly reads: readonly string[]; readonly writes: readonly string[] };
  /** The Media Asset an upload creates. */
  readonly mediaAssetId?: string;
  /** A rating's Card and its local scheduling, for Sibling-burial reads. */
  readonly rating?: { readonly cardId: string; readonly local: OfflineLocalRating };
  /** The Cards a Note authoring change created or moved. */
  readonly authoredCards?: {
    readonly created: readonly string[];
    readonly transitioned: readonly string[];
  };
}

/** Canonical Tag keys a change set (Note authoring) or added and removed. */
export type TagWrite =
  | { readonly add: readonly string[]; readonly remove: readonly string[] }
  | { readonly set: readonly string[] };

export interface NoteWrite {
  readonly noteId: string;
  /** Note authoring: its fields, Tags and Cards. */
  readonly authored?: true;
  /** A Trash change: the Note row and its Cards' Trash state, written or read to decide them. */
  readonly rows?: true;
  readonly fields?: readonly string[];
  readonly tags?: TagWrite;
  /** Moved to Trash by a Note change. */
  readonly trashed?: true;
  /** A rating or Undo of one of its Cards. */
  readonly reviewed?: true;
}

export interface CardWrite {
  readonly cardId: string;
  /** A rating's scheduling, an Undo's restored scheduling, or a Trash change's rows. */
  readonly effect: "scheduled" | "undone" | "trash";
}

export interface DeckWrite {
  readonly deckId: string;
  readonly effect: /** A Deck change on its own Deck. */
    | "created"
    | "renamed"
    | "moved"
    /** A Deck change on the parent its Deck joined or left. */
    | "children"
    /** A Trash change: a Deck subtree moved to Trash or restored. */
    | "trashed"
    | "restored"
    /** A Card or Note Trash change: the Home Decks of the Cards it moved. */
    | "cards-moved"
    /** Settings written to the Deck. */
    | "settings";
  /** created or moved: the parent it was placed under. */
  readonly parentDeckId?: string | null;
}

/** A Sync Hub choice that writes a new operation. */
export type WriteChoice =
  | { readonly kind: "apply" }
  | { readonly kind: "merge"; readonly value: string };

/** Why a change cannot replay after a reseed. */
export interface ReseedProblem {
  readonly kind: "conflict" | "held";
  readonly message: string;
}

/** Sync Hub's view of an attempted change or of the Instance's current value. */
export type ChangeView =
  | { readonly shape: "text"; readonly text: string }
  | {
      readonly shape: "note";
      readonly noteTypeName?: string;
      readonly fields: Readonly<Record<string, string>>;
      readonly tags: readonly string[];
      /** A line after the Note content. */
      readonly footer?: string;
    }
  | { readonly shape: "study-settings"; readonly rows: readonly StudySettingsRow[] }
  /** Text naming Decks by path; Sync Hub passes paths that include Decks made on this device. */
  | { readonly shape: "deck"; text(deckPaths?: ReadonlyMap<string, string>): string };

/** What Sync Hub shows of a saved change. */
export interface ChangeDescription {
  /** What this device attempted (the original when a resolution is proposed). */
  readonly attempt: ChangeView;
  /** A proposed merged edit that differs from the attempt. */
  readonly proposed?: ChangeView;
  /** Advice shown with a conflict. */
  readonly hint?: string;
}

/** Working copies of the rows the local view rebuilds from; a kind's `project` changes them. */
export interface OverlayRows {
  readonly notes: Map<string, Note>;
  readonly cards: Map<string, Card>;
  readonly decks: Map<string, Deck>;
  /** Collection, Deck, and Deck Preset settings; shares `decks`. */
  readonly settings: StudySettingsRows;
}

/** What the overlay knows beyond the rows while it projects one change. */
export interface OverlayContext {
  readonly collectionId: string;
  readonly types: ReadonlyMap<string, NoteType>;
  /** The next new-Card position after every Card in the replica and earlier overlays. */
  nextPosition(): number;
  /** Verified receipts of this entry's prerequisites that release dependents. */
  prerequisites(entry: OfflinePendingChange): readonly DomainCommandReceipt[];
  /** Ratings and Undo shown so far, for Today Summary and study usage. */
  readonly reviews: ReviewOverlay;
}

/** An error answer to an upload. The media route reads no body, so it has only a status. */
export interface UploadRejection {
  readonly status: number;
  readonly code?: DomainCommandErrorCode;
  readonly error?: string;
  readonly currentRevision?: number;
}

/** What a rejected upload does next. */
export type UploadOutcome =
  /** Hold in Sync Hub and continue the pass. */
  | { readonly kind: "hold"; readonly problem: PendingChangeProblem }
  /** Hold for resolution, then pull so Sync Hub compares against the value that rejected it. */
  | { readonly kind: "conflict"; readonly problem: PendingChangeProblem }
  /** Pull first to recover receipts of a new boundary, then hold. */
  | { readonly kind: "pull-then-hold"; readonly problem: PendingChangeProblem }
  /** Pull, then stay queued if a prerequisite is waiting again; otherwise the shared rules apply. */
  | { readonly kind: "pull-then-recheck" };

/**
 * What the device knows about one Pending Change version: its label, how it shapes the local
 * view, how it uploads, and how Sync Hub treats it. Each version is one entry in
 * `PENDING_KINDS` (`../pending-kinds.ts`); the ledger operations ask it only the kind-specific
 * part and own the shared policy themselves.
 */
export interface PendingKind<E extends SupportedPendingChange> {
  /** The ledger and Sync Hub label; persisted on verified entries, so it never changes. */
  label(edit: E): string;
  /**
   * The local view shows this change only while it and its prerequisites are clean, so a
   * rejected or proposed change never shapes it (and a coupled change shows whole or not at all).
   */
  projectsOnlyWhenClean(edit: E): boolean;
  /** The upload payload with verified prerequisite receipts as `dependsOn`, when it carries them. */
  withDependencies(edit: E, dependsOn: readonly string[]): E;
  /** Held after recovery when the Instance cannot verify it ran or can be replayed safely. */
  readonly unverifiedMessage: string;
  /** The Sync Hub action that drops a rejected change without writing, when not "Keep Instance". */
  readonly dismissLabel?: string;
  /**
   * Applies this change to the working rows. "skipped" when the local view can no longer show
   * it, so its dependents are skipped too; never throws.
   */
  project(rows: OverlayRows, entry: PendingEntry<E>, ctx: OverlayContext): "applied" | "skipped";
  /**
   * After a reseed, a submitted change whose target the new snapshot no longer offers. A conflict
   * (at the snapshot's revision) is final; a held change stays for Sync Hub. Undefined passes it
   * to the shared replay rules.
   */
  recheck?(snapshot: CollectionSnapshot, edit: E): ReseedProblem | undefined;
  /**
   * "Apply mine" (or a merged edit) rewritten against the current Instance value as a new
   * operation, keeping the entry's dependency key. Null when it cannot be written. The shared
   * write guard (a current conflict on a writable replica) is checked first.
   */
  rewrite?(
    snapshot: CollectionSnapshot,
    entry: PendingEntry<E>,
    choice: WriteChoice,
    operationId?: string,
  ): OfflinePendingChange | null;
  /**
   * What this change wrote, for dependency inference. Pure; read from the saved command and side
   * records only (never the snapshot), and the same for a proposed resolution as for its original.
   */
  footprint(entry: PendingEntry<E>): PendingFootprint;
  /** What Sync Hub and sign-out show of this change. */
  describe(entry: PendingEntry<E>): ChangeDescription;
  /** The Instance's current value of what this change touches, for a conflict. */
  describeInstance(snapshot: CollectionSnapshot, entry: PendingEntry<E>): ChangeView;
  /** A heading suffix naming the change's target, such as a Note's sort field. */
  subject?(snapshot: CollectionSnapshot, edit: E): string;
  /** Extra fields of the verified ledger entry. */
  verifiedRecord?(entry: PendingEntry<E>): Pick<OfflineVerifiedChange, "review" | "mediaUpload">;
  /** The upload route: a JSON Pending Change, or a Media Asset's bytes with its change. */
  readonly route: "change" | "media";
  /** This kind's answer to a hold status, tried before the shared rules; undefined falls through. */
  rejection?(edit: E, rejection: UploadRejection): UploadOutcome | undefined;
  /** A check of the accepted answer beyond the shared receipt match. */
  acceptsReceipt?(edit: E, receipt: DomainCommandReceipt, answer: object): boolean;
}
