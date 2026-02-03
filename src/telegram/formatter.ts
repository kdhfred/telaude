// Telegram HTML supports: <b>, <i>, <u>, <s>, <code>, <pre>, <a>, <blockquote>
// Full markdown-to-Telegram-HTML converter with block-aware processing.

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function markdownToTelegramHtml(text: string): string {
  // Phase 1: Extract code blocks into placeholders
  const codeBlocks: string[] = [];
  let result = text.replace(/```(\w*)\n?([\s\S]*?)```/g, (_match, lang, code) => {
    const langAttr = lang ? ` class="language-${lang}"` : "";
    const placeholder = `\x00CB${codeBlocks.length}\x00`;
    codeBlocks.push(`<pre><code${langAttr}>${escapeHtml(code)}</code></pre>`);
    return placeholder;
  });

  // Phase 2: Process lines for block-level elements
  const lines = result.split('\n');
  const processedLines: string[] = [];
  let i = 0;

  while (i < lines.length) {
    let line = lines[i];

    // Horizontal rules: --- or ___ or *** (only on their own line)
    if (/^(\*\*\*|---|___)(\*|-|_)*$/.test(line.trim())) {
      processedLines.push('━━━━━━━━━━━━');
      i++;
      continue;
    }

    // Escape HTML first
    line = escapeHtml(line);

    // Headers: # text → <b>text</b>
    const headerMatch = line.match(/^(#{1,6})\s+(.+)$/);
    if (headerMatch) {
      processedLines.push(`<b>${applyInline(headerMatch[2])}</b>`);
      i++;
      continue;
    }

    // Blockquotes: group consecutive > lines
    if (/^&gt;\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^&gt;\s?/.test(escapeHtml(lines[i]))) {
        const quoteLine = escapeHtml(lines[i]).replace(/^&gt;\s?/, '');
        quoteLines.push(applyInline(quoteLine));
        i++;
      }
      processedLines.push(`<blockquote>${quoteLines.join('\n')}</blockquote>`);
      continue;
    }

    // Unordered lists: -, *, + at start → •
    const listMatch = line.match(/^([-*+])\s+(.+)$/);
    if (listMatch) {
      processedLines.push(`• ${applyInline(listMatch[2])}`);
      i++;
      continue;
    }

    // Regular line: apply inline formatting
    processedLines.push(applyInline(line));
    i++;
  }

  result = processedLines.join('\n');

  // Restore code blocks
  result = result.replace(/\x00CB(\d+)\x00/g, (_match, index) => codeBlocks[parseInt(index)]);

  return result;
}

function applyInline(line: string): string {
  // Phase 3: Inline formatting

  // 1. Extract inline code to placeholders
  const inlineCodes: string[] = [];
  line = line.replace(/`([^`]+)`/g, (_match, code) => {
    const placeholder = `\x00IC${inlineCodes.length}\x00`;
    inlineCodes.push(`<code>${code}</code>`);
    return placeholder;
  });

  // 2. Links: [text](url) → <a href="url">text</a>
  line = line.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>');

  // 3. Bold: **text** → <b>text</b>
  line = line.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');

  // 4. Italic: *text* → <i>text</i> (not inside bold)
  line = line.replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, '<i>$1</i>');

  // 5. Strikethrough: ~~text~~ → <s>text</s>
  line = line.replace(/~~(.+?)~~/g, '<s>$1</s>');

  // 6. Restore inline code
  line = line.replace(/\x00IC(\d+)\x00/g, (_match, index) => inlineCodes[parseInt(index)]);

  return line;
}

export function stripHtml(text: string): string {
  return text.replace(/<[^>]+>/g, "");
}
