import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { Api } from "grammy";
import type { PendingInteraction, Session } from "../src/types.js";

// ---------------------------------------------------------------------------
// Module-level mocks
// ---------------------------------------------------------------------------

let mockSession: Session;

vi.mock("../src/session/session-store.js", () => ({
  getSession: () => mockSession,
}));

vi.mock("../src/config.js", () => ({
  config: {
    approvalTimeoutMs: 5000,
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
    tmpDir: "/tmp",
    additionalDirectories: [],
  },
}));

vi.mock("../src/telegram/formatter.js", () => ({
  escapeHtml: (t: string) => t,
}));

import {
  requestUserAnswer,
  handleAnswerCallback,
  handleTextInputTrigger,
  handleConfirmCallback,
  handleTextInputAnswer,
} from "../src/telegram/interaction-handler.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function createMockSession(): Session {
  return {
    chatId: 100,
    sessionId: null,
    model: "opus",
    cwd: "/tmp",
    totalCostUsd: 0,
    isProcessing: false,
    abortController: null,
    activeQuery: null,
    pendingInteraction: null,
    messageQueue: [],
  };
}

function createMockApi() {
  return {
    sendMessage: vi.fn().mockResolvedValue({ message_id: 1 }),
    editMessageText: vi.fn().mockResolvedValue(undefined),
  } as unknown as Api;
}

