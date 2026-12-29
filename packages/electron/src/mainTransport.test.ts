import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMainTransport, isAllowedRendererApiPath } from './mainTransport';
import { issueMainPathGrants, resetMainPathGrantsForTests } from './pathGrants';

describe('Electron Zero-CORS mainTransport', () => {
  const dirs: string[] = [];

  afterEach(() => {
    resetMainPathGrantsForTests();
    for (const d of dirs.splice(0)) {
      rmSync(d, { recursive: true, force: true });
    }
  });

  it('allowlists only expected renderer API paths and blocks privileged internal endpoints', () => {
    expect(isAllowedRendererApiPath('/api/files')).toBe(true);
    expect(isAllowedRendererApiPath('/api/files/f-1?registryOnly=1')).toBe(true);
    expect(isAllowedRendererApiPath('/api/devices/pending')).toBe(true);
    expect(isAllowedRendererApiPath('/api/devices/d1/approve')).toBe(true);
    expect(isAllowedRendererApiPath('/api/devices/trusted/android-1')).toBe(true);
    expect(isAllowedRendererApiPath('/api/pushes')).toBe(true);
    expect(isAllowedRendererApiPath(`/api/push/${'a'.repeat(48)}`)).toBe(true);
    expect(isAllowedRendererApiPath('/api/messages')).toBe(true);
    expect(isAllowedRendererApiPath('/api/shutdown')).toBe(true);
    expect(isAllowedRendererApiPath('/api/admin/set-ui-version')).toBe(true);

    expect(isAllowedRendererApiPath('/api/session-code')).toBe(false);
    expect(isAllowedRendererApiPath('/api/push')).toBe(false);
    expect(isAllowedRendererApiPath('/api/admin/push-grants')).toBe(false);
    expect(isAllowedRendererApiPath('/api/files/f1/location')).toBe(false);
    expect(isAllowedRendererApiPath('/api/files/../../etc/passwd')).toBe(false);
    expect(isAllowedRendererApiPath('http://evil.com/api/files')).toBe(false);
  });

  it('attaches local secret only in main, strips diskPath from GET /api/files, and pushes via grants/fileIds', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'droplan-mt-'));
    const dlDir = mkdtempSync(join(tmpdir(), 'droplan-mt-dl-'));
    dirs.push(dir, dlDir);

    const srcFile = join(dir, 'clip.txt');
    const dlFile = join(dlDir, 'recv.txt');
    writeFileSync(srcFile, 'clip');
    writeFileSync(dlFile, 'recv');

    const grant = issueMainPathGrants([srcFile]).validFiles[0]!;
    const calls: Array<{ url: string; method?: string; headers?: unknown; body?: unknown }> = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({
        url,
        method: init?.method,
        headers: init?.headers,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      if (url.endsWith('/api/files')) {
        return new Response(
          JSON.stringify({
            files: [
              { id: 'rec-1', name: 'recv.txt', size: 4, receivedAt: 'now', diskPath: dlFile },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('/api/admin/push-grants')) {
        return new Response(
          JSON.stringify({ grants: [{ grantId: 'pg_srv_1', name: 'clip.txt', size: 4 }] }),
          { status: 200 }
        );
      }
      if (url.endsWith('/api/push')) {
        return new Response(
          JSON.stringify({ pushes: [{ token: 't'.repeat(48), name: 'clip.txt' }] }),
          {
            status: 200,
          }
        );
      }
      return new Response('{}', { status: 404 });
    });

    const emitted: unknown[] = [];
    const transport = createMainTransport({
      getServerPort: () => 3100,
      getLocalSecret: () => 'top-secret-hex',
      fetchImpl: fetchMock as unknown as typeof fetch,
      fetchFileLocation: async (id) => (id === 'rec-1' ? { id, diskPath: dlFile } : null),
      getDownloadFolder: () => dlDir,
      emitToRenderer: (e) => emitted.push(e),
    });

    const apiRes = await transport.handleApiRequest({ method: 'GET', path: '/api/files' });
    expect(apiRes.ok).toBe(true);
    const body = apiRes.data as { files: Array<{ diskPath?: string }> };
    expect(body.files[0]?.diskPath).toBe('[granted]');
    expect(body.files[0]?.diskPath).not.toContain(dlDir);

    const pushRes = await transport.handlePushFiles({
      grantIds: [grant.grantId],
      fileIds: ['rec-1'],
      targetDeviceIds: ['dev-1'],
    });
    expect(pushRes.ok).toBe(true);

    const pushCall = calls.find((c) => c.url.endsWith('/api/push'));
    expect(pushCall?.body).toEqual({
      grantIds: ['pg_srv_1'],
      fileIds: ['rec-1'],
      targetDeviceId: 'dev-1',
    });
    expect(JSON.stringify(pushCall?.body)).not.toContain(srcFile);
    expect(JSON.stringify(pushCall?.body)).not.toContain(dlFile);
    expect(emitted).toHaveLength(0);
  });
});
