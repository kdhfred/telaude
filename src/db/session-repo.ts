import { getDb } from "./database.js";
import { config } from "../config.js";
import type { SessionPersist } from "../types.js";

interface SessionRow {
  chat_id: number;
  session_id: string | null;
  model: string;
  cwd: string;
  total_cost_usd: number;
}

function rowToPersist(row: SessionRow): SessionPersist {
  return {
    chatId: row.chat_id,
    sessionId: row.session_id,
    model: row.model,
    cwd: row.cwd,
    totalCostUsd: row.total_cost_usd,
  };
}

export function getOrCreateSessionDb(chatId: number): SessionPersist {
  const db = getDb();
  const row = db.prepare("SELECT * FROM sessions WHERE chat_id = ?").get(chatId) as SessionRow | undefined;
  if (row) return rowToPersist(row);

  db.prepare(
    "INSERT INTO sessions (chat_id, model, cwd) VALUES (?, ?, ?)"
  ).run(chatId, config.defaultModel, config.defaultCwd);

  return {
    chatId,
    sessionId: null,
    model: config.defaultModel,
    cwd: config.defaultCwd,
    totalCostUsd: 0,
  };
}

export function updateSessionDb(chatId: number, fields: Partial<Omit<SessionPersist, "chatId">>): void {
  const db = getDb();
  const sets: string[] = [];
  const values: unknown[] = [];

  if (fields.sessionId !== undefined) {
    sets.push("session_id = ?");
    values.push(fields.sessionId);
  }
  if (fields.model !== undefined) {
    sets.push("model = ?");
    values.push(fields.model);
  }
  if (fields.cwd !== undefined) {
    sets.push("cwd = ?");
    values.push(fields.cwd);
  }
  if (fields.totalCostUsd !== undefined) {
    sets.push("total_cost_usd = ?");
    values.push(fields.totalCostUsd);
  }

  if (sets.length === 0) return;

  sets.push("updated_at = datetime('now')");
  values.push(chatId);

  db.prepare(`UPDATE sessions SET ${sets.join(", ")} WHERE chat_id = ?`).run(...values);
}

export function resetSessionDb(chatId: number): void {
  const db = getDb();
  db.prepare("DELETE FROM cron_jobs WHERE chat_id = ?").run(chatId);
  db.prepare(
    "UPDATE sessions SET session_id = NULL, total_cost_usd = 0, updated_at = datetime('now') WHERE chat_id = ?"
  ).run(chatId);
}

export function getAllChatIds(): number[] {
  const db = getDb();
  const rows = db.prepare("SELECT chat_id FROM sessions").all() as { chat_id: number }[];
  return rows.map((r) => r.chat_id);
}
