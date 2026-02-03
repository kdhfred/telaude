import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import Database from "better-sqlite3";

// ---------------------------------------------------------------------------
// Module-level mocks -- must be declared before any imports that use them
// ---------------------------------------------------------------------------

let testDb: Database.Database;

vi.mock("../src/db/database.js", () => ({
  getDb: () => testDb,
  closeDb: () => {},
}));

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

const mockEnqueueMessage = vi.fn();
vi.mock("../src/bot/message-handler.js", () => ({
  enqueueMessage: (...args: unknown[]) => mockEnqueueMessage(...args),
}));

// Now import modules under test
import {
  getDueJobs,
  insertCronJob,
  updateNextFireAt,
  deleteCronJob,
  popDueJobs,
} from "../src/db/cron-repo.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function createTestDb(): Database.Database {
  const db = new Database(":memory:");
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      chat_id        INTEGER PRIMARY KEY,
      session_id     TEXT,
      model          TEXT NOT NULL DEFAULT 'opus',
      cwd            TEXT NOT NULL,
      total_cost_usd REAL NOT NULL DEFAULT 0,
      updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS cron_jobs (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id       INTEGER NOT NULL REFERENCES sessions(chat_id) ON DELETE CASCADE,
      expression    TEXT NOT NULL,
      label         TEXT NOT NULL,
      prompt        TEXT NOT NULL,
      once          INTEGER NOT NULL DEFAULT 0,
      next_fire_at  TEXT NOT NULL,
      created_at    TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_cron_next_fire ON cron_jobs(next_fire_at);
  `);
  // Insert a session row so foreign key constraint is satisfied
  db.prepare(
    "INSERT INTO sessions (chat_id, model, cwd) VALUES (?, ?, ?)",
  ).run(123, "opus", "/tmp");
  return db;
}

function insertJob(
  chatId: number,
  expression: string,
  label: string,
  prompt: string,
  once: boolean,
  nextFireAt: string,
) {
  return insertCronJob(chatId, expression, label, prompt, once, nextFireAt);
}

/**
 * Simulate what tick() does: get due jobs, process each one.
 * This mirrors the scheduler.ts tick() logic so we can test it
 * without needing to start/stop the real timer.
 */
function simulateTick(api: unknown): void {
  const jobs = popDueJobs();
  for (const job of jobs) {
    try {
      mockEnqueueMessage(api, job.chatId, job.prompt);
    } catch (err) {
      console.error(`[test-tick] error firing job #${job.id}:`, err);
    }
  }
}

// ---------------------------------------------------------------------------
// Tests: cron-repo
// ---------------------------------------------------------------------------

