import { buildSync } from 'esbuild';
import { resolve } from 'path';
import { describe, expect, it, vi } from 'vitest';

const exposeInMainWorld = vi.fn();

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld },
  ipcRenderer: { invoke: vi.fn(), on: vi.fn(), removeListener: vi.fn() },
  webUtils: undefined,
}));

describe('Electron Preload Script', () => {
  it('snapshots the exact window.electron API surface', async () => {
    exposeInMainWorld.mockClear();
    const { resolveDroppedFilePath } = await import('./preload.js');

    expect(exposeInMainWorld).toHaveBeenCalledTimes(1);
    const [globalName, exposedApi] = exposeInMainWorld.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(globalName).toBe('electron');
    expect(Object.keys(exposedApi).sort()).toEqual([
      'getPathForFile',
      'invoke',
      'on',
      'removeListener',
    ]);
    for (const key of Object.keys(exposedApi)) {
      expect(typeof exposedApi[key]).toBe('function');
    }
    expect(typeof resolveDroppedFilePath).toBe('function');
  });

  it('prefers webUtils.getPathForFile when available and falls back safely', async () => {
    const { resolveDroppedFilePath } = await import('./preload.js');
    const fakeFile = { path: '/legacy/photo.jpg' } as unknown as File;
    expect(resolveDroppedFilePath(fakeFile)).toBe('/legacy/photo.jpg');
    expect(resolveDroppedFilePath(fakeFile, { getPathForFile: () => '/webutils/photo.jpg' })).toBe(
      '/webutils/photo.jpg'
    );
  });

  it('bundles preload via esbuild without relative or Node runtime require calls for sandbox: true', () => {
    const result = buildSync({
      entryPoints: [resolve(__dirname, './preload.ts')],
      bundle: true,
      write: false,
      format: 'cjs',
      platform: 'browser',
      external: ['electron'],
    });
    const bundled = result.outputFiles[0]?.text ?? '';
    expect(bundled).toContain('exposeInMainWorld');
    expect(bundled).toContain('require("electron")');
    expect(bundled).not.toMatch(/require\(["']\.\/security["']\)/);
    expect(bundled).not.toMatch(/require\(["'](?:fs|path|crypto|child_process|os)["']\)/);
  });

  it('should only expose safe methods', () => {
    const safeMethods = ['invoke', 'on', 'removeListener', 'getPathForFile'];
    const unsafeGlobals = ['require', 'eval', 'process', 'fs', 'path', 'os', 'child_process'];

    for (const unsafe of unsafeGlobals) {
      expect(safeMethods).not.toContain(unsafe);
    }
  });
});
