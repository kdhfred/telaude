import type { Context, NextFunction } from "grammy";
import { config } from "../config.js";

export async function authMiddleware(ctx: Context, next: NextFunction): Promise<void> {
  const userId = ctx.from?.id;
  if (!userId || !config.allowedUserIds.includes(userId)) {
    await ctx.reply("⛔ Unauthorized.");
    return;
  }
  await next();
}

export async function errorBoundary(ctx: Context, next: NextFunction): Promise<void> {
  try {
    await next();
  } catch (err) {
    console.error("Unhandled error:", err);
    try {
      await ctx.reply(`❌ Error: ${err instanceof Error ? err.message : "Unknown error"}`);
    } catch {
      // Failed to send error message
    }
  }
}
