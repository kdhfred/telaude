import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Mock config BEFORE importing cron-utils (it imports config at module level via formatFireTime)
vi.mock("../src/config.js", () => ({
  config: {
    timezone: "UTC",
    dbPath: ":memory:",
    botToken: "test",
    allowedUserIds: [1],
    defaultModel: "opus",
    defaultCwd: "/tmp",
    maxBudgetUsd: 5,
    streamThrottleMs: 1500,
    systemPrompt: "",
    permissionMode: "default",
    approvalTimeoutMs: 300000,
    tmpDir: "/tmp",
    additionalDirectories: [],
  },
}));

import {
  toSqliteDatetime,
  parseSimpleInterval,
  parseTimeOfDay,
  parseScheduleShorthand,
  parseSchedule,
  parseDelay,
  computeNextRecurrence,
} from "../src/scheduler/cron-utils.js";

// ---------------------------------------------------------------------------
// toSqliteDatetime
// ---------------------------------------------------------------------------
describe("toSqliteDatetime", () => {
  it("converts a Date to 'YYYY-MM-DD HH:MM:SS' UTC format", () => {
    const date = new Date("2026-02-03T14:05:09.123Z");
    expect(toSqliteDatetime(date)).toBe("2026-02-03 14:05:09");
  });

  it("pads single-digit month/day/hour/minute/second", () => {
    const date = new Date("2026-01-02T03:04:05.000Z");
    expect(toSqliteDatetime(date)).toBe("2026-01-02 03:04:05");
  });

  it("handles midnight exactly", () => {
    const date = new Date("2026-06-15T00:00:00.000Z");
    expect(toSqliteDatetime(date)).toBe("2026-06-15 00:00:00");
  });

  it("strips milliseconds", () => {
    const date = new Date("2026-12-31T23:59:59.999Z");
    expect(toSqliteDatetime(date)).toBe("2026-12-31 23:59:59");
  });
});

// ---------------------------------------------------------------------------
// parseSimpleInterval
// ---------------------------------------------------------------------------
describe("parseSimpleInterval", () => {
  it("parses '30m' to 1800000ms", () => {
    const result = parseSimpleInterval("30m");
    expect(result).not.toBeNull();
    expect(result!.ms).toBe(1_800_000);
    expect(result!.label).toBe("30m");
  });

  it("parses '2h' to 7200000ms", () => {
    const result = parseSimpleInterval("2h");
    expect(result).not.toBeNull();
    expect(result!.ms).toBe(7_200_000);
  });

  it("parses '1d' to 86400000ms", () => {
    const result = parseSimpleInterval("1d");
    expect(result).not.toBeNull();
    expect(result!.ms).toBe(86_400_000);
  });

  it("returns null for '0m' (below minimum 1 minute)", () => {
    expect(parseSimpleInterval("0m")).toBeNull();
  });

  it("returns null for alphabetic nonsense 'abc'", () => {
    expect(parseSimpleInterval("abc")).toBeNull();
  });

  it("returns null for empty string", () => {
    expect(parseSimpleInterval("")).toBeNull();
  });

  it("returns null for negative value", () => {
    expect(parseSimpleInterval("-5m")).toBeNull();
  });

  it("parses '1m' exactly at the minimum threshold", () => {
    const result = parseSimpleInterval("1m");
    expect(result).not.toBeNull();
    expect(result!.ms).toBe(60_000);
  });
});

