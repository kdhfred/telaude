import type { Api } from "grammy";
import type { PermissionResult, PermissionUpdate } from "@anthropic-ai/claude-agent-sdk";
import { getSession } from "../session/session-store.js";
import { escapeHtml } from "./formatter.js";
import { config } from "../config.js";
import { InlineKeyboard } from "grammy";

function formatToolInfo(toolName: string, input: Record<string, unknown>): string {
  switch (toolName) {
    case "Bash": {
      const cmd = String(input.command ?? "");
      const truncated = cmd.length > 500 ? cmd.slice(0, 500) + "..." : cmd;
      return `<b>Tool:</b> Bash\n<code>$ ${escapeHtml(truncated)}</code>`;
    }
    case "Write": {
      const path = String(input.file_path ?? "");
      const content = String(input.content ?? "");
      return `<b>Tool:</b> Write\n<code>${escapeHtml(path)}</code> (${content.length} chars)`;
    }
    case "Edit": {
      const path = String(input.file_path ?? "");
      const old = String(input.old_string ?? "");
      const preview = old.length > 200 ? old.slice(0, 200) + "..." : old;
      return `<b>Tool:</b> Edit\n<code>${escapeHtml(path)}</code>\n<code>${escapeHtml(preview)}</code>`;
    }
    case "NotebookEdit": {
      const path = String(input.notebook_path ?? "");
      return `<b>Tool:</b> NotebookEdit\n<code>${escapeHtml(path)}</code>`;
    }
    default:
      return `<b>Tool:</b> ${escapeHtml(toolName)}`;
  }
}

export async function requestToolApproval(
  chatId: number,
  api: Api,
  toolName: string,
  input: Record<string, unknown>,
  signal: AbortSignal,
  suggestions?: PermissionUpdate[],
): Promise<PermissionResult> {
  const session = getSession(chatId);

  const keyboard = new InlineKeyboard()
    .text("✅ Approve", `approve:${chatId}`);
  if (suggestions && suggestions.length > 0) {
    keyboard.text("✅ Always", `always:${chatId}`);
  }
  keyboard.text("❌ Deny", `deny:${chatId}`);

  const info = formatToolInfo(toolName, input);
  const msg = await api.sendMessage(
    chatId,
    `🔐 <b>Permission Request</b>\n${info}`,
    { parse_mode: "HTML", reply_markup: keyboard },
  );

  return new Promise<PermissionResult>((resolve) => {
    const timeoutId = setTimeout(() => {
      session.pendingInteraction = null;
      void api.editMessageText(
        chatId,
        msg.message_id,
        `🔐 <b>Permission Request</b>\n${info}\n\n⏰ Timed out — auto-denied`,
        { parse_mode: "HTML" },
      ).catch(() => {});
      resolve({ behavior: "deny", message: "Approval timed out" });
    }, config.approvalTimeoutMs);

    session.pendingInteraction = {
      type: "permission",
      messageId: msg.message_id,
      timeoutId,
      resolve: (decision: 'allow' | 'allowAlways' | 'deny') => {
        clearTimeout(timeoutId);
        session.pendingInteraction = null;
        if (decision === 'allowAlways' && suggestions?.length) {
          resolve({ behavior: "allow", updatedInput: input, updatedPermissions: suggestions });
        } else if (decision === 'allow' || decision === 'allowAlways') {
          resolve({ behavior: "allow", updatedInput: input });
        } else {
          resolve({ behavior: "deny", message: "Denied by user" });
        }
      },
    };

    signal.addEventListener("abort", () => {
      const current = session.pendingInteraction;
      if (current?.type === "permission" && current.messageId === msg.message_id) {
        clearTimeout(timeoutId);
        session.pendingInteraction = null;
        void api.editMessageText(
          chatId,
          msg.message_id,
          `🔐 <b>Permission Request</b>\n${info}\n\n🚫 Cancelled`,
          { parse_mode: "HTML" },
        ).catch(() => {});
        resolve({ behavior: "deny", message: "Query cancelled" });
      }
    }, { once: true });
  });
}