describe("cron-repo", () => {
  beforeEach(() => {
    testDb = createTestDb();
  });

  afterEach(() => {
    testDb.close();
    vi.useRealTimers();
  });

  // -----------------------------------------------------------------------
  // getDueJobs
  // -----------------------------------------------------------------------
  describe("getDueJobs", () => {
    it("returns only jobs with nextFireAt in the past", () => {
      vi.useFakeTimers({ now: new Date("2026-02-03T12:00:00.000Z") });

      // Past: should be returned
      insertJob(123, "30m", "every 30m", "do past thing", false, "2026-02-03 11:00:00");
      // Future: should NOT be returned
      insertJob(123, "1h", "every 1h", "do future thing", false, "2026-02-03 13:00:00");

      const due = getDueJobs();
      expect(due).toHaveLength(1);
      expect(due[0].prompt).toBe("do past thing");
    });

    it("returns jobs whose nextFireAt equals now exactly", () => {
      vi.useFakeTimers({ now: new Date("2026-02-03T12:00:00.000Z") });

      insertJob(123, "30m", "every 30m", "exact time", false, "2026-02-03 12:00:00");

      const due = getDueJobs();
      expect(due).toHaveLength(1);
      expect(due[0].prompt).toBe("exact time");
    });

    it("uses Node Date (not SQLite datetime('now')) for comparison", () => {
      vi.useFakeTimers({ now: new Date("2026-02-03T15:00:00.000Z") });

      // This job is due at 14:30, which is before our fake 15:00
      insertJob(123, "30m", "every 30m", "node date test", false, "2026-02-03 14:30:00");

      const due = getDueJobs();
      expect(due).toHaveLength(1);
      expect(due[0].prompt).toBe("node date test");
    });

    it("returns empty array when no jobs are due", () => {
      vi.useFakeTimers({ now: new Date("2026-02-03T10:00:00.000Z") });

      insertJob(123, "30m", "every 30m", "future only", false, "2026-02-03 11:00:00");

      const due = getDueJobs();
      expect(due).toHaveLength(0);
    });
  });

  // -----------------------------------------------------------------------
  // updateNextFireAt
  // -----------------------------------------------------------------------
  describe("updateNextFireAt", () => {
    it("correctly updates nextFireAt for a job", () => {
      const job = insertJob(
        123,
        "30m",
        "every 30m",
        "update test",
        false,
        "2026-02-03 10:00:00",
      );

      updateNextFireAt(job.id, "2026-02-03 10:30:00");

      // Read back
      const row = testDb
        .prepare("SELECT next_fire_at FROM cron_jobs WHERE id = ?")
        .get(job.id) as { next_fire_at: string };
      expect(row.next_fire_at).toBe("2026-02-03 10:30:00");
    });
  });

  // -----------------------------------------------------------------------
  // insertCronJob + deleteCronJob
  // -----------------------------------------------------------------------
  describe("insertCronJob / deleteCronJob", () => {
    it("inserts and retrieves a job with correct fields", () => {
      const job = insertJob(
        123,
        "1h",
        "every 1h",
        "test prompt",
        false,
        "2026-02-03 10:00:00",
      );

      expect(job.id).toBeGreaterThan(0);
      expect(job.chatId).toBe(123);
      expect(job.expression).toBe("1h");
      expect(job.label).toBe("every 1h");
      expect(job.prompt).toBe("test prompt");
      expect(job.once).toBe(false);
      expect(job.nextFireAt).toBe("2026-02-03 10:00:00");
    });

    it("deleteCronJob removes the job", () => {
      const job = insertJob(
        123,
        "30m",
        "every 30m",
        "will be deleted",
        false,
        "2026-02-03 10:00:00",
      );

      const deleted = deleteCronJob(job.id);
      expect(deleted).toBe(true);

      const row = testDb
        .prepare("SELECT * FROM cron_jobs WHERE id = ?")
        .get(job.id);
      expect(row).toBeUndefined();
    });

    it("deleteCronJob returns false for non-existent id", () => {
      const deleted = deleteCronJob(9999);
      expect(deleted).toBe(false);
    });
  });
});

// ---------------------------------------------------------------------------
// Tests: scheduler tick()
// ---------------------------------------------------------------------------

