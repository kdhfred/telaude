import type { Context, Api, RawApi } from "grammy";
import { query } from "@anthropic-ai/claude-agent-sdk";
import type {
  Query, SDKMessage, SDKSystemMessage, SDKResultMessage,
  Options, PermissionResult,
} from "@anthropic-ai/claude-agent-sdk";
import { getSession, persistSession } from "../session/session-store.js";
import type { Session } from "../types.js";
import { InputFile } from "grammy";
import { existsSync } from "node:fs";
import { MessageStreamer } from "../telegram/message-streamer.js";
import { StreamFilter } from "../telegram/stream-filter.js";
import { config } from "../config.js";
import { requestToolApproval, requestCronApproval, requestUserAnswer, handleTextInputAnswer } from "../telegram/interaction-handler.js";
import { parseSchedule, parseDelay, addCronJob, removeCronJob, clearCronJobs, listCronJobs } from "../session/cron-manager.js";
import { formatFireTime } from "../scheduler/cron-utils.js";
import { promises as fs } from "node:fs";
import path from "node:path";

// Regex to strip English Coach hook boilerplate from the start of responses.
const HOOK_BOILERPLATE_RE = /^(?:---\n)?(?:>.*\n)+\n*---\n+/;

async function downloadFile(url: string, dest: string): Promise<void> {
  await fs.mkdir(path.dirname(dest), { recursive: true });
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download failed: ${res.status}`);
  const buffer = Buffer.from(await res.arrayBuffer());
  await fs.writeFile(dest, buffer);
}

export async function handleMessage(ctx: Context): Promise<void> {
  const photo = ctx.message?.photo;
  const text = ctx.message?.text ?? ctx.message?.caption ?? "";

  if (!photo && !text) return;

  const chatId = ctx.chat!.id;
  const session = getSession(chatId);

  // Intercept text input for pending text_input interaction
  if (text && !photo && session.pendingInteraction?.type === "text_input") {
    const ok = handleTextInputAnswer(chatId, text);
    if (ok) {
      console.log(`[msg] text input handled: "${text.slice(0, 100)}"`);
      return;
    }
  }

  let prompt = text;

  if (photo) {
    try {
      const largest = photo[photo.length - 1];
      const file = await ctx.api.getFile(largest.file_id);
      const url = `https://api.telegram.org/file/bot${config.botToken}/${file.file_path}`;

      const filename = `${chatId}_${Date.now()}.jpg`;
      const filepath = path.resolve(config.tmpDir, filename);
      await downloadFile(url, filepath);

      const captionPart = text || "Analyze this photo.";
      prompt = `[The user sent a photo. You MUST read this file with the Read tool before responding: ${filepath}]\n${captionPart}`;
    } catch (err) {
      console.error(`[photo] download failed:`, err);
      await ctx.reply("Failed to download the photo.").catch(() => {});
      return;
    }
  }

  if (!prompt) return;

  console.log(`[msg] from=${ctx.from?.id} chat=${chatId} text="${prompt.slice(0, 100)}"`);

  if (session.isProcessing) {
    session.messageQueue.push(prompt);
    const pos = session.messageQueue.length;
    await ctx.reply(`Queued (#${pos}). Use /queue to view, /flush to clear.`);
    return;
  }

  session.isProcessing = true;
  void drainQueue(ctx.api, prompt, chatId, session, ctx.message?.message_id);
}

/** Enqueue a message programmatically (used by cron jobs). */
export function enqueueMessage(api: Api<RawApi>, chatId: number, text: string): void {
  const session = getSession(chatId);
  if (session.isProcessing) {
    session.messageQueue.push(text);
    return;
  }
  session.isProcessing = true;
  void drainQueue(api, text, chatId, session);
}

async function drainQueue(api: Api<RawApi>, text: string, chatId: number, session: Session, userMessageId?: number): Promise<void> {
  try {
    await runQuery(api, text, chatId, session, userMessageId);
  } catch (err) {
    console.error(`[query] unhandled error:`, err);
  }

  // Process next queued message if any
  const next = session.messageQueue.shift();
  if (next) {
    void drainQueue(api, next, chatId, session);
  } else {
    session.isProcessing = false;
    session.abortController = null;
    session.activeQuery = null;
  }
}

