import type { Api, RawApi } from "grammy";
import { popDueJobs } from "../db/cron-repo.js";
import { enqueueMessage } from "../bot/message-handler.js";

let timer: ReturnType<typeof setTimeout> | null = null;
let botApi: Api<RawApi> | null = null;

async function tick(): Promise<void> {
  const jobs = popDueJobs();
  if (jobs.length === 0) return;

  console.log(`[scheduler] tick: ${jobs.length} job(s) claimed`);

  for (const job of jobs) {
    try {
      const tag = job.once ? "Timer" : "Cron";
      console.log(`[scheduler] firing job #${job.id} (${tag}) for chat=${job.chatId}: "${job.prompt}"`);
      enqueueMessage(botApi!, job.chatId, job.prompt);
    } catch (err) {
      console.error(`[scheduler] error firing job #${job.id}:`, err);
    }
  }
}

function scheduleTick(): void {
  timer = setTimeout(async () => {
    try {
      await tick();
    } catch (err) {
      console.error("[scheduler] tick error:", err);
    }
    if (botApi) scheduleTick();
  }, 1_000);
}

export function startScheduler(api: Api<RawApi>): void {
  botApi = api;
  void tick().catch(console.error);
  scheduleTick();
  console.log("[scheduler] started (1s tick)");
}

export function stopScheduler(): void {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  botApi = null;
  console.log("[scheduler] stopped");
}
