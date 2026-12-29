import type { ServerStatusMessage } from '@droplan/types';

/**
 * API client backed by Electron main-process IPC (Zero-CORS, no renderer secret or direct loopback fetches).
 */
class ApiClient {
  async getServerStatus(): Promise<{ port: number; status: string }> {
    if (typeof window === 'undefined' || !window.electron?.invoke) {
      throw new Error('Electron IPC unavailable');
    }
    const status = (await window.electron.invoke('server:status')) as
      ServerStatusMessage | undefined;
    if (!status || !status.port) {
      throw new Error('Server status unavailable');
    }
    return { port: status.port, status: status.ready ? 'running' : 'starting' };
  }
}

export const apiClient = new ApiClient();
