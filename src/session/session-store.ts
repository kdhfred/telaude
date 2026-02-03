import { config } from "../config.js";
import { getOrCreateSessionDb, updateSessionDb, resetSessionDb as resetDbSession } from "../db/session-repo.js";
import { deleteAllCronJobs } from "../db/cron-repo.js";
import type { Session, SessionRuntime, SessionPersist } from "../types.js";

/** Runtime-only state (lost on restart). */
const runtimeCache = new Map<number, SessionRuntime>();

function getRuntime(chatId: number): SessionRuntime {
  let rt = runtimeCache.get(chatId);
  if (!rt) {
    rt = {
      isProcessing: false,
      abortController: null,
      activeQuery: null,
      pendingInteraction: null,
      messageQueue: [],
    };
    runtimeCache.set(chatId, rt);
  }
  return rt;
}

/** Get full session: persistent (DB) + runtime (cache). */
export function getSession(chatId: number): Session {
  const persist = getOrCreateSessionDb(chatId);
  const runtime = getRuntime(chatId);
  // Return a merged proxy so mutations to runtime fields go to the cache object
  return Object.assign(runtime, persist) as Session;
}

/** Persist specific fields to the database. */
export function persistSession(chatId: number, fields: Partial<Omit<SessionPersist, "chatId">>): void {
  updateSessionDb(chatId, fields);
}

/** Reset session: clean up runtime state + clear DB session/cron data. */
export function resetSession(chatId: number): void {
  const rt = getRuntime(chatId);

  if (rt.activeQuery) {
    rt.activeQuery.close();
    rt.activeQuery = null;
  }
  if (rt.abortController) {
    rt.abortController.abort();
    rt.abortController = null;
  }
  if (rt.pendingInteraction) {
    clearTimeout(rt.pendingInteraction.timeoutId);
    if (rt.pendingInteraction.type === 'permission') {
      rt.pendingInteraction.resolve('deny');
    } else if (rt.pendingInteraction.type === 'question') {
      rt.pendingInteraction.resolve(-1);
    } else if (rt.pendingInteraction.type === 'confirm') {
      rt.pendingInteraction.resolve(false);
    } else if (rt.pendingInteraction.type === 'text_input') {
      rt.pendingInteraction.resolve('');
    }
    rt.pendingInteraction = null;
  }
  rt.messageQueue.length = 0;
  rt.isProcessing = false;

  // Clear DB: reset session fields + delete cron jobs
  resetDbSession(chatId);
}

/** Get all sessions with runtime state (for shutdown cleanup). */
export function getAllSessions(): Session[] {
  const result: Session[] = [];
  for (const [chatId, rt] of runtimeCache) {
    const persist = getOrCreateSessionDb(chatId);
    result.push(Object.assign(rt, persist) as Session);
  }
  return result;
}
