import type { CronJob } from "../types.js";
import {
  insertCronJob,
  deleteCronJobForChat,
  deleteAllCronJobs,
  getCronJobsByChatId,
} from "../db/cron-repo.js";
import { parseSchedule, parseDelay, parseSimpleInterval } from "../scheduler/cron-utils.js";

export { parseSimpleInterval };

/**
 * Parse a schedule input (simple interval or cron expression).
 * Re-exported from cron-utils for backward compatibility.
 */
export { parseSchedule, parseDelay };

/**
 * Add a recurring cron job to the database.
 */
export function addCronJob(
  chatId: number,
  expression: string,
  label: string,
  prompt: string,
  once: boolean,
  nextFireAt: string,
): CronJob {
  return insertCronJob(chatId, expression, label, prompt, once, nextFireAt);
}

/**
 * Remove a specific cron job for a chat.
 */
export function removeCronJob(chatId: number, jobId: number): boolean {
  return deleteCronJobForChat(chatId, jobId);
}

/**
 * Remove all cron jobs for a chat.
 */
export function clearCronJobs(chatId: number): number {
  return deleteAllCronJobs(chatId);
}

/**
 * List all cron jobs for a chat.
 */
export function listCronJobs(chatId: number): CronJob[] {
  return getCronJobsByChatId(chatId);
}
