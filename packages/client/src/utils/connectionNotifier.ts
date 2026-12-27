import type { ClientTransportType, ConnectedDevice } from '@droplan/types';

export const DISCONNECT_NOTICE_GRACE_MS = 4000;

export interface ConnectionNotice {
  variant: 'info';
  title: string;
  detail: string;
  message: string;
}

export interface DeviceConnectionNotifierOptions {
  graceMs?: number;
  onNotice: (notice: ConnectionNotice) => void;
}

type TrackedDeviceInput = Pick<ConnectedDevice, 'id' | 'name' | 'clientType'>;

export interface DeviceConnectionNotifier {
  seed: (devices: ReadonlyArray<TrackedDeviceInput>) => void;
  update: (nextDevices: ReadonlyArray<TrackedDeviceInput>) => void;
  markIntentionalDisconnect: (id: string, suppressNotice?: boolean) => void;
  clear: () => void;
}

function transportDetail(clientType?: ClientTransportType): string {
  return clientType === 'android' ? 'Android app' : 'Browser';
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
  const announcedOnline = new Map<string, { name: string; clientType?: ClientTransportType }>();
  const pendingDisconnects = new Map<
    string,
    { name: string; clientType?: ClientTransportType; timer: ReturnType<typeof setTimeout> }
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
        announcedOnline.set(d.id, { name: d.name, clientType: d.clientType });
      }
    },

    update(nextDevices) {
      if (!initialized) {
        this.seed(nextDevices);
        return;
      }

      const nextById = new Map<string, { name: string; clientType?: ClientTransportType }>();
      for (const d of nextDevices) {
        nextById.set(d.id, { name: d.name, clientType: d.clientType });
      }

      for (const [id, dev] of nextById) {
        intentionalMode.delete(id);
        if (pendingDisconnects.has(id)) {
          // Reconnected before the grace period elapsed: keep both disconnect and reconnect silent
          cancelPending(id);
          announcedOnline.set(id, dev);
          continue;
        }
        if (!announcedOnline.has(id)) {
          announcedOnline.set(id, dev);
          const title = `${dev.name} connected`;
          options.onNotice({
            variant: 'info',
            title,
            detail: transportDetail(dev.clientType),
            message: title,
          });
        } else {
          announcedOnline.set(id, dev);
        }
      }

      for (const [id, prev] of Array.from(announcedOnline.entries())) {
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
          const title = `${prev.name} disconnected`;
          options.onNotice({
            variant: 'info',
            title,
            detail: transportDetail(prev.clientType),
            message: title,
          });
          continue;
        }

        if (!pendingDisconnects.has(id)) {
          const timer = setTimeout(() => {
            pendingDisconnects.delete(id);
            announcedOnline.delete(id);
            const title = `${prev.name} disconnected`;
            options.onNotice({
              variant: 'info',
              title,
              detail: transportDetail(prev.clientType),
              message: title,
            });
          }, graceMs);
          pendingDisconnects.set(id, {
            name: prev.name,
            clientType: prev.clientType,
            timer,
          });
        }
      }
    },

    markIntentionalDisconnect(id, suppressNotice = false) {
      if (pendingDisconnects.has(id)) {
        const pending = pendingDisconnects.get(id);
        cancelPending(id);
        announcedOnline.delete(id);
        if (!suppressNotice && pending) {
          const title = `${pending.name} disconnected`;
          options.onNotice({
            variant: 'info',
            title,
            detail: transportDetail(pending.clientType),
            message: title,
          });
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