describe("scheduler tick()", () => {
  let mockApi: { sendMessage: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    testDb = createTestDb();
    mockEnqueueMessage.mockReset();
    mockApi = {
      sendMessage: vi.fn().mockResolvedValue({ message_id: 1 }),
    };
  });

  afterEach(() => {
    testDb.close();
    vi.useRealTimers();
  });

  it("fires due jobs and calls enqueueMessage", () => {
    vi.useFakeTimers({ now: new Date("2026-02-03T12:00:00.000Z") });

    insertJob(
      123,
      "30m",
      "every 30m",
      "hello cron",
      false,
      "2026-02-03 11:30:00",
    );

    simulateTick(mockApi);

    expect(mockEnqueueMessage).toHaveBeenCalledOnce();
    expect(mockEnqueueMessage).toHaveBeenCalledWith(
      mockApi,
      123,
      "hello cron",
    );
  });

  it("updates nextFireAt to a future time for recurring jobs", () => {
    vi.useFakeTimers({ now: new Date("2026-02-03T12:00:00.000Z") });

    const job = insertJob(
      123,
      "30m",
      "every 30m",
      "recurring test",
      false,
      "2026-02-03 11:30:00",
    );

    simulateTick(mockApi);

    const row = testDb
      .prepare("SELECT next_fire_at FROM cron_jobs WHERE id = ?")
      .get(job.id) as { next_fire_at: string } | undefined;
    expect(row).toBeDefined();
    // 11:30 + 30m = 12:00, which equals now (<=), so fallback: 12:00 + 30m = 12:30
    expect(row!.next_fire_at).toBe("2026-02-03 12:30:00");
  });

  it("deletes one-time jobs after firing", () => {
    vi.useFakeTimers({ now: new Date("2026-02-03T12:00:00.000Z") });

    const job = insertJob(
      123,
      "5m",
      "once after 5m",
      "one-time task",
      true,
      "2026-02-03 11:55:00",
    );

    simulateTick(mockApi);

    expect(mockEnqueueMessage).toHaveBeenCalledOnce();

    const row = testDb
      .prepare("SELECT * FROM cron_jobs WHERE id = ?")
      .get(job.id);
    expect(row).toBeUndefined();
  });

  it("handles per-job errors gracefully (second job still processes)", () => {
    vi.useFakeTimers({ now: new Date("2026-02-03T12:00:00.000Z") });

    insertJob(123, "30m", "every 30m", "job-1-fail", false, "2026-02-03 11:00:00");
    insertJob(123, "1h", "every 1h", "job-2-ok", false, "2026-02-03 11:00:00");

    // First call throws, second succeeds
    mockEnqueueMessage
      .mockImplementationOnce(() => {
        throw new Error("enqueue failed");
      })
      .mockImplementationOnce(() => {});

    simulateTick(mockApi);

    // Both jobs were attempted
    expect(mockEnqueueMessage).toHaveBeenCalledTimes(2);
  });

  it("updates schedule BEFORE firing (update-before-fire)", () => {
    vi.useFakeTimers({ now: new Date("2026-02-03T12:00:00.000Z") });

    const job = insertJob(
      123,
      "30m",
      "every 30m",
      "update-before-fire",
      false,
      "2026-02-03 11:00:00",
    );

    // Make enqueueMessage throw
    mockEnqueueMessage.mockImplementation(() => {
      throw new Error("fire failed");
    });

    simulateTick(mockApi);

    // Even though enqueue threw, nextFireAt should have been updated
    const row = testDb
      .prepare("SELECT next_fire_at FROM cron_jobs WHERE id = ?")
      .get(job.id) as { next_fire_at: string } | undefined;
    expect(row).toBeDefined();
    // 11:00 + 30m = 11:30, which is in the past (now=12:00), so fallback: 12:00 + 30m = 12:30
    expect(row!.next_fire_at).toBe("2026-02-03 12:30:00");
  });

  it("does not fire jobs scheduled in the future", () => {
    vi.useFakeTimers({ now: new Date("2026-02-03T12:00:00.000Z") });

    insertJob(
      123,
      "30m",
      "every 30m",
      "future job",
      false,
      "2026-02-03 13:00:00",
    );

    simulateTick(mockApi);

    expect(mockEnqueueMessage).not.toHaveBeenCalled();
  });

  it("popDueJobs is atomic — jobs cannot be popped twice", () => {
    vi.useFakeTimers({ now: new Date("2026-02-03T12:00:00.000Z") });

    insertJob(123, "30m", "every 30m", "atomic test", false, "2026-02-03 11:00:00");

    // First pop claims the job and updates its next_fire_at
    const first = popDueJobs();
    expect(first).toHaveLength(1);

    // Second pop at the same time returns nothing — job already claimed
    const second = popDueJobs();
    expect(second).toHaveLength(0);
  });

  it("popDueJobs deletes one-time jobs atomically", () => {
    vi.useFakeTimers({ now: new Date("2026-02-03T12:00:00.000Z") });

    const job = insertJob(123, "5m", "once after 5m", "one-time", true, "2026-02-03 11:55:00");

    const popped = popDueJobs();
    expect(popped).toHaveLength(1);
    expect(popped[0].prompt).toBe("one-time");

    // Job is gone from DB
    const row = testDb.prepare("SELECT * FROM cron_jobs WHERE id = ?").get(job.id);
    expect(row).toBeUndefined();

    // Second pop returns nothing
    const second = popDueJobs();
    expect(second).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Tests: scheduleTick uses setTimeout (not setInterval)
// ---------------------------------------------------------------------------

describe("scheduleTick pattern", () => {
  it("scheduler.ts uses setTimeout not setInterval (conceptual check)", async () => {
    // Read the source to confirm the pattern
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(
      new URL("../src/scheduler/scheduler.ts", import.meta.url),
      "utf-8",
    );

    expect(source).toContain("setTimeout");
    expect(source).not.toContain("setInterval");
  });
});
