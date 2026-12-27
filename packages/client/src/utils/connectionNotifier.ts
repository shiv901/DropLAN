import type { ConnectedDevice } from '@droplan/types';

export const DISCONNECT_NOTICE_GRACE_MS = 4000;

export interface ConnectionNotice {
  variant: 'success' | 'info';
  message: string;
}

export interface DeviceConnectionNotifierOptions {
  graceMs?: number;
  onNotice: (notice: ConnectionNotice) => void;
}

export interface DeviceConnectionNotifier {
  seed: (devices: ReadonlyArray<Pick<ConnectedDevice, 'id' | 'name'>>) => void;
  update: (nextDevices: ReadonlyArray<Pick<ConnectedDevice, 'id' | 'name'>>) => void;
  markIntentionalDisconnect: (id: string, suppressNotice?: boolean) => void;
  clear: () => void;
}

/**
 * Deduplicates connect/disconnect notices and holds passive disconnects for a
 * short grace window (`4s`) so brief drops/reconnects stay silent.
 */
export function createDeviceConnectionNotifier(
  options: DeviceConnectionNotifierOptions
): DeviceConnectionNotifier {
  const graceMs = options.graceMs ?? DISCONNECT_NOTICE_GRACE_MS;
  let initialized = false;
  const announcedOnline = new Map<string, string>();
  const pendingDisconnects = new Map<
    string,
    { name: string; timer: ReturnType<typeof setTimeout> }
  >();
  // 'notify' = emit `${name} disconnected` immediately on removal; 'suppress' = silent removal (e.g., Forget)
  const intentionalMode = new Map<string, 'notify' | 'suppress'>();

  const cancelPending = (id: string) => {
    const pending = pendingDisconnects.get(id);
    if (pending) {
      clearTimeout(pending.timer);
      pendingDisconnects.delete(id);
    }
  };

  return {
    seed(devices) {
      if (initialized) return;
      initialized = true;
      announcedOnline.clear();
      for (const d of devices) {
        announcedOnline.set(d.id, d.name);
      }
    },

    update(nextDevices) {
      if (!initialized) {
        this.seed(nextDevices);
        return;
      }

      const nextById = new Map<string, string>();
      for (const d of nextDevices) {
        nextById.set(d.id, d.name);
      }

      for (const [id, name] of nextById) {
        intentionalMode.delete(id);
        if (pendingDisconnects.has(id)) {
          // Reconnected before the grace period elapsed: keep both disconnect and reconnect silent
          cancelPending(id);
          announcedOnline.set(id, name);
          continue;
        }
        if (!announcedOnline.has(id)) {
          announcedOnline.set(id, name);
          options.onNotice({ variant: 'success', message: `${name} connected` });
        } else {
          announcedOnline.set(id, name);
        }
      }

      for (const [id, prevName] of Array.from(announcedOnline.entries())) {
        if (nextById.has(id)) continue;

        const mode = intentionalMode.get(id);
        intentionalMode.delete(id);

        if (mode === 'suppress') {
          cancelPending(id);
          announcedOnline.delete(id);
          continue;
        }

        if (mode === 'notify') {
          cancelPending(id);
          announcedOnline.delete(id);
          options.onNotice({ variant: 'info', message: `${prevName} disconnected` });
          continue;
        }

        if (!pendingDisconnects.has(id)) {
          const timer = setTimeout(() => {
            pendingDisconnects.delete(id);
            announcedOnline.delete(id);
            options.onNotice({ variant: 'info', message: `${prevName} disconnected` });
          }, graceMs);
          pendingDisconnects.set(id, { name: prevName, timer });
        }
      }
    },

    markIntentionalDisconnect(id, suppressNotice = false) {
      if (pendingDisconnects.has(id)) {
        const pending = pendingDisconnects.get(id);
        cancelPending(id);
        announcedOnline.delete(id);
        if (!suppressNotice && pending) {
          options.onNotice({ variant: 'info', message: `${pending.name} disconnected` });
        }
        return;
      }
      if (announcedOnline.has(id)) {
        intentionalMode.set(id, suppressNotice ? 'suppress' : 'notify');
      }
    },

    clear() {
      for (const pending of pendingDisconnects.values()) {
        clearTimeout(pending.timer);
      }
      pendingDisconnects.clear();
      announcedOnline.clear();
      intentionalMode.clear();
      initialized = false;
    },
  };
}
