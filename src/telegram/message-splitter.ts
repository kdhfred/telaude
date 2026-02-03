const MAX_LENGTH = 4096;

export function splitMessage(text: string): string[] {
  if (text.length <= MAX_LENGTH) return [text];

  const chunks: string[] = [];
  let remaining = text;

  while (remaining.length > 0) {
    if (remaining.length <= MAX_LENGTH) {
      chunks.push(remaining);
      break;
    }

    // Try to split at a newline near the limit
    let splitIdx = remaining.lastIndexOf("\n", MAX_LENGTH);
    if (splitIdx < MAX_LENGTH * 0.5) {
      // No good newline break, try space
      splitIdx = remaining.lastIndexOf(" ", MAX_LENGTH);
    }
    if (splitIdx < MAX_LENGTH * 0.3) {
      // No good split point, hard cut
      splitIdx = MAX_LENGTH;
    }

    chunks.push(remaining.slice(0, splitIdx));
    remaining = remaining.slice(splitIdx).trimStart();
  }

  return chunks;
}
