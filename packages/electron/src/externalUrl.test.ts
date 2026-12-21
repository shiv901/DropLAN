import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isHttpConfirmationSkipped,
  openSafeExternalUrl,
  resetHttpConfirmationState,
} from './externalUrl';

describe('openSafeExternalUrl (app:openExternal main validation)', () => {
  beforeEach(() => {
    resetHttpConfirmationState();
  });

  it('opens https URLs immediately without confirmation', async () => {
    const openExternal = vi.fn(async () => {});
    const confirmUnencrypted = vi.fn(async () => ({ confirmed: true, dontAskAgain: false }));

    const res = await openSafeExternalUrl('https://maps.app.goo.gl/x9K2', {
      openExternal,
      confirmUnencrypted,
    });

    expect(res).toEqual({ ok: true });
    expect(confirmUnencrypted).not.toHaveBeenCalled();
    expect(openExternal).toHaveBeenCalledWith('https://maps.app.goo.gl/x9K2');
  });

  it('prompts before opening http URLs and respects Cancel', async () => {
    const openExternal = vi.fn(async () => {});
    const confirmUnencrypted = vi.fn(async () => ({ confirmed: false, dontAskAgain: true }));

    const res = await openSafeExternalUrl('http://192.168.1.5:3000/test', {
      openExternal,
      confirmUnencrypted,
    });

    expect(res).toEqual({ ok: false, cancelled: true });
    expect(confirmUnencrypted).toHaveBeenCalledWith('http://192.168.1.5:3000/test');
    expect(openExternal).not.toHaveBeenCalled();
    // Cancel must not stick "don't ask again"
    expect(isHttpConfirmationSkipped()).toBe(false);
  });

  it('remembers "Dont ask again this session" after user confirms http URL', async () => {
    const openExternal = vi.fn(async () => {});
    const confirmUnencrypted = vi.fn(async () => ({ confirmed: true, dontAskAgain: true }));

    const first = await openSafeExternalUrl('http://example.local:8080', {
      openExternal,
      confirmUnencrypted,
    });
    expect(first).toEqual({ ok: true });
    expect(isHttpConfirmationSkipped()).toBe(true);
    expect(confirmUnencrypted).toHaveBeenCalledTimes(1);

    const second = await openSafeExternalUrl('http://another.local:3000', {
      openExternal,
      confirmUnencrypted,
    });
    expect(second).toEqual({ ok: true });
    expect(confirmUnencrypted).toHaveBeenCalledTimes(1);
    expect(openExternal).toHaveBeenCalledTimes(2);
  });

  it('rejects non-http(s) schemes and malformed URLs without prompting or opening', async () => {
    const openExternal = vi.fn(async () => {});
    const confirmUnencrypted = vi.fn(async () => ({ confirmed: true, dontAskAgain: false }));

    for (const bad of [
      'file:///Users/dev/secret.txt',
      'javascript:alert(1)',
      'data:text/html,<h1>x</h1>',
      'myapp://deep/link',
      'not a url',
      '',
    ]) {
      const res = await openSafeExternalUrl(bad, { openExternal, confirmUnencrypted });
      expect(res).toEqual({ ok: false, error: "Can't open this link type" });
    }
    expect(openExternal).not.toHaveBeenCalled();
    expect(confirmUnencrypted).not.toHaveBeenCalled();
  });
});
