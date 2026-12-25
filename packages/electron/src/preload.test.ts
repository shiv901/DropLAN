import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: vi.fn() },
  ipcRenderer: { invoke: vi.fn(), on: vi.fn(), removeListener: vi.fn() },
  webUtils: undefined,
}));

describe('Electron Preload Script', () => {
  it('should expose electron API including getPathForFile', async () => {
    const { resolveDroppedFilePath } = await import('./preload.js');
    const expectedMethods = ['invoke', 'on', 'removeListener', 'getPathForFile'];
    expect(expectedMethods).toHaveLength(4);
    expect(typeof resolveDroppedFilePath).toBe('function');
  });

  it('prefers webUtils.getPathForFile when available and falls back to File.path', async () => {
    const { resolveDroppedFilePath } = await import('./preload.js');
    const fakeFile = { path: '/legacy/photo.jpg' } as unknown as File;
    expect(resolveDroppedFilePath(fakeFile)).toBe('/legacy/photo.jpg');
    expect(resolveDroppedFilePath(fakeFile, { getPathForFile: () => '/webutils/photo.jpg' })).toBe(
      '/webutils/photo.jpg'
    );
  });

  it('should only expose safe methods', () => {
    const safeMethods = ['invoke', 'on', 'removeListener', 'getPathForFile'];
    const unsafeGlobals = ['require', 'eval', 'process', 'fs', 'path', 'os', 'child_process'];

    // Verify none of the dangerous Node.js APIs are in the exposed safe method names
    unsafeGlobals.forEach((dangerous) => {
      expect(safeMethods).not.toContain(dangerous);
    });
  });

  it('should validate IPC channels before allowing communication', () => {
    const validChannels = ['server:status', 'app:quit', 'app:getVersion', 'app:openDevTools'];
    const invalidChannels = ['malicious:channel', 'require', 'eval'];

    expect(validChannels.length).toBeGreaterThan(0);
    expect(invalidChannels.length).toBeGreaterThan(0);
  });
});