function makeToolInput(questions: Array<{ question: string; options: Array<{ label: string; description?: string }> }>) {
  return { questions };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("interaction-handler: requestUserAnswer", () => {
  let mockApi: ReturnType<typeof createMockApi>;
  const chatId = 100;

  beforeEach(() => {
    vi.useFakeTimers();
    mockSession = createMockSession();
    mockApi = createMockApi();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // -----------------------------------------------------------------------
  // 1. Single question returns immediately without confirmation
  // -----------------------------------------------------------------------
  it("single question returns immediately without confirmation", async () => {
    const toolInput = makeToolInput([
      { question: "Pick a color", options: [{ label: "Red" }, { label: "Blue" }] },
    ]);

    const promise = requestUserAnswer(chatId, mockApi, toolInput, AbortSignal.timeout(30000));

    // Wait for the sendMessage call to complete
    await vi.advanceTimersByTimeAsync(0);

    // Simulate user selecting option 0 (Red)
    const pending = mockSession.pendingInteraction;
    expect(pending).not.toBeNull();
    expect(pending!.type).toBe("question");
    if (pending!.type === "question") {
      pending!.resolve(0);
    }

    await vi.advanceTimersByTimeAsync(0);
    const result = await promise;

    // Should return answer directly (no confirmation for 1 question)
    expect(result).toEqual({ "0": "Red" });
  });

  // -----------------------------------------------------------------------
  // 2. Multiple questions shows all sequentially
  // -----------------------------------------------------------------------
  it("multiple questions asks all sequentially then confirms", async () => {
    const toolInput = makeToolInput([
      { question: "Q1", options: [{ label: "A" }, { label: "B" }] },
      { question: "Q2", options: [{ label: "C" }, { label: "D" }] },
      { question: "Q3", options: [{ label: "E" }, { label: "F" }] },
    ]);

    const promise = requestUserAnswer(chatId, mockApi, toolInput, AbortSignal.timeout(30000));

    // Q1
    await vi.advanceTimersByTimeAsync(0);
    expect(mockSession.pendingInteraction?.type).toBe("question");
    (mockSession.pendingInteraction as any).resolve(0); // "A"

    // Q2
    await vi.advanceTimersByTimeAsync(0);
    expect(mockSession.pendingInteraction?.type).toBe("question");
    (mockSession.pendingInteraction as any).resolve(1); // "D"

    // Q3
    await vi.advanceTimersByTimeAsync(0);
    expect(mockSession.pendingInteraction?.type).toBe("question");
    (mockSession.pendingInteraction as any).resolve(0); // "E"

    // Confirmation
    await vi.advanceTimersByTimeAsync(0);
    expect(mockSession.pendingInteraction?.type).toBe("confirm");
    (mockSession.pendingInteraction as any).resolve(true);

    await vi.advanceTimersByTimeAsync(0);
    const result = await promise;

    expect(result).toEqual({ "0": "A", "1": "D", "2": "E" });
  });

  // -----------------------------------------------------------------------
  // 3. Retry flow restarts from Q1
  // -----------------------------------------------------------------------
  it("retry flow restarts from Q1", async () => {
    const toolInput = makeToolInput([
      { question: "Q1", options: [{ label: "X" }, { label: "Y" }] },
      { question: "Q2", options: [{ label: "P" }, { label: "Q" }] },
    ]);

    const promise = requestUserAnswer(chatId, mockApi, toolInput, AbortSignal.timeout(30000));

    // Round 1: answer both questions
    await vi.advanceTimersByTimeAsync(0);
    (mockSession.pendingInteraction as any).resolve(0); // X
    await vi.advanceTimersByTimeAsync(0);
    (mockSession.pendingInteraction as any).resolve(0); // P

    // Confirmation: reject (retry)
    await vi.advanceTimersByTimeAsync(0);
    expect(mockSession.pendingInteraction?.type).toBe("confirm");
    (mockSession.pendingInteraction as any).resolve(false);

    // Round 2: answer both again
    await vi.advanceTimersByTimeAsync(0);
    expect(mockSession.pendingInteraction?.type).toBe("question");
    (mockSession.pendingInteraction as any).resolve(1); // Y
    await vi.advanceTimersByTimeAsync(0);
    (mockSession.pendingInteraction as any).resolve(1); // Q

    // Confirmation: confirm
    await vi.advanceTimersByTimeAsync(0);
    (mockSession.pendingInteraction as any).resolve(true);

    await vi.advanceTimersByTimeAsync(0);
    const result = await promise;

    expect(result).toEqual({ "0": "Y", "1": "Q" });

    // sendMessage is called for each question and each confirmation.
    // The confirmation summary also contains Q1/Q2 text.
    // Count calls where body starts with the question marker (not confirmation summary).
    const sendCalls = (mockApi.sendMessage as ReturnType<typeof vi.fn>).mock.calls;
    // Question messages start with the question marker emoji, confirmation starts with a different one.
    // We count calls that contain Q1 in a question context (has reply_markup with answer: callbacks)
    const q1QuestionCalls = sendCalls.filter((c: unknown[]) => {
      const body = typeof c[1] === "string" ? c[1] as string : "";
      const opts = c[2] as Record<string, unknown> | undefined;
      // Question messages have inline keyboard with "answer:" callbacks
      const markup = opts?.reply_markup;
      const markupStr = JSON.stringify(markup ?? "");
      return body.includes("Q1") && markupStr.includes("answer:");
    });
    expect(q1QuestionCalls.length).toBe(2);
  });

  // -----------------------------------------------------------------------
  // 4. Free text input flow
  // -----------------------------------------------------------------------
  it("free text input flow via answerIndex -1", async () => {
    const toolInput = makeToolInput([
      { question: "Favorite food?", options: [{ label: "Pizza" }, { label: "Sushi" }] },
    ]);

    const promise = requestUserAnswer(chatId, mockApi, toolInput, AbortSignal.timeout(30000));

    await vi.advanceTimersByTimeAsync(0);
    expect(mockSession.pendingInteraction?.type).toBe("question");

    // Trigger text input mode (answerIndex = -1)
    (mockSession.pendingInteraction as any).resolve(-1);

    // Wait for text input prompt message
    await vi.advanceTimersByTimeAsync(0);

    // Now session should have text_input pending
    expect(mockSession.pendingInteraction?.type).toBe("text_input");
    (mockSession.pendingInteraction as any).resolve("Tacos");

    await vi.advanceTimersByTimeAsync(0);
    const result = await promise;

    // Single question -> no confirmation
    expect(result).toEqual({ "0": "Tacos" });
  });

  // -----------------------------------------------------------------------
  // 5. handleTextInputTrigger
  // -----------------------------------------------------------------------
  it("handleTextInputTrigger resolves question with -1", () => {
    let resolvedWith: number | null = null;
    mockSession.pendingInteraction = {
      type: "question",
      messageId: 1,
      options: ["A", "B"],
      timeoutId: setTimeout(() => {}, 5000),
      resolve: (idx: number) => { resolvedWith = idx; },
    };

    const result = handleTextInputTrigger(chatId);
    expect(result).toBe(true);
    expect(resolvedWith).toBe(-1);
  });

  it("handleTextInputTrigger returns false when no question pending", () => {
    mockSession.pendingInteraction = null;
    const result = handleTextInputTrigger(chatId);
    expect(result).toBe(false);
  });

  // -----------------------------------------------------------------------
  // 6. handleConfirmCallback
  // -----------------------------------------------------------------------
  it("handleConfirmCallback resolves confirm interaction", () => {
    let resolvedWith: boolean | null = null;
    mockSession.pendingInteraction = {
      type: "confirm",
      messageId: 1,
      timeoutId: setTimeout(() => {}, 5000),
      resolve: (confirmed: boolean) => { resolvedWith = confirmed; },
    };

    const result = handleConfirmCallback(chatId, true);
    expect(result).toBe(true);
    expect(resolvedWith).toBe(true);
  });

  it("handleConfirmCallback returns false when no confirm pending", () => {
    mockSession.pendingInteraction = null;
    const result = handleConfirmCallback(chatId, false);
    expect(result).toBe(false);
  });

  // -----------------------------------------------------------------------
  // 7. handleTextInputAnswer
  // -----------------------------------------------------------------------
  it("handleTextInputAnswer resolves text_input interaction", () => {
    let resolvedWith: string | null = null;
    mockSession.pendingInteraction = {
      type: "text_input",
      timeoutId: setTimeout(() => {}, 5000),
      resolve: (text: string) => { resolvedWith = text; },
    };

    const result = handleTextInputAnswer(chatId, "hello");
    expect(result).toBe(true);
    expect(resolvedWith).toBe("hello");
  });

  it("handleTextInputAnswer returns false when no text_input pending", () => {
    mockSession.pendingInteraction = null;
    const result = handleTextInputAnswer(chatId, "hello");
    expect(result).toBe(false);
  });

  // -----------------------------------------------------------------------
  // 8. Timeout returns null
  // -----------------------------------------------------------------------
  it("timeout returns null", async () => {
    const toolInput = makeToolInput([
      { question: "Pick", options: [{ label: "A" }] },
    ]);

    const promise = requestUserAnswer(chatId, mockApi, toolInput, AbortSignal.timeout(60000));

    await vi.advanceTimersByTimeAsync(0);
    expect(mockSession.pendingInteraction?.type).toBe("question");

    // Advance past the approval timeout (5000ms in mock config)
    await vi.advanceTimersByTimeAsync(6000);

    const result = await promise;
    expect(result).toBeNull();
  });

  // -----------------------------------------------------------------------
  // 9. Abort signal returns null
  // -----------------------------------------------------------------------
  it("abort signal returns null", async () => {
    const controller = new AbortController();
    const toolInput = makeToolInput([
      { question: "Pick", options: [{ label: "A" }] },
    ]);

    const promise = requestUserAnswer(chatId, mockApi, toolInput, controller.signal);

    await vi.advanceTimersByTimeAsync(0);
    expect(mockSession.pendingInteraction?.type).toBe("question");

    // Abort
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);

    const result = await promise;
    expect(result).toBeNull();
  });

  // -----------------------------------------------------------------------
  // 10. Empty questions returns null
  // -----------------------------------------------------------------------
  it("empty questions returns null immediately", async () => {
    const result = await requestUserAnswer(chatId, mockApi, { questions: [] }, AbortSignal.timeout(5000));
    expect(result).toBeNull();
  });

  it("undefined questions returns null immediately", async () => {
    const result = await requestUserAnswer(chatId, mockApi, {}, AbortSignal.timeout(5000));
    expect(result).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Tests: handleAnswerCallback
// ---------------------------------------------------------------------------

describe("handleAnswerCallback", () => {
  const chatId = 100;

  beforeEach(() => {
    mockSession = createMockSession();
  });

  it("returns the label for a valid answer index", () => {
    let resolvedWith: number | null = null;
    mockSession.pendingInteraction = {
      type: "question",
      messageId: 1,
      options: ["Alpha", "Beta", "Gamma"],
      timeoutId: setTimeout(() => {}, 5000),
      resolve: (idx: number) => { resolvedWith = idx; },
    };

    const label = handleAnswerCallback(chatId, 1);
    expect(label).toBe("Beta");
    expect(resolvedWith).toBe(1);
  });

  it("returns null for out-of-range index", () => {
    mockSession.pendingInteraction = {
      type: "question",
      messageId: 1,
      options: ["Alpha"],
      timeoutId: setTimeout(() => {}, 5000),
      resolve: vi.fn(),
    };

    const label = handleAnswerCallback(chatId, 5);
    expect(label).toBeNull();
  });

  it("returns null when no question is pending", () => {
    mockSession.pendingInteraction = null;
    const label = handleAnswerCallback(chatId, 0);
    expect(label).toBeNull();
  });

  it("returns null when pending interaction is not a question type", () => {
    mockSession.pendingInteraction = {
      type: "confirm",
      messageId: 1,
      timeoutId: setTimeout(() => {}, 5000),
      resolve: vi.fn(),
    };

    const label = handleAnswerCallback(chatId, 0);
    expect(label).toBeNull();
  });
});
