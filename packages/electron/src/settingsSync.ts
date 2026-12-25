import type { AppSettings } from '@droplan/types';

export interface SettingsSyncDeps {
  serverPort: number;
  localSecret: string;
  fetchFn?: typeof fetch;
}

/**
 * Push persisted user settings to a running DropLAN server (idempotent for PIN length).
 * Used when Electron connects to a separately launched dev server or after server restarts.
 */
export async function syncSettingsToServer(
  settings: AppSettings,
  deps: SettingsSyncDeps
): Promise<boolean> {
  const fetchImpl = deps.fetchFn ?? fetch;
  const baseUrl = `http://127.0.0.1:${deps.serverPort}`;
  const targetPinLength: 4 | 6 = settings.pinLength === 4 ? 4 : 6;
  const adminHeaders = {
    'Content-Type': 'application/json',
    'x-droplan-token': deps.localSecret,
  };

  try {
    const cfgRes = await fetchImpl(`${baseUrl}/api/auth/config`);
    if (!cfgRes.ok) return false;
    const cfg = (await cfgRes.json()) as { pinLength?: number };

    if (cfg.pinLength !== targetPinLength) {
      const pinRes = await fetchImpl(`${baseUrl}/api/admin/pin-length`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ pinLength: targetPinLength }),
      });
      if (!pinRes.ok) return false;
    }

    const approvalRes = await fetchImpl(`${baseUrl}/api/admin/require-approval`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ requireApproval: settings.requireApproval !== false }),
    });
    if (!approvalRes.ok) return false;

    const uiRes = await fetchImpl(`${baseUrl}/api/admin/set-ui-version`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ uiVersion: settings.uiVersion }),
    });
    if (!uiRes.ok) return false;

    if (settings.downloadFolder) {
      const folderRes = await fetchImpl(`${baseUrl}/api/admin/set-download-folder`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ folder: settings.downloadFolder }),
      });
      if (!folderRes.ok) return false;
    }

    return true;
  } catch {
    return false;
  }
}
