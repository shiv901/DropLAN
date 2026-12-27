/**
 * SettingsDrawer — slide-in panel from the right
 *
 * Settings:
 *  1. Download folder — native picker, live change (no restart needed)
 *  2. Launch at login — macOS login item toggle
 *  3. PIN mode — None (request-to-connect) / 4-digit / 6-digit (takes effect on restart)
 */

import { useEffect, useState, useCallback, type JSX } from 'react';
import { AlertTriangle, Check, FolderOpen, Smartphone, Trash2, X } from 'lucide-react';
import type { AppSettings, ToastPosition, TrustedDeviceSummary, UiVersion } from '@droplan/types';

interface Props {
  open: boolean;
  onClose: () => void;
  /** Called after settings are saved so parent can refresh displayed values */
  onSettingsChange?: (s: AppSettings) => void;
  trustedDevices?: TrustedDeviceSummary[];
  onForgetTrustedDevice?: (id: string) => Promise<void>;
  tlsKeyLostWarning?: boolean;
  initialSettings?: AppSettings;
}

function formatLastSeen(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return 'Unknown';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export function SettingsDrawer({
  open,
  onClose,
  onSettingsChange,
  trustedDevices = [],
  onForgetTrustedDevice,
  tlsKeyLostWarning = false,
  initialSettings,
}: Props): JSX.Element {
  const [settings, setSettings] = useState<AppSettings | null>(initialSettings ?? null);
  const [saving, setSaving] = useState(false);
  const [forgettingId, setForgettingId] = useState<string | null>(null);
  const [savedFlash, setSavedFlash] = useState(false);

  // Load settings when the drawer opens
  useEffect(() => {
    if (!open) return;
    void (async () => {
      const s = (await window.electron?.invoke('app:getSettings')) as AppSettings | undefined;
      if (s) setSettings(s);
    })();
  }, [open]);

  const save = useCallback(
    async (patch: Partial<AppSettings>) => {
      setSaving(true);
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const next = (await (window.electron?.invoke as any)('app:saveSettings', patch)) as
          AppSettings | undefined;
        if (next) {
          setSettings(next);
          onSettingsChange?.(next);
          setSavedFlash(true);
          setTimeout(() => setSavedFlash(false), 1800);
        }
      } finally {
        setSaving(false);
      }
    },
    [onSettingsChange]
  );

  const pickFolder = useCallback(async () => {
    const folder = (await window.electron?.invoke('app:selectFolder')) as string | null | undefined;
    if (folder) {
      await save({ downloadFolder: folder });
    }
  }, [save]);

  // Close on Escape
  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [open, onClose]);

  return (
    <>
      {/* Backdrop */}
      <div
        className={`settings-backdrop ${open ? 'settings-backdrop--visible' : ''}`}
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Drawer */}
      <aside
        className={`settings-drawer ${open ? 'settings-drawer--open' : ''}`}
        role="dialog"
        aria-label="Settings"
        aria-modal="true"
      >
        {/* Header */}
        <div className="settings-header">
          <h2 className="settings-title">Settings</h2>
          <button className="settings-close-btn" onClick={onClose} aria-label="Close settings">
            <X size={14} strokeWidth={2} />
          </button>
        </div>

        {settings ? (
          <div className="settings-body">
            {/* ── Download folder ─────────────────────────────── */}
            <section className="settings-section">
              <h3 className="settings-section-title">Files</h3>

              <div className="settings-row settings-row--column">
                <div className="settings-row-label">
                  <span className="settings-label-text">Download Folder</span>
                  <span className="settings-label-hint">Files from phones are saved here</span>
                </div>
                <div className="settings-folder-row">
                  <span className="settings-folder-path" title={settings.downloadFolder}>
                    {shortenPath(settings.downloadFolder)}
                  </span>
                  <button
                    className="settings-folder-btn"
                    onClick={pickFolder}
                    disabled={saving}
                    id="settings-change-folder-btn"
                  >
                    <FolderOpen size={13} strokeWidth={2} aria-hidden="true" />
                    <span>Change…</span>
                  </button>
                </div>
              </div>
            </section>

            {/* ── Launch at login ──────────────────────────────── */}
            <section className="settings-section">
              <h3 className="settings-section-title">Startup</h3>

              <div className="settings-row">
                <div className="settings-row-label">
                  <span className="settings-label-text">Launch at Login</span>
                  <span className="settings-label-hint">Open DropLAN when you log in to macOS</span>
                </div>
                <label className="settings-toggle" aria-label="Launch at login">
                  <input
                    id="settings-launch-at-login"
                    type="checkbox"
                    checked={settings.launchAtLogin}
                    onChange={(e) => void save({ launchAtLogin: e.target.checked })}
                    disabled={saving}
                  />
                  <span className="settings-toggle-track">
                    <span className="settings-toggle-thumb" />
                  </span>
                </label>
              </div>
            </section>

            {/* ── PIN & device approval ────────────────────────── */}
            <section className="settings-section">
              <h3 className="settings-section-title">Security</h3>

              <div className="settings-row">
                <div className="settings-row-label">
                  <span className="settings-label-text">Require approval for new devices</span>
                  <span className="settings-label-hint">
                    Ask for permission on this Mac when a new device enters the PIN or scans the QR
                    code
                  </span>
                </div>
                <label className="settings-toggle" aria-label="Require approval for new devices">
                  <input
                    id="settings-require-approval"
                    type="checkbox"
                    checked={settings.requireApproval !== false}
                    onChange={(e) => void save({ requireApproval: e.target.checked })}
                    disabled={saving}
                  />
                  <span className="settings-toggle-track">
                    <span className="settings-toggle-thumb" />
                  </span>
                </label>
              </div>

              <div className="settings-row settings-row--column">
                <div className="settings-row-label">
                  <span className="settings-label-text">Connection PIN</span>
                  <span className="settings-label-hint">
                    Applies immediately with a new PIN; connected devices stay active
                  </span>
                </div>
                <div className="settings-pin-options" role="radiogroup" aria-label="PIN length">
                  {([6, 4] as const).map((len) => (
                    <label
                      key={len}
                      className={`settings-pin-option ${settings.pinLength === len ? 'settings-pin-option--active' : ''}`}
                    >
                      <input
                        type="radio"
                        name="pinLength"
                        value={len}
                        checked={settings.pinLength === len}
                        onChange={() => void save({ pinLength: len })}
                        disabled={saving}
                      />
                      <span>
                        <strong>{len}-digit</strong>
                        <small>{len === 6 ? 'Default · More secure' : 'Compact'}</small>
                      </span>
                    </label>
                  ))}
                </div>
              </div>
            </section>

            {/* ── Paired Android apps (Trusted devices) ──────────── */}
            <section className="settings-section">
              <h3 className="settings-section-title">Trusted Android Devices</h3>

              {tlsKeyLostWarning && (
                <div className="settings-pin-notice" role="alert">
                  <AlertTriangle size={14} strokeWidth={2} className="settings-pin-notice-icon" />
                  <span>
                    Pairing key was reset — previously paired Android apps must pair again.
                  </span>
                </div>
              )}

              {(settings.uiVersion ?? 'v2') === 'v1' && (
                <p className="settings-label-hint">
                  Switch to V2 — Clean interface to pair new Android apps.
                </p>
              )}

              {trustedDevices.length === 0 ? (
                <p className="settings-label-hint">No paired Android apps</p>
              ) : (
                <ul className="settings-trusted-list" aria-label="Trusted Android devices">
                  {trustedDevices.map((dev) => (
                    <li key={dev.id} className="settings-trusted-item">
                      <div className="settings-trusted-info">
                        <span className="settings-trusted-name">
                          <Smartphone size={13} strokeWidth={2} aria-hidden="true" />
                          <span>{dev.name}</span>
                        </span>
                        <span className="settings-trusted-meta">
                          {dev.connected
                            ? 'Connected'
                            : `Last seen ${formatLastSeen(dev.lastSeenAt)}`}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="settings-forget-btn"
                        disabled={forgettingId === dev.id}
                        aria-label={`Forget ${dev.name}`}
                        onClick={() => {
                          if (!onForgetTrustedDevice) return;
                          setForgettingId(dev.id);
                          void onForgetTrustedDevice(dev.id).finally(() => setForgettingId(null));
                        }}
                      >
                        <Trash2 size={12} strokeWidth={2} aria-hidden="true" />
                        <span>Forget</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {/* ── Interface version (V1 / V2) ────────────────────── */}
            <section className="settings-section">
              <h3 className="settings-section-title">Appearance</h3>

              <div className="settings-row settings-row--column">
                <div className="settings-row-label">
                  <span className="settings-label-text">Interface Version</span>
                  <span className="settings-label-hint">
                    Switches desktop immediately · phones apply on reload
                  </span>
                </div>
                <div
                  className="settings-ui-options"
                  role="radiogroup"
                  aria-label="Interface Version"
                >
                  {(
                    [
                      { id: 'v1', title: 'V1 — Classic', desc: 'Original layout' },
                      { id: 'v2', title: 'V2 — Clean', desc: 'Streamlined UI' },
                    ] as const satisfies ReadonlyArray<{
                      id: UiVersion;
                      title: string;
                      desc: string;
                    }>
                  ).map((opt) => {
                    const active = (settings.uiVersion ?? 'v2') === opt.id;
                    return (
                      <label
                        key={opt.id}
                        className={`settings-pin-option ${active ? 'settings-pin-option--active' : ''}`}
                      >
                        <input
                          type="radio"
                          name="uiVersion"
                          value={opt.id}
                          checked={active}
                          onChange={() => void save({ uiVersion: opt.id })}
                          disabled={saving}
                        />
                        <span>
                          <strong>{opt.title}</strong>
                          <small>{opt.desc}</small>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="settings-row settings-row--column">
                <div className="settings-row-label">
                  <span className="settings-label-text">Toast Position</span>
                  <span className="settings-label-hint">Where notifications appear on desktop</span>
                </div>
                <div className="settings-ui-options" role="radiogroup" aria-label="Toast Position">
                  {(
                    [
                      { id: 'top-left', title: 'Top Left', desc: 'Top left corner' },
                      { id: 'top-right', title: 'Top Right', desc: 'Top right corner' },
                      { id: 'bottom-left', title: 'Bottom Left', desc: 'Bottom left corner' },
                      { id: 'bottom-right', title: 'Bottom Right', desc: 'Default' },
                    ] as const satisfies ReadonlyArray<{
                      id: ToastPosition;
                      title: string;
                      desc: string;
                    }>
                  ).map((opt) => {
                    const active = (settings.toastPosition ?? 'bottom-right') === opt.id;
                    return (
                      <label
                        key={opt.id}
                        className={`settings-pin-option ${active ? 'settings-pin-option--active' : ''}`}
                      >
                        <input
                          type="radio"
                          name="toastPosition"
                          value={opt.id}
                          checked={active}
                          onChange={() => void save({ toastPosition: opt.id })}
                          disabled={saving}
                        />
                        <span>
                          <strong>{opt.title}</strong>
                          <small>{opt.desc}</small>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            </section>
          </div>
        ) : (
          <div className="settings-loading">
            <div className="settings-spinner" />
          </div>
        )}

        {/* Saved indicator */}
        {savedFlash && (
          <div className="settings-saved-toast">
            <Check size={13} strokeWidth={2.5} /> Saved
          </div>
        )}
      </aside>
    </>
  );
}

/** Shorten a long absolute path for display: ~/Downloads/DropLAN → keeps last 2 parts */
function shortenPath(p: string): string {
  const home = p.startsWith('/Users/') ? p.replace(/^\/Users\/[^/]+/, '~') : p;
  return home;
}
