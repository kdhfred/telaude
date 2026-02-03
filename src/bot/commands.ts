import type { Bot, Context } from "grammy";
import { getSession, resetSession, persistSession } from "../session/session-store.js";
import { escapeHtml } from "../telegram/formatter.js";
import { existsSync } from "node:fs";
import { removeCronJob, clearCronJobs, listCronJobs } from "../session/cron-manager.js";
import { formatFireTime } from "../scheduler/cron-utils.js";

export function registerCommands(bot: Bot): void {
  bot.command("start", handleStart);
  bot.command("help", handleHelp);
  bot.command("new", handleNew);
  bot.command("model", handleModel);
  bot.command("cd", handleCd);
  bot.command("status", handleStatus);
  bot.command("cancel", handleCancel);
  bot.command("queue", handleQueue);
  bot.command("flush", handleFlush);
  bot.command("cron", handleCron);
  bot.command("clear", handleClear);
}

async function handleStart(ctx: Context): Promise<void> {
  await ctx.reply(
    "<b>telaude</b> - Claude Code Remote Control\n\n" +
    "Send any message to chat with Claude.\n" +
    "Use /help to see all commands.",
    { parse_mode: "HTML" }
  );
}

async function handleHelp(ctx: Context): Promise<void> {
  await ctx.reply(
    "<b>Commands:</b>\n" +
    "/new - Start new session\n" +
    "/model [name] - View/change model (sonnet/opus/haiku)\n" +
    "/cd [path] - View/change working directory\n" +
    "/status - Current session info\n" +
    "/cancel - Stop running process\n" +
    "/queue - View queued messages\n" +
    "/flush - Clear message queue\n" +
    "/cron - View/manage scheduled tasks\n" +
    "/clear - Clear conversation context\n" +
    "/help - This message",
    { parse_mode: "HTML" }
  );
}

async function handleNew(ctx: Context): Promise<void> {
  const chatId = ctx.chat!.id;
  resetSession(chatId);
  await ctx.reply("New session started.");
}

async function handleModel(ctx: Context): Promise<void> {
  const chatId = ctx.chat!.id;
  const session = getSession(chatId);
  const arg = ctx.message?.text?.split(/\s+/)[1];

  if (!arg) {
    await ctx.reply(`Current model: <b>${session.model}</b>`, { parse_mode: "HTML" });
    return;
  }

  const valid = ["sonnet", "opus", "haiku"];
  if (!valid.includes(arg)) {
    await ctx.reply(`Invalid model. Choose: ${valid.join(", ")}`);
    return;
  }

  session.model = arg;
  persistSession(chatId, { model: arg });
  await ctx.reply(`Model set to: <b>${arg}</b>`, { parse_mode: "HTML" });
}

async function handleCd(ctx: Context): Promise<void> {
  const chatId = ctx.chat!.id;
  const session = getSession(chatId);
  const arg = ctx.message?.text?.split(/\s+/).slice(1).join(" ");

  if (!arg) {
    await ctx.reply(`Current directory: <code>${escapeHtml(session.cwd)}</code>`, { parse_mode: "HTML" });
    return;
  }

  if (!existsSync(arg)) {
    await ctx.reply("Directory does not exist.");
    return;
  }

  session.cwd = arg;
  persistSession(chatId, { cwd: arg });
  await ctx.reply(`Directory set to: <code>${escapeHtml(arg)}</code>`, { parse_mode: "HTML" });
}

async function handleStatus(ctx: Context): Promise<void> {
  const chatId = ctx.chat!.id;
  const session = getSession(chatId);

  const lines = [
    `<b>Model:</b> ${escapeHtml(session.model)}`,
    `<b>Directory:</b> <code>${escapeHtml(session.cwd)}</code>`,
    `<b>Session:</b> ${session.sessionId ? escapeHtml(session.sessionId.slice(0, 12)) + "..." : "None"}`,
    `<b>Cost:</b> $${session.totalCostUsd.toFixed(4)}`,
    `<b>Processing:</b> ${session.isProcessing ? "Yes" : "No"}`,
  ];

  await ctx.reply(lines.join("\n"), { parse_mode: "HTML" });
}

