const HTTP_URL_RE = /\bhttps?:\/\/[^\s<>"'`\])]+/gi;

export interface TextSegment {
  text: string;
  isUrl: boolean;
}

/** Return true only when candidate parses cleanly with URL and uses http: or https:. */
export function isValidHttpUrl(candidate: string): boolean {
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Extract all valid http/https URLs from untrusted message text (trims trailing punctuation). */
export function findValidHttpUrls(text: string): string[] {
  const matches = text.match(HTTP_URL_RE);
  if (!matches) return [];
  const valid: string[] = [];
  for (const raw of matches) {
    const cleaned = raw.replace(/[.,!?;:]+$/, '');
    if (isValidHttpUrl(cleaned)) valid.push(cleaned);
  }
  return valid;
}

/** Split text into safe text segments marking valid URLs for monospace styling (React text nodes only). */
export function splitTextForUrls(text: string): TextSegment[] {
  const segments: TextSegment[] = [];
  const regex = new RegExp(HTTP_URL_RE.source, 'gi');
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    const raw = match[0];
    const cleaned = raw.replace(/[.,!?;:]+$/, '');
    const start = match.index;
    if (start > lastIndex) {
      segments.push({ text: text.slice(lastIndex, start), isUrl: false });
    }
    if (isValidHttpUrl(cleaned)) {
      segments.push({ text: cleaned, isUrl: true });
      const trailing = raw.slice(cleaned.length);
      if (trailing) segments.push({ text: trailing, isUrl: false });
    } else {
      segments.push({ text: raw, isUrl: false });
    }
    lastIndex = start + raw.length;
  }

  if (lastIndex < text.length) {
    segments.push({ text: text.slice(lastIndex), isUrl: false });
  }
  return segments;
}
