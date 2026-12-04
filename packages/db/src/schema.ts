import { sql } from "drizzle-orm";
import { check, integer, sqliteTable } from "drizzle-orm/sqlite-core";

export const SUPPORTED_SCHEMA_VERSION = 1;

export const instanceMetadata = sqliteTable(
  "instance_metadata",
  {
    id: integer("id").primaryKey(),
    schemaVersion: integer("schema_version").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [check("instance_metadata_singleton", sql`${table.id} = 1`)],
);

export const schema = {
  instanceMetadata,
};

export type OpenStudySchema = typeof schema;
