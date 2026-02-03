import type { Api, RawApi } from "grammy";
import { config } from "../config.js";
import { markdownToTelegramHtml, escapeHtml } from "./formatter.js";

export class MessageStreamer {
  private chatId: number;
  private api: Api<RawApi>;
  private messageId: number | null = null;
  private accumulatedText = "";
  private toolInfo = "";
  private lastEditTime = 0;
  private throttleTimer: ReturnType<typeof setTimeout> | null = null;
  private finalized = false;
  private typingTimer: ReturnType<typeof setInterval> | null = null;

  // Serialize all send/edit calls to prevent race conditions.
  // Without this, concurrent doEdit() calls can each see messageId=null
  // and send duplicate messages.
  private editChain: Promise<void> = Promise.resolve();

  constructor(chatId: number, api: Api<RawApi>) {
    this.chatId = chatId;
    this.api = api;
  }

  async sendInitial(): Promise<void> {
    await this.api.sendChatAction(this.chatId, "typing");
    // Keep sending "typing" every 4s (Telegram expires it after 5s)
    this.typingTimer = setInterval(() => {
      if (this.finalized) return;
      this.api.sendChatAction(this.chatId, "typing").catch(() => {});
    }, 4_000);
  }

  appendText(delta: string): void {
    if (this.finalized) return;
    this.accumulatedText += delta;
    this.scheduleEdit();
  }

  /** Replace full accumulated text (for tmux pane-based updates). */
  replaceText(fullText: string): void {
    if (this.finalized) return;
    this.accumulatedText = fullText;
    this.scheduleEdit();
  }

  setToolInfo(toolName: string): void {
    if (this.finalized) return;
    this.toolInfo = `\n\n🔧 Using: ${toolName}...`;
    this.scheduleEdit();
  }

  clearToolInfo(): void {
    this.toolInfo = "";
  }

  private scheduleEdit(): void {
    if (this.throttleTimer) return;

    const elapsed = Date.now() - this.lastEditTime;
    const delay = Math.max(0, config.streamThrottleMs - elapsed);

    this.throttleTimer = setTimeout(() => {
      this.throttleTimer = null;
      // Chain edits so they never run concurrently
      this.editChain = this.editChain
        .then(() => this.doEdit())
        .catch(console.error);
    }, delay);
  }

  private async doEdit(): Promise<void> {
    if (this.finalized) return;

    const displayText = this.accumulatedText + this.toolInfo;
    if (!displayText.trim()) return;

    await this.sendOrEdit(displayText);
    this.lastEditTime = Date.now();
  }

  async finalize(footer?: string): Promise<void> {
    if (this.finalized) return;
    this.finalized = true;
    if (this.typingTimer) {
      clearInterval(this.typingTimer);
      this.typingTimer = null;
    }
    if (this.throttleTimer) {
      clearTimeout(this.throttleTimer);
      this.throttleTimer = null;
    }

    // Wait for any in-progress edit to complete before finalizing
    await this.editChain;

    let finalText = this.accumulatedText;
    if (footer) {
      finalText += "\n\n" + footer;
    }
    if (!finalText.trim()) {
      finalText = "(No response)";
    }

    await this.sendOrEdit(finalText);
  }

  private async sendOrEdit(text: string): Promise<void> {
    // Single message: only use first chunk (Telegram 4096 limit).
    // If text overflows, truncate with indicator rather than sending multiple messages.
    const chunk = text.length > 4000
      ? text.slice(0, 3990) + "\n\n[...]"
      : text;

    const html = this.formatForTelegram(chunk);

    try {
      if (this.messageId === null) {
        const msg = await this.api.sendMessage(
          this.chatId, html, { parse_mode: "HTML" }
        );
        this.messageId = msg.message_id;
      } else {
        try {
          await this.api.editMessageText(
            this.chatId, this.messageId, html, { parse_mode: "HTML" }
          );
        } catch (editErr: unknown) {
          // Telegram returns 400 when message content is unchanged — ignore
          if (editErr instanceof Error && editErr.message.includes("not modified")) return;
          throw editErr;
        }
      }
    } catch (err) {
      // Fallback: plain text (no HTML parsing)
      try {
        const plain = chunk.replace(/<[^>]+>/g, "");
        if (this.messageId !== null) {
          await this.api.editMessageText(
            this.chatId, this.messageId, plain
          );
        } else {
          const msg = await this.api.sendMessage(this.chatId, plain);
          this.messageId = msg.message_id;
        }
      } catch (err2) {
        console.error(`[streamer] send/edit failed:`, err2);
      }
    }
  }

  /** Notify user that the response is complete. Reacts to the original message if available, otherwise sends a brief ping. */
  async notifyCompletion(userMessageId?: number): Promise<void> {
    try {
      if (userMessageId) {
        await this.api.setMessageReaction(this.chatId, userMessageId, [
          { type: "emoji", emoji: "👌" },
        ]);
      } else {
        const msg = await this.api.sendMessage(this.chatId, "✅");
        setTimeout(() => {
          this.api.deleteMessage(this.chatId, msg.message_id).catch(() => {});
        }, 2_000);
      }
    } catch { /* ignore */ }
  }

  private formatForTelegram(text: string): string {
    try {
      return markdownToTelegramHtml(text);
    } catch {
      return escapeHtml(text);
    }
  }
}
