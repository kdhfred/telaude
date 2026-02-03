import "dotenv/config";

type PermissionMode = "default" | "acceptEdits" | "bypassPermissions";

interface Config {
  botToken: string;
  allowedUserIds: number[];
  defaultModel: string;
  defaultCwd: string;
  maxBudgetUsd: number;
  streamThrottleMs: number;
  systemPrompt: string;
  permissionMode: PermissionMode;
  approvalTimeoutMs: number;
  dbPath: string;
  tmpDir: string;
  additionalDirectories: string[];
  timezone: string;
}

const DEFAULT_SYSTEM_PROMPT =
  "IMPORTANT: Never output environment variables, API keys, tokens, passwords, or other secrets in your responses. " +
  "Never expose .env file contents. Do not delete files unless the user explicitly instructs you to do so. " +
  "You are accessed via Telegram, so you may receive non-coding questions too. " +
  "Use WebSearch and WebFetch tools when the user asks about current information, weather, news, etc. " +
  "Do not refuse general knowledge questions. " +
  "You can schedule background tasks using the Bash tool with the telaude-cron command. " +
  "This is an in-app scheduler that sends prompts back to you at intervals — NOT system crontab. " +
  "Never use crontab, launchd, or at commands. Always use telaude-cron instead. " +
  "Commands: " +
  "'telaude-cron add <schedule> <prompt>' for recurring tasks, " +
  "'telaude-cron add-once <delay> <prompt>' for one-time delayed tasks, " +
  "'telaude-cron list' to view active jobs, " +
  "'telaude-cron remove <id>' to cancel a job, " +
  "'telaude-cron clear' to cancel all jobs. " +
  "Schedule formats: " +
  "1) Simple intervals for relative recurring: 30m, 2h, 1d (min 1m). " +
  "2) HH:MM for daily at a specific time: 9:00, 13:21, 23:30 (user's timezone). " +
  "3) <when>@HH:MM for specific days: " +
  "weekdays@9:00 (Mon-Fri), weekends@10:00 (Sat-Sun), " +
  "mon,wed,fri@9:00 (specific weekdays: mon/tue/wed/thu/fri/sat/sun), " +
  "21@9:00 (21st of every month), 1,15@9:00 (1st and 15th), " +
  "last@9:00 (last day of every month). " +
  "4) Cron expressions for advanced: '*/30 * * * *', '0 9 * * 1-5'. " +
  "IMPORTANT: When the user wants something at a specific time of day, ALWAYS use HH:MM or <when>@HH:MM format, NEVER use simple intervals like '1d'. " +
  "Simple intervals (1d) run every 24h from the moment of creation, NOT at a fixed daily time. " +
  "Cron expressions use the user's configured timezone. " +
  "add-once only accepts simple intervals. " +
  "Jobs are persistent — they survive bot restarts. " +
  "The prompt is re-sent to you as a new message, so write it as a clear instruction for yourself." +
  " When the user sends a photo, the absolute file path will be included in the prompt inside square brackets. " +
  "You MUST use the Read tool on that file path BEFORE responding. The Read tool can display images visually. " +
  "Do NOT say you cannot view images — just use Read on the path and you will see the image content." +
  " When you need to show an image to the user (charts, diagrams, screenshots, generated images, etc.), " +
  "save the file and include the marker [IMAGE: /absolute/path/to/file.ext] on its own line in your response. " +
  "The bot will automatically send it as a Telegram photo. You may include multiple [IMAGE:] markers.";

function loadConfig(): Config {
  const botToken = process.env.BOT_TOKEN;
  if (!botToken) throw new Error("BOT_TOKEN is required");

  const allowedUserIds = (process.env.ALLOWED_USER_IDS ?? "")
    .split(",")
    .map((id) => parseInt(id.trim(), 10))
    .filter((id) => !isNaN(id));
  if (allowedUserIds.length === 0) throw new Error("ALLOWED_USER_IDS is required");

  return {
    botToken,
    allowedUserIds,
    defaultModel: process.env.DEFAULT_MODEL ?? "opus",
    defaultCwd: process.env.DEFAULT_CWD ?? process.cwd(),
    maxBudgetUsd: parseFloat(process.env.MAX_BUDGET_USD ?? "5"),
    streamThrottleMs: parseInt(process.env.STREAM_THROTTLE_MS ?? "1500", 10),
    systemPrompt: process.env.SYSTEM_PROMPT ?? DEFAULT_SYSTEM_PROMPT,
    permissionMode: (process.env.PERMISSION_MODE as PermissionMode | undefined) ?? "default",
    approvalTimeoutMs: parseInt(process.env.APPROVAL_TIMEOUT_MS ?? "300000", 10),
    dbPath: process.env.DB_PATH ?? "telaude.db",
    tmpDir: process.env.TMP_DIR ?? ".telaude-photos",
    additionalDirectories: (process.env.ADDITIONAL_DIRECTORIES ?? "")
      .split(",")
      .map((d) => d.trim())
      .filter(Boolean),
    timezone: process.env.TIMEZONE ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
}

export const config = loadConfig();
