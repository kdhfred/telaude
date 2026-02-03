const MARKER_PREFIX = "[IMAGE:";
const MAX_MARKER_LEN = 500;

/**
 * Real-time streaming censor.
 *
 * Text flows through write() → emit callback (→ MessageStreamer → Telegram).
 * When [IMAGE: path] is detected mid-stream, the marker is silently stripped
 * and the onImage callback fires immediately. The user never sees the path.
 *
 *   SDK delta ──→ StreamFilter ──→ clean text ──→ Telegram
 *                      │
 *                      └─ [IMAGE: path] detected ──→ onImage(path)
 */
export class StreamFilter {
  private buffer = "";
  private state: "idle" | "buffering" | "capturing" = "idle";
  private emit: (text: string) => void;
  private onImage: (path: string) => void;

  constructor(emit: (text: string) => void, onImage: (path: string) => void) {
    this.emit = emit;
    this.onImage = onImage;
  }

  /** Feed a raw delta from the SDK. Clean text emits immediately. */
  write(delta: string): void {
    for (let i = 0; i < delta.length; ) {
      switch (this.state) {
        case "idle": {
          const bracket = delta.indexOf("[", i);
          if (bracket === -1) {
            this.emit(delta.slice(i));
            i = delta.length;
          } else {
            if (bracket > i) this.emit(delta.slice(i, bracket));
            this.state = "buffering";
            this.buffer = "[";
            i = bracket + 1;
          }
          break;
        }

        case "buffering": {
          this.buffer += delta[i];
          i++;

          if (this.buffer.length <= MARKER_PREFIX.length) {
            if (!MARKER_PREFIX.startsWith(this.buffer)) {
              // Not [IMAGE: — flush as regular text
              this.emit(this.buffer);
              this.buffer = "";
              this.state = "idle";
            } else if (this.buffer.length === MARKER_PREFIX.length) {
              // Confirmed [IMAGE: prefix — capture until ]
              this.state = "capturing";
            }
          }
          break;
        }

        case "capturing": {
          const closeBracket = delta.indexOf("]", i);
          if (closeBracket === -1) {
            this.buffer += delta.slice(i);
            i = delta.length;
            if (this.buffer.length > MAX_MARKER_LEN) {
              this.emit(this.buffer);
              this.buffer = "";
              this.state = "idle";
            }
          } else {
            this.buffer += delta.slice(i, closeBracket + 1);
            i = closeBracket + 1;

            const match = this.buffer.match(/^\[IMAGE:\s*(.+?)\]$/);
            if (match) {
              this.onImage(match[1].trim());
            } else {
              this.emit(this.buffer);
            }
            this.buffer = "";
            this.state = "idle";
          }
          break;
        }
      }
    }
  }

  /** Flush any remaining buffer as text. */
  flush(): void {
    if (this.buffer) {
      this.emit(this.buffer);
      this.buffer = "";
      this.state = "idle";
    }
  }
}