async function handleCancel(ctx: Context): Promise<void> {
  const chatId = ctx.chat!.id;
  const session = getSession(chatId);

  if (!session.isProcessing) {
    await ctx.reply("No active process to cancel.");
    return;
  }

  if (session.activeQuery) {
    session.activeQuery.close();
    session.activeQuery = null;
  }
  if (session.abortController) {
    session.abortController.abort();
    session.abortController = null;
  }
  // Don't set isProcessing = false — drainQueue handles it and will process next queued message.
  const queued = session.messageQueue.length;
  await ctx.reply(`Process cancelled.${queued > 0 ? ` ${queued} queued message(s) will proceed.` : ""}`);
}

async function handleQueue(ctx: Context): Promise<void> {
  const chatId = ctx.chat!.id;
  const session = getSession(chatId);
  const q = session.messageQueue;

  if (q.length === 0) {
    await ctx.reply("Queue is empty.");
    return;
  }

  const lines = q.map((text, i) => {
    const preview = text.length > 60 ? text.slice(0, 60) + "..." : text;
    return `${i + 1}. ${escapeHtml(preview)}`;
  });
  await ctx.reply(`<b>Queued messages (${q.length}):</b>\n${lines.join("\n")}`, { parse_mode: "HTML" });
}

async function handleFlush(ctx: Context): Promise<void> {
  const chatId = ctx.chat!.id;
  const session = getSession(chatId);
  const count = session.messageQueue.length;
  session.messageQueue.length = 0;
  await ctx.reply(count > 0 ? `Flushed ${count} queued message(s).` : "Queue was already empty.");
}

async function handleClear(ctx: Context): Promise<void> {
  const chatId = ctx.chat!.id;
  const session = getSession(chatId);
  session.sessionId = null;
  persistSession(chatId, { sessionId: null });
  await ctx.reply("Context cleared. Settings, cost, and cron jobs preserved.");
}

async function handleCron(ctx: Context): Promise<void> {
  const chatId = ctx.chat!.id;
  const args = ctx.message?.text?.split(/\s+/).slice(1) ?? [];
  const sub = args[0];

  // /cron or /cron list
  if (!sub || sub === "list") {
    const jobs = listCronJobs(chatId);
    if (jobs.length === 0) {
      await ctx.reply("No cron jobs.\nAsk Claude to schedule something — it will detect the need and propose a plan.", { parse_mode: "HTML" });
      return;
    }
    const lines = jobs.map((j) => {
      const preview = j.prompt.length > 50 ? j.prompt.slice(0, 50) + "..." : j.prompt;
      const mode = j.once ? j.label : j.label;
      const nextFire = formatFireTime(j.nextFireAt);
      return `#${j.id} [${mode}] ${escapeHtml(preview)}\n    Next: ${nextFire}`;
    });
    await ctx.reply(`<b>Cron jobs (${jobs.length}):</b>\n${lines.join("\n")}`, { parse_mode: "HTML" });
    return;
  }

  // /cron del <id>
  if (sub === "del" || sub === "rm" || sub === "remove") {
    const id = parseInt(args[1], 10);
    if (isNaN(id)) {
      await ctx.reply("Usage: /cron del &lt;id&gt;", { parse_mode: "HTML" });
      return;
    }
    const ok = removeCronJob(chatId, id);
    await ctx.reply(ok ? `Cron job #${id} removed.` : `Cron job #${id} not found.`);
    return;
  }

  // /cron clear
  if (sub === "clear") {
    const count = clearCronJobs(chatId);
    await ctx.reply(count > 0 ? `Cleared ${count} cron job(s).` : "No cron jobs to clear.");
    return;
  }

  await ctx.reply(
    "<b>Usage:</b>\n" +
    "/cron - List all jobs\n" +
    "/cron del &lt;id&gt; - Remove job\n" +
    "/cron clear - Remove all jobs\n\n" +
    "To add a job, just ask Claude to schedule something.",
    { parse_mode: "HTML" },
  );
}