export async function requestCronApproval(
  chatId: number,
  api: Api,
  input: Record<string, unknown>,
  signal: AbortSignal,
): Promise<PermissionResult> {
  const session = getSession(chatId);
  const interval = String(input.interval ?? "?");
  const prompt = String(input.prompt ?? "");
  const once = Boolean(input.once);
  const preview = prompt.length > 300 ? prompt.slice(0, 300) + "..." : prompt;
  const mode = once ? `Once after <b>${escapeHtml(interval)}</b>` : `Every <b>${escapeHtml(interval)}</b>`;

  const keyboard = new InlineKeyboard()
    .text("\u2705 Approve", `approve:${chatId}`)
    .text("\u274c Deny", `deny:${chatId}`);

  const info = `\ud83d\udcc5 <b>Schedule Request</b>\n${mode} \u2192 <code>${escapeHtml(preview)}</code>`;
  const msg = await api.sendMessage(chatId, info, {
    parse_mode: "HTML",
    reply_markup: keyboard,
  });

  return new Promise<PermissionResult>((resolve) => {
    const timeoutId = setTimeout(() => {
      session.pendingInteraction = null;
      void api.editMessageText(
        chatId,
        msg.message_id,
        info + "\n\n\u23f0 Timed out \u2014 auto-denied",
        { parse_mode: "HTML" },
      ).catch(() => {});
      resolve({ behavior: "deny", message: "Cron approval timed out" });
    }, config.approvalTimeoutMs);

    session.pendingInteraction = {
      type: "permission",
      messageId: msg.message_id,
      timeoutId,
      resolve: (decision: 'allow' | 'allowAlways' | 'deny') => {
        clearTimeout(timeoutId);
        session.pendingInteraction = null;
        if (decision === 'allow' || decision === 'allowAlways') {
          resolve({ behavior: "allow", updatedInput: input });
        } else {
          resolve({ behavior: "deny", message: "Schedule denied by user" });
        }
      },
    };

    signal.addEventListener("abort", () => {
      const current = session.pendingInteraction;
      if (current?.type === "permission" && current.messageId === msg.message_id) {
        clearTimeout(timeoutId);
        session.pendingInteraction = null;
        void api.editMessageText(
          chatId,
          msg.message_id,
          info + "\n\n\ud83d\udeab Cancelled",
          { parse_mode: "HTML" },
        ).catch(() => {});
        resolve({ behavior: "deny", message: "Query cancelled" });
      }
    }, { once: true });
  });
}

type QuestionDef = {
  question: string;
  options: Array<{ label: string; description?: string }>;
};

async function askSingleQuestion(
  chatId: number,
  api: Api,
  q: QuestionDef,
  questionIndex: number,
  signal: AbortSignal,
): Promise<string | null> {
  const session = getSession(chatId);
  const optionLabels = q.options.map((o) => o.label);

  const keyboard = new InlineKeyboard();
  for (let i = 0; i < optionLabels.length; i++) {
    keyboard.text(optionLabels[i], `answer:${chatId}:${i}`);
    keyboard.row();
  }
  keyboard.text("✏️ Type answer", `type:${chatId}`);

  let body = `❓ <b>${escapeHtml(q.question)}</b>\n\n`;
  for (const opt of q.options) {
    body += `• <b>${escapeHtml(opt.label)}</b>`;
    if (opt.description) body += ` — ${escapeHtml(opt.description)}`;
    body += "\n";
  }

  const msg = await api.sendMessage(chatId, body, {
    parse_mode: "HTML",
    reply_markup: keyboard,
  });

  return new Promise<string | null>((resolve) => {
    const timeoutId = setTimeout(() => {
      session.pendingInteraction = null;
      void api.editMessageText(
        chatId,
        msg.message_id,
        body + "\n⏰ Timed out",
        { parse_mode: "HTML" },
      ).catch(() => {});
      resolve(null);
    }, config.approvalTimeoutMs);

    session.pendingInteraction = {
      type: "question",
      messageId: msg.message_id,
      options: optionLabels,
      timeoutId,
      resolve: async (answerIndex: number) => {
        clearTimeout(timeoutId);
        session.pendingInteraction = null;

        if (answerIndex === -1) {
          // Free text input mode
          await api.sendMessage(chatId, "💬 Please type your answer!", { parse_mode: "HTML" });

          const textAnswer = await new Promise<string | null>((resolveText) => {
            const textTimeoutId = setTimeout(() => {
              session.pendingInteraction = null;
              void api.sendMessage(chatId, "⏰ Timed out", { parse_mode: "HTML" }).catch(() => {});
              resolveText(null);
            }, config.approvalTimeoutMs);

            session.pendingInteraction = {
              type: "text_input",
              timeoutId: textTimeoutId,
              resolve: (text: string) => {
                clearTimeout(textTimeoutId);
                session.pendingInteraction = null;
                resolveText(text);
              },
            };

            signal.addEventListener("abort", () => {
              if (session.pendingInteraction?.type === "text_input") {
                clearTimeout(textTimeoutId);
                session.pendingInteraction = null;
                void api.sendMessage(chatId, "🚫 Cancelled", { parse_mode: "HTML" }).catch(() => {});
                resolveText(null);
              }
            }, { once: true });
          });

          resolve(textAnswer);
        } else if (answerIndex >= 0 && answerIndex < optionLabels.length) {
          resolve(optionLabels[answerIndex]);
        } else {
          resolve(null);
        }
      },
    };

    signal.addEventListener("abort", () => {
      const current = session.pendingInteraction;
      if (current?.type === "question" && current.messageId === msg.message_id) {
        clearTimeout(timeoutId);
        session.pendingInteraction = null;
        void api.editMessageText(
          chatId,
          msg.message_id,
          body + "\n🚫 Cancelled",
          { parse_mode: "HTML" },
        ).catch(() => {});
        resolve(null);
      }
    }, { once: true });
  });
}

