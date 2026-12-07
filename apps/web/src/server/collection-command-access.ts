import type { DomainCommand, DomainCommandResult } from "@openstudy/domain";

// A DB command is not an HTTP capability. Classify new commands explicitly before exposing them.
const genericCommandAccess: Readonly<Record<string, boolean | undefined>> = {
  "collection.update_preferences": true,
  "deck_preset.create": true,
  "deck_preset.update": true,
  "deck_preset.delete": true,
  "deck_preset.reschedule_cards": true,
  "deck.create": true,
  "deck.rename": true,
  "deck.move": true,
  "deck.offline_change": false,
  "deck.update": true,
  "deck.apply_preset_to_subdecks": true,
  "deck.unbury": true,
  "deck.trash": true,
  "deck.restore": true,
  "filtered_deck.create": true,
  "filtered_deck.update": true,
  "filtered_deck.build": true,
  "filtered_deck.empty": true,
  "filtered_deck.delete": true,
  "note_type.create": true,
  "note_type.update": true,
  "note_type.delete": true,
  "note.create": true,
  "note.update": true,
  "note.edit_field": false,
  "note.offline_change": false,
  "note.offline_author": false,
  "note.trash": true,
  "note.restore": true,
  "note.bulk_update_tags": true,
  "note.bulk_trash": true,
  "note.bulk_change_note_type": true,
  "note.bulk_find_replace": true,
  "card.trash": true,
  "card.restore": true,
  "trash.offline_change": false,
  "trash.purge_items": true,
  "trash.empty": true,
  "card.update_scheduling": true,
  "card.batch_update_scheduling": true,
  "card.set_due_date": true,
  "card.reset": true,
  "card.bulk_change_home_deck": true,
  "card.bulk_set_state": true,
  "attempt.create": true,
  "review.record": true,
  "review.offline_rate": false,
  "review.offline_undo": false,
  "study_settings.offline_change": false,
  "review.undo": true,
  "media_asset.create": true,
  "media_asset.delete": true,
} satisfies Record<DomainCommand["type"], boolean>;

export function rejectGenericCollectionCommand(
  commandType: unknown,
): Extract<DomainCommandResult, { ok: false }> | null {
  if (typeof commandType !== "string" || !Object.hasOwn(genericCommandAccess, commandType)) {
    return { ok: false, code: "INVALID_COMMAND", message: "Unknown Collection command type." };
  }
  if (genericCommandAccess[commandType] !== true) {
    return {
      ok: false,
      code: "FORBIDDEN",
      message: "This command is not allowed through the generic Collection endpoint.",
    };
  }
  return null;
}
