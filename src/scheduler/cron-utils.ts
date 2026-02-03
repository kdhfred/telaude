import { Cron } from "croner";
import { config } from "../config.js";

const SIMPLE_INTERVAL_RE = /^(\d+)(m|h|d)$/;
const TIME_OF_DAY_RE = /^(\d{1,2}):(\d{2})$/;
const MIN_INTERVAL_MS = 60_000; // 1 minute

/** Format a Date as SQLite-compatible UTC datetime: "YYYY-MM-DD HH:MM:SS" */
export function toSqliteDatetime(date: Date): string {
  return date.toISOString().replace("T", " ").replace(/\.\d{3}Z$/, "");
}

/**
 * Format a UTC datetime string for display in the configured timezone.
 * Input: SQLite UTC datetime "YYYY-MM-DD HH:MM:SS"
 * Output: localized string like "2024-01-15 09:30:00 (KST)"
 */
export function formatFireTime(utcDatetime: string): string {
  // Parse SQLite UTC datetime back to Date
  const date = new Date(utcDatetime + "Z");
  return date.toLocaleString("en-US", {
    timeZone: config.timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export interface ParsedSchedule {
  expression: string;  // stored in DB: "30m" or "*/30 * * * *"
  label: string;       // display: "every 30m" or "*/30 * * * *"
  nextFireAt: string;  // SQLite datetime format (UTC)
  once: false;
}

export interface ParsedDelay {
  expression: string;  // "5m"
  label: string;       // "once after 5m"
  nextFireAt: string;  // SQLite datetime format (UTC)
  once: true;
}

/** Parse a simple interval string like "30m", "2h", "1d" into milliseconds. */
export function parseSimpleInterval(input: string): { ms: number; label: string } | null {
  const match = input.match(SIMPLE_INTERVAL_RE);
  if (!match) return null;

  const value = parseInt(match[1], 10);
  const unit = match[2];
  let ms: number;

  switch (unit) {
    case "m": ms = value * 60_000; break;
    case "h": ms = value * 3_600_000; break;
    case "d": ms = value * 86_400_000; break;
    default: return null;
  }

  if (ms < MIN_INTERVAL_MS) return null;
  return { ms, label: input };
}

/** Parse HH:MM time-of-day format into a daily cron expression. */
export function parseTimeOfDay(input: string): { expression: string; label: string } | null {
  const match = input.match(TIME_OF_DAY_RE);
  if (!match) return null;

  const hour = parseInt(match[1], 10);
  const minute = parseInt(match[2], 10);

  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;

  const expression = `${minute} ${hour} * * *`;
  const label = `daily at ${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  return { expression, label };
}

const SHORTHAND_RE = /^(.+)@(\d{1,2}):(\d{2})$/;

const DAY_MAP: Record<string, number> = {
  sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6,
};

function ordinal(n: number): string {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

/** Parse <when>@HH:MM shorthand format for weekdays, monthly dates, last-day-of-month, weekdays/weekends keywords. */
export function parseScheduleShorthand(input: string): { expression: string; label: string } | null {
  const match = input.match(SHORTHAND_RE);
  if (!match) return null;

  const whenPart = match[1].toLowerCase().trim();
  const hour = parseInt(match[2], 10);
  const minute = parseInt(match[3], 10);

  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;

  const timeStr = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;

  // Keywords
  if (whenPart === "weekdays") {
    return { expression: `${minute} ${hour} * * 1-5`, label: `weekdays at ${timeStr}` };
  }
  if (whenPart === "weekends") {
    return { expression: `${minute} ${hour} * * 0,6`, label: `weekends at ${timeStr}` };
  }
  if (whenPart === "last" || whenPart === "l") {
    return { expression: `${minute} ${hour} L * *`, label: `last day of month at ${timeStr}` };
  }

  // Weekday names: mon,wed,fri
  const dayParts = whenPart.split(",").map(s => s.trim());
  if (dayParts.length > 0 && dayParts.every(d => d in DAY_MAP)) {
    const dayNums = [...new Set(dayParts.map(d => DAY_MAP[d]))].sort((a, b) => a - b);
    return {
      expression: `${minute} ${hour} * * ${dayNums.join(",")}`,
      label: `${dayParts.join(",")} at ${timeStr}`,
    };
  }

  // Day-of-month: 21, 1,15, 1st, 21st
  const monthDayParts = whenPart.split(",").map(s => s.trim().replace(/(st|nd|rd|th)$/i, ""));
  if (monthDayParts.length > 0 && monthDayParts.every(d => /^\d{1,2}$/.test(d))) {
    const days = monthDayParts.map(d => parseInt(d, 10));
    if (days.every(d => d >= 1 && d <= 31)) {
      const sorted = [...new Set(days)].sort((a, b) => a - b);
      const dayLabel = sorted.map(d => ordinal(d)).join(",");
      return {
        expression: `${minute} ${hour} ${sorted.join(",")} * *`,
        label: `${dayLabel} of month at ${timeStr}`,
      };
    }
  }

  return null;
}

/** Compute next fire time from a cron expression using croner (timezone-aware). */
export function computeNextFireTime(expression: string): string | null {
  try {
    const job = new Cron(expression, { timezone: config.timezone });
    const next = job.nextRun();
    if (!next) return null;
    return toSqliteDatetime(next);
  } catch {
    return null;
  }
}

/** Compute next fire time from a simple interval (now + ms). */
function computeDelayFireTime(ms: number): string {
  return toSqliteDatetime(new Date(Date.now() + ms));
}

/** Parse a schedule input: simple interval ("30m") or cron expression ("0 9 * * 1-5"). */
export function parseSchedule(input: string): ParsedSchedule | null {
  // Try simple interval first
  const simple = parseSimpleInterval(input);
  if (simple) {
    return {
      expression: input,
      label: `every ${input}`,
      nextFireAt: computeDelayFireTime(simple.ms),
      once: false,
    };
  }

  // Try HH:MM time-of-day format (e.g., "13:21" → daily at 13:21)
  const tod = parseTimeOfDay(input);
  if (tod) {
    const nextFire = computeNextFireTime(tod.expression);
    if (nextFire) {
      return {
        expression: tod.expression,
        label: tod.label,
        nextFireAt: nextFire,
        once: false,
      };
    }
  }

  // Try <when>@HH:MM shorthand (weekdays, monthly dates, etc.)
  const shorthand = parseScheduleShorthand(input);
  if (shorthand) {
    const nextFire = computeNextFireTime(shorthand.expression);
    if (nextFire) {
      return {
        expression: shorthand.expression,
        label: shorthand.label,
        nextFireAt: nextFire,
        once: false,
      };
    }
  }

  // Try cron expression
  const nextFire = computeNextFireTime(input);
  if (nextFire) {
    return {
      expression: input,
      label: input,
      nextFireAt: nextFire,
      once: false,
    };
  }

  return null;
}

/**
 * Parse a delay for one-time jobs (only simple intervals allowed).
 */
export function parseDelay(input: string): ParsedDelay | null {
  const simple = parseSimpleInterval(input);
  if (!simple) return null;

  return {
    expression: input,
    label: `once after ${input}`,
    nextFireAt: computeDelayFireTime(simple.ms),
    once: true,
  };
}

/**
 * Compute the next fire time for a recurring job after it fires.
 * For simple intervals: previousFireAt + interval (prevents drift).
 * For cron expressions: croner nextRun() (timezone-aware).
 */
export function computeNextRecurrence(expression: string, previousFireAt: string): string | null {
  // Try simple interval
  const simple = parseSimpleInterval(expression);
  if (simple) {
    // Compute from scheduled time to prevent drift
    const prevDate = new Date(previousFireAt + "Z");
    const nextFromPrev = new Date(prevDate.getTime() + simple.ms);
    // If the computed time is in the past (bot was down), fall back to now + interval
    if (nextFromPrev.getTime() <= Date.now()) {
      return toSqliteDatetime(new Date(Date.now() + simple.ms));
    }
    return toSqliteDatetime(nextFromPrev);
  }

  // Cron expression — croner handles it correctly from "now"
  return computeNextFireTime(expression);
}
