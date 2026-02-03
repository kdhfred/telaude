export type PendingInteraction =
  | {
      type: 'permission';
      messageId: number;
      resolve: (decision: 'allow' | 'allowAlways' | 'deny') => void;
      timeoutId: ReturnType<typeof setTimeout>;
    }
  | {
      type: 'question';
      messageId: number;
      options: string[];
      resolve: (answerIndex: number) => void | Promise<void>;
      timeoutId: ReturnType<typeof setTimeout>;
    }
  | {
      type: 'text_input';
      resolve: (text: string) => void;
      timeoutId: ReturnType<typeof setTimeout>;
    }
  | {
      type: 'confirm';
      messageId: number;
      resolve: (confirmed: boolean) => void;
      timeoutId: ReturnType<typeof setTimeout>;
    };

/** Persistent fields stored in SQLite — survive restart. */
export interface SessionPersist {
  chatId: number;
  sessionId: string | null;
  model: string;
  cwd: string;
  totalCostUsd: number;
}

/** Runtime-only fields — reconstructed on restart. */
export interface SessionRuntime {
  isProcessing: boolean;
  abortController: AbortController | null;
  activeQuery: { close(): void } | null;
  pendingInteraction: PendingInteraction | null;
  messageQueue: string[];
}

/** Full session = persistent + runtime. */
export type Session = SessionPersist & SessionRuntime;

/** Cron job row as stored in SQLite. */
export interface CronJob {
  id: number;
  chatId: number;
  expression: string;   // "*/30 * * * *" or "30m"
  label: string;         // "every 30m" or "*/30 * * * *"
  prompt: string;
  once: boolean;
  nextFireAt: string;    // ISO 8601
}