// ---------------------------------------------------------------------------
// parseTimeOfDay
// ---------------------------------------------------------------------------
describe("parseTimeOfDay", () => {
  it("parses 13:21 to daily cron", () => {
    const result = parseTimeOfDay("13:21");
    expect(result).not.toBeNull();
    expect(result!.expression).toBe("21 13 * * *");
    expect(result!.label).toBe("daily at 13:21");
  });

  it("parses 9:00 to daily cron", () => {
    const result = parseTimeOfDay("9:00");
    expect(result).not.toBeNull();
    expect(result!.expression).toBe("0 9 * * *");
    expect(result!.label).toBe("daily at 09:00");
  });

  it("parses 0:30 to daily cron (midnight)", () => {
    const result = parseTimeOfDay("0:30");
    expect(result).not.toBeNull();
    expect(result!.expression).toBe("30 0 * * *");
    expect(result!.label).toBe("daily at 00:30");
  });

  it("parses 23:59", () => {
    const result = parseTimeOfDay("23:59");
    expect(result).not.toBeNull();
    expect(result!.expression).toBe("59 23 * * *");
    expect(result!.label).toBe("daily at 23:59");
  });

  it("rejects invalid hour 25:00", () => {
    expect(parseTimeOfDay("25:00")).toBeNull();
  });

  it("rejects invalid minute 13:60", () => {
    expect(parseTimeOfDay("13:60")).toBeNull();
  });

  it("rejects non-time strings", () => {
    expect(parseTimeOfDay("30m")).toBeNull();
    expect(parseTimeOfDay("abc")).toBeNull();
    expect(parseTimeOfDay("")).toBeNull();
  });

  it("rejects single digit minute like 13:1", () => {
    // Must be HH:MM with 2-digit minutes
    expect(parseTimeOfDay("13:1")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// parseScheduleShorthand
// ---------------------------------------------------------------------------
describe("parseScheduleShorthand", () => {
  // Weekday names
  it("parses mon,wed,fri@9:00", () => {
    const r = parseScheduleShorthand("mon,wed,fri@9:00");
    expect(r).not.toBeNull();
    expect(r!.expression).toBe("0 9 * * 1,3,5");
    expect(r!.label).toBe("mon,wed,fri at 09:00");
  });

  it("parses single weekday thu@18:30", () => {
    const r = parseScheduleShorthand("thu@18:30");
    expect(r).not.toBeNull();
    expect(r!.expression).toBe("30 18 * * 4");
    expect(r!.label).toBe("thu at 18:30");
  });

  it("deduplicates and sorts weekday numbers", () => {
    const r = parseScheduleShorthand("fri,mon,fri@12:00");
    expect(r).not.toBeNull();
    expect(r!.expression).toBe("0 12 * * 1,5");
  });

  // Keywords
  it("parses weekdays@9:00", () => {
    const r = parseScheduleShorthand("weekdays@9:00");
    expect(r).not.toBeNull();
    expect(r!.expression).toBe("0 9 * * 1-5");
    expect(r!.label).toBe("weekdays at 09:00");
  });

  it("parses weekends@10:00", () => {
    const r = parseScheduleShorthand("weekends@10:00");
    expect(r).not.toBeNull();
    expect(r!.expression).toBe("0 10 * * 0,6");
    expect(r!.label).toBe("weekends at 10:00");
  });

  // Last day of month
  it("parses last@9:00", () => {
    const r = parseScheduleShorthand("last@9:00");
    expect(r).not.toBeNull();
    expect(r!.expression).toBe("0 9 L * *");
    expect(r!.label).toBe("last day of month at 09:00");
  });

  it("parses L@9:00 (alias for last)", () => {
    const r = parseScheduleShorthand("L@9:00");
    expect(r).not.toBeNull();
    expect(r!.expression).toBe("0 9 L * *");
  });

  // Day of month
  it("parses 21@9:00 (21st of every month)", () => {
    const r = parseScheduleShorthand("21@9:00");
    expect(r).not.toBeNull();
    expect(r!.expression).toBe("0 9 21 * *");
    expect(r!.label).toBe("21st of month at 09:00");
  });

  it("parses 1,15@9:00 (1st and 15th)", () => {
    const r = parseScheduleShorthand("1,15@9:00");
    expect(r).not.toBeNull();
    expect(r!.expression).toBe("0 9 1,15 * *");
    expect(r!.label).toBe("1st,15th of month at 09:00");
  });

  it("handles ordinal suffixes: 1st,15th@9:00", () => {
    const r = parseScheduleShorthand("1st,15th@9:00");
    expect(r).not.toBeNull();
    expect(r!.expression).toBe("0 9 1,15 * *");
  });

  it("handles 2nd,3rd,21st ordinal suffixes", () => {
    const r = parseScheduleShorthand("2nd,3rd@10:00");
    expect(r).not.toBeNull();
    expect(r!.expression).toBe("0 10 2,3 * *");
  });

  // Edge cases
  it("rejects invalid hour", () => {
    expect(parseScheduleShorthand("mon@25:00")).toBeNull();
  });

  it("rejects invalid minute", () => {
    expect(parseScheduleShorthand("mon@9:60")).toBeNull();
  });

  it("rejects day-of-month 0", () => {
    expect(parseScheduleShorthand("0@9:00")).toBeNull();
  });

  it("rejects day-of-month 32", () => {
    expect(parseScheduleShorthand("32@9:00")).toBeNull();
  });

  it("rejects string without @", () => {
    expect(parseScheduleShorthand("weekdays")).toBeNull();
    expect(parseScheduleShorthand("13:21")).toBeNull();
  });

  it("rejects mixed weekday and number", () => {
    // "mon,15" is not valid — can't mix weekdays with month days
    expect(parseScheduleShorthand("mon,15@9:00")).toBeNull();
  });

  it("rejects empty when part", () => {
    expect(parseScheduleShorthand("@9:00")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// parseSchedule
// ---------------------------------------------------------------------------
describe("parseSchedule", () => {
  beforeEach(() => {
    vi.spyOn(Date, "now").mockReturnValue(
      new Date("2026-02-03T10:00:00.000Z").getTime(),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("parses simple interval '30m' into a recurring schedule", () => {
    const result = parseSchedule("30m");
    expect(result).not.toBeNull();
    expect(result!.expression).toBe("30m");
    expect(result!.label).toBe("every 30m");
    expect(result!.once).toBe(false);
    // nextFireAt should be ~30 minutes from the mocked now
    expect(result!.nextFireAt).toBe("2026-02-03 10:30:00");
  });

  it("parses HH:MM time-of-day format", () => {
    const result = parseSchedule("13:21");
    expect(result).not.toBeNull();
    expect(result!.expression).toBe("21 13 * * *");
    expect(result!.label).toBe("daily at 13:21");
    expect(result!.once).toBe(false);
    expect(result!.nextFireAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  });

  it("parses cron expression '0 9 * * 1-5'", () => {
    const result = parseSchedule("0 9 * * 1-5");
    expect(result).not.toBeNull();
    expect(result!.expression).toBe("0 9 * * 1-5");
    expect(result!.once).toBe(false);
    // nextFireAt should be a valid datetime string
    expect(result!.nextFireAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  });

  it("returns null for invalid input 'xyz'", () => {
    expect(parseSchedule("xyz")).toBeNull();
  });

  it("returns null for empty string", () => {
    expect(parseSchedule("")).toBeNull();
  });

  it("parses weekday shorthand mon,wed,fri@9:00", () => {
    const result = parseSchedule("mon,wed,fri@9:00");
    expect(result).not.toBeNull();
    expect(result!.expression).toBe("0 9 * * 1,3,5");
    expect(result!.label).toBe("mon,wed,fri at 09:00");
    expect(result!.once).toBe(false);
    expect(result!.nextFireAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  });

  it("parses monthly day shorthand 21@9:00", () => {
    const result = parseSchedule("21@9:00");
    expect(result).not.toBeNull();
    expect(result!.expression).toBe("0 9 21 * *");
    expect(result!.once).toBe(false);
  });

  it("parses last day of month last@9:00", () => {
    const result = parseSchedule("last@9:00");
    expect(result).not.toBeNull();
    expect(result!.expression).toBe("0 9 L * *");
    expect(result!.once).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// parseDelay
// ---------------------------------------------------------------------------
describe("parseDelay", () => {
  beforeEach(() => {
    vi.spyOn(Date, "now").mockReturnValue(
      new Date("2026-02-03T10:00:00.000Z").getTime(),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("parses '5m' into a one-time delay", () => {
    const result = parseDelay("5m");
    expect(result).not.toBeNull();
    expect(result!.expression).toBe("5m");
    expect(result!.label).toBe("once after 5m");
    expect(result!.once).toBe(true);
    expect(result!.nextFireAt).toBe("2026-02-03 10:05:00");
  });

  it("returns null for invalid input", () => {
    expect(parseDelay("xyz")).toBeNull();
  });

  it("returns null for cron expressions (only simple intervals allowed)", () => {
    expect(parseDelay("0 9 * * 1-5")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// computeNextRecurrence
// ---------------------------------------------------------------------------
describe("computeNextRecurrence", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("computes next fire from previousFireAt for simple intervals (no drift)", () => {
    const fakeNow = new Date("2026-02-03T10:00:05.000Z").getTime();
    vi.spyOn(Date, "now").mockReturnValue(fakeNow);

    // Job was scheduled at 10:00:00, fired 5 seconds late
    const result = computeNextRecurrence("30m", "2026-02-03 10:00:00");
    // Next should be 10:30:00, NOT 10:30:05
    expect(result).toBe("2026-02-03 10:30:00");
  });

  it("falls back to now + interval when previousFireAt is very old", () => {
    const fakeNow = new Date("2026-02-03T12:00:00.000Z").getTime();
    vi.spyOn(Date, "now").mockReturnValue(fakeNow);

    // Job was scheduled at 10:00:00 but bot was down for 2 hours
    const result = computeNextRecurrence("30m", "2026-02-03 10:00:00");
    // 10:00 + 30m = 10:30, which is in the past -> fallback to 12:00 + 30m = 12:30
    expect(result).toBe("2026-02-03 12:30:00");
  });

  it("computes correctly for 1h interval with slight delay", () => {
    const fakeNow = new Date("2026-02-03T11:00:02.000Z").getTime();
    vi.spyOn(Date, "now").mockReturnValue(fakeNow);

    const result = computeNextRecurrence("1h", "2026-02-03 11:00:00");
    // 11:00 + 1h = 12:00, which is in the future relative to 11:00:02
    expect(result).toBe("2026-02-03 12:00:00");
  });

  it("returns a future datetime for cron expressions", () => {
    // Don't mock Date.now here — croner uses real system time internally
    const result = computeNextRecurrence("0 9 * * 1-5", "2026-02-03 09:00:00");
    expect(result).not.toBeNull();
    // Should be a valid datetime string
    expect(result).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    // The next fire should be in the future relative to real time
    const nextDate = new Date(result! + "Z");
    expect(nextDate.getTime()).toBeGreaterThan(Date.now());
    // Should be at 09:00 on a weekday
    expect(result).toMatch(/ 09:00:00$/);
  });

  it("returns null for completely invalid expression", () => {
    const fakeNow = new Date("2026-02-03T10:00:00.000Z").getTime();
    vi.spyOn(Date, "now").mockReturnValue(fakeNow);

    // "xyz" is neither a simple interval nor a valid cron expression
    const result = computeNextRecurrence("xyz", "2026-02-03 10:00:00");
    expect(result).toBeNull();
  });
});