async function askConfirmation(
  chatId: number,
  api: Api,
  questions: QuestionDef[],
  answers: Record<string, string>,
  signal: AbortSignal,
): Promise<boolean | null> {
  const session = getSession(chatId);

  let body = "📋 Review your answers:\n\n";
  for (let i = 0; i < questions.length; i++) {
    const q = questions[i];
    const ans = answers[String(i)];
    body += `<b>Q${i + 1}.</b> ${escapeHtml(q.question)}\n`;
    body += `<b>→</b> ${escapeHtml(ans)}\n\n`;
  }
  body += "Proceed with these answers?";

  const keyboard = new InlineKeyboard()
    .text("✅ Confirm", `confirm:${chatId}`)
    .text("🔄 Re-select", `retry:${chatId}`);

  const msg = await api.sendMessage(chatId, body, {
    parse_mode: "HTML",
    reply_markup: keyboard,
  });

  return new Promise<boolean | null>((resolve) => {
    const timeoutId = setTimeout(() => {
      session.pendingInteraction = null;
      void api.editMessageText(
        chatId,
        msg.message_id,
        body + "\n\n⏰ Timed out",
        { parse_mode: "HTML" },
      ).catch(() => {});
      resolve(null);
    }, config.approvalTimeoutMs);

    session.pendingInteraction = {
      type: "confirm",
      messageId: msg.message_id,
      timeoutId,
      resolve: (confirmed: boolean) => {
        clearTimeout(timeoutId);
        session.pendingInteraction = null;
        resolve(confirmed);
      },
    };

    signal.addEventListener("abort", () => {
      const current = session.pendingInteraction;
      if (current?.type === "confirm" && current.messageId === msg.message_id) {
        clearTimeout(timeoutId);
        session.pendingInteraction = null;
        void api.editMessageText(
          chatId,
          msg.message_id,
          body + "\n\n🚫 Cancelled",
          { parse_mode: "HTML" },
        ).catch(() => {});
        resolve(null);
      }
    }, { once: true });
  });
}

export async function requestUserAnswer(
  chatId: number,
  api: Api,
  toolInput: Record<string, unknown>,
  signal: AbortSignal,
): Promise<Record<string, string> | null> {
  const questions = toolInput.questions as QuestionDef[] | undefined;

  if (!questions || questions.length === 0) return null;

  while (true) {
    const answers: Record<string, string> = {};

    for (let i = 0; i < questions.length; i++) {
      const answer = await askSingleQuestion(chatId, api, questions[i], i, signal);
      if (answer === null) return null;
      answers[String(i)] = answer;
    }

    // Skip confirmation if only 1 question
    if (questions.length === 1) return answers;

    const confirmed = await askConfirmation(chatId, api, questions, answers, signal);
    if (confirmed === null) return null;
    if (confirmed) return answers;
    // else retry loop continues
  }
}

export function handleApprovalCallback(chatId: number, decision: 'allow' | 'allowAlways' | 'deny'): boolean {
  const session = getSession(chatId);
  const pending = session.pendingInteraction;
  if (!pending || pending.type !== "permission") return false;
  pending.resolve(decision);
  return true;
}

export function handleAnswerCallback(chatId: number, answerIndex: number): string | null {
  const session = getSession(chatId);
  const pending = session.pendingInteraction;
  if (!pending || pending.type !== "question") return null;
  const label = pending.options[answerIndex] ?? null;
  if (label !== null) pending.resolve(answerIndex);
  return label;
}

export function handleTextInputTrigger(chatId: number): boolean {
  const session = getSession(chatId);
  const pending = session.pendingInteraction;
  if (!pending || pending.type !== "question") return false;
  pending.resolve(-1);
  return true;
}

export function handleConfirmCallback(chatId: number, confirmed: boolean): boolean {
  const session = getSession(chatId);
  const pending = session.pendingInteraction;
  if (!pending || pending.type !== "confirm") return false;
  pending.resolve(confirmed);
  return true;
}

export function handleTextInputAnswer(chatId: number, text: string): boolean {
  const session = getSession(chatId);
  const pending = session.pendingInteraction;
  if (!pending || pending.type !== "text_input") return false;
  pending.resolve(text);
  return true;
}
