import type { PendingVersion, SupportedPendingChange } from "@openstudy/domain";
import type { OfflinePendingChange, OfflineVerifiedChange } from "../sync-ledger";

/** The saved command of one Pending Change version. */
export type PendingEdit<V extends PendingVersion = PendingVersion> = Extract<
  SupportedPendingChange,
  { version: V }
>;

/** A ledger entry whose command is of one known version. */
export type PendingEntry<E extends SupportedPendingChange = SupportedPendingChange> =
  OfflinePendingChange & { readonly edit: E };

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
  /** Extra fields of the verified ledger entry. */
  verifiedRecord?(entry: PendingEntry<E>): Pick<OfflineVerifiedChange, "review" | "mediaUpload">;
  /** The upload route: a JSON Pending Change, or a Media Asset's bytes with its change. */
  readonly route: "change" | "media";
}
