import Database from "better-sqlite3";
import { config } from "../config.js";

let db: Database.Database | null = null;

export function getDb(): Database.Database {
  if (db) return db;

  db = new Database(config.dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");

  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      chat_id        INTEGER PRIMARY KEY,
      session_id     TEXT,
      model          TEXT NOT NULL DEFAULT 'opus',
      cwd            TEXT NOT NULL,
      total_cost_usd REAL NOT NULL DEFAULT 0,
      updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS cron_jobs (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id       INTEGER NOT NULL REFERENCES sessions(chat_id) ON DELETE CASCADE,
      expression    TEXT NOT NULL,
      label         TEXT NOT NULL,
      prompt        TEXT NOT NULL,
      once          INTEGER NOT NULL DEFAULT 0,
      next_fire_at  TEXT NOT NULL,
      created_at    TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_cron_next_fire ON cron_jobs(next_fire_at);
  `);

  console.log(`[db] opened ${config.dbPath}`);
  return db;
}

export function closeDb(): void {
  if (db) {
    db.close();
    db = null;
    console.log("[db] closed");
  }
}