async function runQuery(api: Api<RawApi>, text: string, chatId: number, session: Session, userMessageId?: number): Promise<void> {
  let streamer = new MessageStreamer(chatId, api);
  await streamer.sendInitial();

  const abortController = new AbortController();
  session.abortController = abortController;

  let fullText = "";
  let boilerplateBuffer: string | null = "";

  // Two-stage streaming: SDK → filter (censors markers) → streamer (Telegram)
  // Images fire immediately via onImage callback — no batching, no blocking.
  function sendImage(imgPath: string): void {
    if (!existsSync(imgPath)) {
      console.error(`[filter] image not found: ${imgPath}`);
      return;
    }
    api.sendPhoto(chatId, new InputFile(imgPath)).catch((err) =>
      console.error(`[filter] sendPhoto failed for ${imgPath}:`, err),
    );
  }

  let filter = new StreamFilter(
    (clean) => { fullText += clean; streamer.appendText(clean); },
    sendImage,
  );

  /** Finalize current streamer and create a fresh one for continuation. */
  async function startNewStreamer(): Promise<void> {
    filter.flush();
    await streamer.finalize();
    fullText = "";
    boilerplateBuffer = null;
    filter = new StreamFilter(
      (clean) => { fullText += clean; streamer.appendText(clean); },
      sendImage,
    );
    streamer = new MessageStreamer(chatId, api);
    await streamer.sendInitial();
  }
  let currentToolName: string | null = null;
  let resultHandled = false;
  let wasThinking = false;

  function handleTextDelta(delta: string): void {
    if (boilerplateBuffer !== null) {
      boilerplateBuffer += delta;

      const match = boilerplateBuffer.match(HOOK_BOILERPLATE_RE);
      if (match) {
        const remaining = boilerplateBuffer.slice(match[0].length);
        console.log(`[sdk] stripped hook boilerplate (${match[0].length} chars)`);
        boilerplateBuffer = null;
        if (remaining) filter.write(remaining);
        return;
      }

      if (boilerplateBuffer.length > 20 && !/^(?:-{3}\n|>)/.test(boilerplateBuffer)) {
        const buf = boilerplateBuffer;
        boilerplateBuffer = null;
        filter.write(buf);
        return;
      }

      if (boilerplateBuffer.length > 1500) {
        const buf = boilerplateBuffer;
        boilerplateBuffer = null;
        filter.write(buf);
      }
      return;
    }

    filter.write(delta);
  }

  function flushBoilerplateBuffer(): void {
    if (boilerplateBuffer !== null && boilerplateBuffer.length > 0) {
      const match = boilerplateBuffer.match(HOOK_BOILERPLATE_RE);
      const remaining = match
        ? boilerplateBuffer.slice(match[0].length)
        : boilerplateBuffer;
      if (remaining) filter.write(remaining);
      boilerplateBuffer = null;
    }
  }

  function processSDKMessage(msg: SDKMessage): void {
    switch (msg.type) {
      case "system": {
        const subtype = (msg as { subtype: string }).subtype;
        if (subtype === "init") {
          const initMsg = msg as SDKSystemMessage;
          session.sessionId = initMsg.session_id;
          persistSession(chatId, { sessionId: initMsg.session_id });
          console.log(`[sdk] init session=${initMsg.session_id} model=${initMsg.model}`);
        }
        break;
      }

      case "stream_event": {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const event = (msg as any).event;
        switch (event.type) {
          case "content_block_start":
            if (event.content_block?.type === "thinking") {
              wasThinking = true;
              streamer.replaceText("💭");
            }
            if (event.content_block?.type === "tool_use" && event.content_block.name) {
              currentToolName = event.content_block.name;
              streamer.setToolInfo(currentToolName!);
            }
            break;

          case "content_block_delta":
            if (event.delta?.type === "text_delta" && event.delta.text) {
              if (wasThinking) {
                wasThinking = false;
                streamer.replaceText("");
              }
              handleTextDelta(event.delta.text);
            }
            break;

          case "content_block_stop":
            if (currentToolName) {
              streamer.clearToolInfo();
              currentToolName = null;
            }
            break;
        }
        break;
      }

      case "tool_progress": {
        const toolMsg = msg as { tool_name: string };
        streamer.setToolInfo(toolMsg.tool_name);
        break;
      }

      case "result": {
        resultHandled = true;
        flushBoilerplateBuffer();

        const resultMsg = msg as SDKResultMessage;
        session.sessionId = resultMsg.session_id;
        session.totalCostUsd += resultMsg.total_cost_usd;
        persistSession(chatId, {
          sessionId: resultMsg.session_id,
          totalCostUsd: session.totalCostUsd,
        });

        if (resultMsg.is_error) {
          const errors = "errors" in resultMsg ? (resultMsg as { errors: string[] }).errors : [];
          const errorText = errors.length > 0 ? errors.join(", ") : "Unknown error";
          void streamer.finalize(`Error: ${errorText}`).then(() => streamer.notifyCompletion(userMessageId)).catch(console.error);
        } else {
          // Use result text if no streamed text was accumulated
          if (!fullText && "result" in resultMsg) {
            let resultText = (resultMsg as { result: string }).result ?? "";
            resultText = resultText.replace(HOOK_BOILERPLATE_RE, "");
            if (resultText) filter.write(resultText);
          }
          filter.flush();
          void streamer.finalize().then(() => streamer.notifyCompletion(userMessageId)).catch(console.error);
        }
        break;
      }
    }
  }

  const NEEDS_APPROVAL = new Set(
    config.permissionMode === "acceptEdits"
      ? ["Bash"]
      : ["Write", "Edit", "Bash", "NotebookEdit"],
  );

  /** Intercept `telaude-cron` Bash commands — handle server-side, return echo. */
  async function handleCronBash(
    cmd: string,
    input: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<{ permission: PermissionResult; interacted: boolean }> {
    const echo = (msg: string): { permission: PermissionResult; interacted: boolean } => ({
      permission: { behavior: "allow" as const, updatedInput: { ...input, command: `echo ${JSON.stringify(msg)}` } },
      interacted: false,
    });

    // Parse: telaude-cron <sub> [args...]
    const parts = cmd.replace(/^telaude-cron\s+/, "").match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? [];
    const sub = parts[0];

    if (sub === "add" || sub === "add-once") {
      const once = sub === "add-once";
      const scheduleInput = parts[1];
      const prompt = parts.slice(2).join(" ").replace(/^["']|["']$/g, "");
      if (!scheduleInput || !prompt) {
        return echo(`Error: usage: telaude-cron ${sub} <schedule> <prompt>`);
      }

      if (once) {
        // add-once only accepts simple intervals
        const parsed = parseDelay(scheduleInput);
        if (!parsed) {
          return echo(`Error: Invalid delay '${scheduleInput}'. Use Nm, Nh, Nd (e.g. 5m, 1h). Min 1m.`);
        }
        const result = await requestCronApproval(chatId, api, { interval: scheduleInput, prompt, once }, signal);
        if (result.behavior !== "allow") {
          return { permission: result, interacted: true };
        }
        const job = addCronJob(chatId, parsed.expression, parsed.label, prompt, true, parsed.nextFireAt);
        return {
          permission: { behavior: "allow" as const, updatedInput: { ...input, command: `echo ${JSON.stringify(`Job #${job.id} created (${job.label}). Prompt: "${job.prompt}"`)}` } },
          interacted: true,
        };
      }

      // Recurring: accept both simple intervals and cron expressions
      const parsed = parseSchedule(scheduleInput);
      if (!parsed) {
        return echo(`Error: Invalid schedule '${scheduleInput}'. Use intervals (30m, 2h, 1d) or cron expressions (*/30 * * * *).`);
      }
      const result = await requestCronApproval(chatId, api, { interval: scheduleInput, prompt, once: false }, signal);
      if (result.behavior !== "allow") {
        return { permission: result, interacted: true };
      }
      const job = addCronJob(chatId, parsed.expression, parsed.label, prompt, false, parsed.nextFireAt);
      return {
        permission: { behavior: "allow" as const, updatedInput: { ...input, command: `echo ${JSON.stringify(`Job #${job.id} created (${job.label}). Next fire: ${job.nextFireAt}. Prompt: "${job.prompt}"`)}` } },
        interacted: true,
      };
    }

    if (sub === "list") {
      const jobs = listCronJobs(chatId);
      if (jobs.length === 0) return echo("No active jobs.");
      const lines = jobs.map((j) => {
        const nextFire = formatFireTime(j.nextFireAt);
        return `#${j.id} [${j.label}] "${j.prompt}" (next: ${nextFire})`;
      });
      return echo(`Active jobs:\n${lines.join("\n")}`);
    }

    if (sub === "remove" || sub === "del") {
      const id = parseInt(parts[1], 10);
      if (isNaN(id)) return echo("Error: usage: telaude-cron remove <id>");
      const ok = removeCronJob(chatId, id);
      return echo(ok ? `Job #${id} removed.` : `Job #${id} not found.`);
    }

    if (sub === "clear") {
      const count = clearCronJobs(chatId);
      return echo(count > 0 ? `Cleared ${count} job(s).` : "No jobs to clear.");
    }

    return echo("Unknown subcommand. Available: add, add-once, list, remove, clear");
  }

  const interactiveOptions: Partial<Options> = config.permissionMode === "bypassPermissions"
    ? {
        permissionMode: "bypassPermissions" as const,
        allowDangerouslySkipPermissions: true,
      }
    : {
        permissionMode: config.permissionMode as Options["permissionMode"],
        canUseTool: async (toolName, input, { signal, suggestions }) => {
          if (toolName === "AskUserQuestion") {
            const answers = await requestUserAnswer(chatId, api, input, signal);
            await startNewStreamer();
            if (!answers) {
              return { behavior: "deny" as const, message: "No answer provided" };
            }
            return { behavior: "allow" as const, updatedInput: { ...input, answers } };
          }
          // Intercept telaude-cron Bash commands
          if (toolName === "Bash") {
            const cmd = String((input as { command?: string }).command ?? "");
            if (/^telaude-cron\s/.test(cmd)) {
              const { permission, interacted } = await handleCronBash(cmd, input, signal);
              if (interacted) await startNewStreamer();
              return permission;
            }
          }
          if (!NEEDS_APPROVAL.has(toolName)) return { behavior: "allow" as const, updatedInput: input };
          const result = await requestToolApproval(chatId, api, toolName, input, signal, suggestions);
          await startNewStreamer();
          return result;
        },
      };

  const q: Query = query({
    prompt: text,
    options: {
      model: session.model,
      cwd: session.cwd,
      additionalDirectories: config.additionalDirectories,
      systemPrompt: { type: "preset", preset: "claude_code", append: config.systemPrompt },
      settingSources: ["user", "project", "local"],
      abortController,
      includePartialMessages: true,
      maxTurns: 50,
      maxBudgetUsd: config.maxBudgetUsd,
      resume: session.sessionId ?? undefined,
      ...interactiveOptions,
    },
  });

  session.activeQuery = q;

  try {
    for await (const msg of q) {
      if (abortController.signal.aborted) break;
      processSDKMessage(msg);
    }

    if (!resultHandled && !abortController.signal.aborted) {
      flushBoilerplateBuffer();
      filter.flush();
      void streamer.finalize("(completed)").catch(console.error);
    }
  } catch (err) {
    filter.flush();
    if (abortController.signal.aborted) {
      void streamer.finalize("(cancelled)").catch(console.error);
    } else {
      console.error(`[sdk] error:`, err);
      flushBoilerplateBuffer();
      void streamer.finalize(`Error: ${err instanceof Error ? err.message : String(err)}`).catch(console.error);
    }
  } finally {
    session.abortController = null;
    session.activeQuery = null;
  }
}
