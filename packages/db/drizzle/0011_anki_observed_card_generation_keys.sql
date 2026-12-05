ALTER TABLE `anki_note_provenance` ADD `observed_card_generation_keys_json` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
-- Bindings already deleted by Card purge cannot be reconstructed.
UPDATE anki_note_provenance
SET observed_card_generation_keys_json = (
  SELECT json_group_array(generation_key ORDER BY generation_key)
  FROM anki_card_provenance
  WHERE anki_card_provenance.collection_id = anki_note_provenance.collection_id
    AND anki_card_provenance.guid = anki_note_provenance.guid
);
