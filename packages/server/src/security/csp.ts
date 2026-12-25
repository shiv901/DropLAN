/**
 * Content-Security-Policy (CSP) hash generator for standalone browser UI pages.
 * Extracts inline <script> (without src) and <style> contents at startup and
 * computes strict SHA-256 hashes with zero 'unsafe-inline' or 'unsafe-eval'.
 */

import { createHash } from 'crypto';
import { readFileSync } from 'fs';

const INLINE_STYLE_RE = /<style(?:\s[^>]*)?>([\s\S]*?)<\/style>/gi;
const INLINE_SCRIPT_RE = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;

function sha256Source(content: string): string {
  const digest = createHash('sha256').update(content, 'utf8').digest('base64');
  return `'sha256-${digest}'`;
}

export function extractInlineBlockHashes(html: string): {
  scriptHashes: string[];
  styleHashes: string[];
} {
  const scriptHashes: string[] = [];
  const styleHashes: string[] = [];

  INLINE_STYLE_RE.lastIndex = 0;
  let styleMatch: RegExpExecArray | null;
  while ((styleMatch = INLINE_STYLE_RE.exec(html)) !== null) {
    styleHashes.push(sha256Source(styleMatch[1] ?? ''));
  }

  INLINE_SCRIPT_RE.lastIndex = 0;
  let scriptMatch: RegExpExecArray | null;
  while ((scriptMatch = INLINE_SCRIPT_RE.exec(html)) !== null) {
    scriptHashes.push(sha256Source(scriptMatch[1] ?? ''));
  }

  return { scriptHashes, styleHashes };
}

export function buildStrictCspHeaderFromHtml(html: string): string {
  const { scriptHashes, styleHashes } = extractInlineBlockHashes(html);
  const scriptSrc = ["'self'", ...scriptHashes].join(' ');
  const styleSrc = ["'self'", ...styleHashes].join(' ');
  return [
    "default-src 'none'",
    `script-src ${scriptSrc}`,
    `style-src ${styleSrc}`,
    "connect-src 'self' ws: wss:",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

const cspCache = new Map<string, string>();

export function getCspHeaderForFile(filePath: string, forceRefresh = false): string {
  if (!forceRefresh) {
    const cached = cspCache.get(filePath);
    if (cached) return cached;
  }
  const html = readFileSync(filePath, 'utf8');
  const header = buildStrictCspHeaderFromHtml(html);
  cspCache.set(filePath, header);
  return header;
}

export function clearCspCache(): void {
  cspCache.clear();
}
