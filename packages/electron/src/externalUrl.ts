export interface OpenExternalDeps {
  openExternal: (url: string) => Promise<void>;
  confirmUnencrypted: (url: string) => Promise<{ confirmed: boolean; dontAskAgain: boolean }>;
}

export interface OpenExternalResult {
  ok: boolean;
  cancelled?: boolean;
  error?: string;
}

let skipHttpConfirmationThisSession = false;

export function resetHttpConfirmationState(): void {
  skipHttpConfirmationThisSession = false;
}

export function isHttpConfirmationSkipped(): boolean {
  return skipHttpConfirmationThisSession;
}

/**
 * Validate scheme strictly (https opens directly, http prompts once unless remembered,
 * all other schemes and malformed URLs are rejected).
 */
export async function openSafeExternalUrl(
  rawUrl: unknown,
  deps: OpenExternalDeps
): Promise<OpenExternalResult> {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { ok: false, error: "Can't open this link type" };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, error: "Can't open this link type" };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, error: "Can't open this link type" };
  }

  const normalizedUrl = parsed.toString();

  if (parsed.protocol === 'http:' && !skipHttpConfirmationThisSession) {
    const prompt = await deps.confirmUnencrypted(normalizedUrl);
    if (!prompt.confirmed) {
      return { ok: false, cancelled: true };
    }
    if (prompt.dontAskAgain) {
      skipHttpConfirmationThisSession = true;
    }
  }

  await deps.openExternal(normalizedUrl);
  return { ok: true };
}
