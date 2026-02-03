import { getDb } from "./database.js";
import { toSqliteDatetime, computeNextRecurrence } from "../scheduler/cron-utils.js";
import type { CronJob } from "../types.js";

interface CronJobRow {
  id: number;
  chat_id: number;
  expression: string;
  label: string;
  prompt: string;
  once: number;
  next_fire_at: string;
}

function rowToJob(row: CronJobRow): CronJob {
  return {
    id: row.id,
    chatId: row.chat_id,
    expression: row.expression,
    label: row.label,
    prompt: row.prompt,
    once: row.once === 1,
    nextFireAt: row.next_fire_at,
  };
}

export function insertCronJob(
  chatId: number,
  expression: string,
  label: string,
  prompt: string,
  once: boolean,
  nextFireAt: string,
): CronJob {
  const db = getDb();
  const result = db.prepare(
    "INSERT INTO cron_jobs (chat_id, expression, label, prompt, once, next_fire_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(chatId, expression, label, prompt, once ? 1 : 0, nextFireAt);

  return {
    id: Number(result.lastInsertRowid),
    chatId,
    expression,
    label,
    prompt,
    once,
    nextFireAt,
  };
}

export function getDueJobs(): CronJob[] {
  const db = getDb();
  const now = toSqliteDatetime(new Date());
  const rows = db.prepare(
    "SELECT * FROM cron_jobs WHERE next_fire_at <= ?"
  ).all(now) as CronJobRow[];
  return rows.map(rowToJob);
}

export function updateNextFireAt(jobId: number, nextFireAt: string): void {
  const db = getDb();
  db.prepare("UPDATE cron_jobs SET next_fire_at = ? WHERE id = ?").run(nextFireAt, jobId);
}

export function deleteCronJob(jobId: number): boolean {
  const db = getDb();
  const result = db.prepare("DELETE FROM cron_jobs WHERE id = ?").run(jobId);
  return result.changes > 0;
}

export function deleteCronJobForChat(chatId: number, jobId: number): boolean {
  const db = getDb();
  const result = db.prepare("DELETE FROM cron_jobs WHERE id = ? AND chat_id = ?").run(jobId, chatId);
  return result.changes > 0;
}

export function deleteAllCronJobs(chatId: number): number {
  const db = getDb();
  const result = db.prepare("DELETE FROM cron_jobs WHERE chat_id = ?").run(chatId);
  return result.changes;
}

export function getCronJobsByChatId(chatId: number): CronJob[] {
  const db = getDb();
  const rows = db.prepare(
    "SELECT * FROM cron_jobs WHERE chat_id = ? ORDER BY id"
  ).all(chatId) as CronJobRow[];
  return rows.map(rowToJob);
}

/**
 * Atomically claim all due jobs from the queue.
 * Inside a single transaction:
 *   - SELECT all jobs where next_fire_at <= now
 *   - DELETE one-time jobs immediately
 *   - UPDATE recurring jobs' next_fire_at immediately
 * Returns the list of claimed jobs ready to fire.
 * Once returned, these jobs will never be picked up again by a subsequent call.
 */
export function popDueJobs(): CronJob[] {
  const db = getDb();
  const now = toSqliteDatetime(new Date());

  return db.transaction(() => {
    const rows = db.prepare(
      "SELECT * FROM cron_jobs WHERE next_fire_at <= ?"
    ).all(now) as CronJobRow[];

    const claimed: CronJob[] = [];

    for (const row of rows) {
      const job = rowToJob(row);

      if (job.once) {
        db.prepare("DELETE FROM cron_jobs WHERE id = ?").run(job.id);
      } else {
        const nextFire = computeNextRecurrence(job.expression, job.nextFireAt);
        if (nextFire) {
          db.prepare("UPDATE cron_jobs SET next_fire_at = ? WHERE id = ?").run(nextFire, job.id);
        } else {
          db.prepare("DELETE FROM cron_jobs WHERE id = ?").run(job.id);
          continue; // don't fire broken jobs
        }
      }

      claimed.push(job);
    }

    return claimed;
  })();
}
