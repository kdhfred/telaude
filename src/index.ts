import { Bot } from "grammy";
import { config } from "./config.js";
import { authMiddleware, errorBoundary } from "./bot/middleware.js";
import { registerCommands } from "./bot/commands.js";
import { handleMessage } from "./bot/message-handler.js";
import { getAllSessions, getSession } from "./session/session-store.js";
import { handleApprovalCallback, handleAnswerCallback, handleTextInputTrigger, handleConfirmCallback } from "./telegram/interaction-handler.js";
import { startScheduler, stopScheduler } from "./scheduler/scheduler.js";
import { closeDb } from "./db/database.js";

const bot = new Bot(config.botToken);

// Middleware
bot.use(errorBoundary);
bot.use(authMiddleware);

// Commands
registerCommands(bot);

// Callback queries for interactive approval
bot.callbackQuery(/^approve:(\d+)$/, async (ctx) => {
  const chatId = parseInt(ctx.match![1]);
  const pending = getSession(chatId).pendingInteraction;
  const ok = handleApprovalCallback(chatId, "allow");
  if (ok && pending?.type === "permission") {
    await ctx.editMessageText(
      ctx.callbackQuery.message?.text
        ? ctx.callbackQuery.message.text + "\n\n\u2705 Approved"
        : "\u2705 Approved",
    ).catch(() => {});
  }
  await ctx.answerCallbackQuery(ok ? "Approved" : "Expired");
});

bot.callbackQuery(/^always:(\d+)$/, async (ctx) => {
  const chatId = parseInt(ctx.match![1]);
  const pending = getSession(chatId).pendingInteraction;
  const ok = handleApprovalCallback(chatId, "allowAlways");
  if (ok && pending?.type === "permission") {
    await ctx.editMessageText(
      ctx.callbackQuery.message?.text
        ? ctx.callbackQuery.message.text + "\n\n\u2705 Always Approved"
        : "\u2705 Always Approved",
    ).catch(() => {});
  }
  await ctx.answerCallbackQuery(ok ? "Always Approved" : "Expired");
});

bot.callbackQuery(/^deny:(\d+)$/, async (ctx) => {
  const chatId = parseInt(ctx.match![1]);
  const pending = getSession(chatId).pendingInteraction;
  const ok = handleApprovalCallback(chatId, "deny");
  if (ok && pending?.type === "permission") {
    await ctx.editMessageText(
      ctx.callbackQuery.message?.text
        ? ctx.callbackQuery.message.text + "\n\n\u274C Denied"
        : "\u274C Denied",
    ).catch(() => {});
  }
  await ctx.answerCallbackQuery(ok ? "Denied" : "Expired");
});

bot.callbackQuery(/^answer:(\d+):(\d+)$/, async (ctx) => {
  const chatId = parseInt(ctx.match![1]);
  const idx = parseInt(ctx.match![2]);
  const label = handleAnswerCallback(chatId, idx);
  if (label !== null) {
    await ctx.editMessageText(
      ctx.callbackQuery.message?.text
        ? ctx.callbackQuery.message.text + `\n\n\u2192 ${label}`
        : `\u2192 ${label}`,
    ).catch(() => {});
  }
  await ctx.answerCallbackQuery(label ? `Selected: ${label}` : "Expired");
});

bot.callbackQuery(/^type:(\d+)$/, async (ctx) => {
  const chatId = parseInt(ctx.match![1]);
  const ok = handleTextInputTrigger(chatId);
  if (ok) {
    await ctx.editMessageText(
      ctx.callbackQuery.message?.text
        ? ctx.callbackQuery.message.text + "\n\n✏️ Free text input mode"
        : "✏️ Free text input mode",
    ).catch(() => {});
  }
  await ctx.answerCallbackQuery(ok ? "Please type your answer" : "Expired");
});

bot.callbackQuery(/^confirm:(\d+)$/, async (ctx) => {
  const chatId = parseInt(ctx.match![1]);
  const ok = handleConfirmCallback(chatId, true);
  if (ok) {
    await ctx.editMessageText(
      ctx.callbackQuery.message?.text
        ? ctx.callbackQuery.message.text + "\n\n✅ Confirmed"
        : "✅ Confirmed",
    ).catch(() => {});
  }
  await ctx.answerCallbackQuery(ok ? "Confirmed" : "Expired");
});

bot.callbackQuery(/^retry:(\d+)$/, async (ctx) => {
  const chatId = parseInt(ctx.match![1]);
  const ok = handleConfirmCallback(chatId, false);
  if (ok) {
    await ctx.editMessageText(
      ctx.callbackQuery.message?.text
        ? ctx.callbackQuery.message.text + "\n\n🔄 Re-select"
        : "🔄 Re-select",
    ).catch(() => {});
  }
  await ctx.answerCallbackQuery(ok ? "Re-selecting" : "Expired");
});

// Messages -> Claude
bot.on("message:text", handleMessage);
bot.on("message:photo", handleMessage);

// Graceful shutdown
async function shutdown(signal: string): Promise<void> {
  console.log(`\n${signal} received. Shutting down...`);

  // Stop the cron scheduler
  stopScheduler();

  // Clean up runtime state for active sessions
  for (const session of getAllSessions()) {
    if (session.activeQuery) {
      session.activeQuery.close();
    }
    if (session.abortController) {
      session.abortController.abort();
    }
  }

  // Close the database
  closeDb();

  bot.stop();
  process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

// Start
console.log("telaude bot starting...");
bot.start({
  onStart: (info) => {
    console.log(`Bot running as @${info.username}`);
    startScheduler(bot.api);
  },
});
