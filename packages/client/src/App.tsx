/**
 * DropLAN — Root Application Switcher
 * Owns shared business logic/sockets via useDropLanController and isolates V1/V2 shells.
 */

import type { JSX } from 'react';
import { SendToPhoneModal } from './components/SendToPhoneModal';
import { SettingsDrawer } from './components/SettingsDrawer';
import { V1DesktopApp } from './components/v1/V1DesktopApp';
import { V2DesktopApp } from './components/v2/V2DesktopApp';
import { useUIStore } from './stores/uiStore';
import {
  formatSpeed,
  updateSpeedTracker,
  useDropLanController,
  type SpeedTracker,
  type UploadProgress,
} from './hooks/useDropLanController';

export { formatSpeed, updateSpeedTracker };
export type { SpeedTracker, UploadProgress };

export default function App(): JSX.Element {
  const controller = useDropLanController();

  return (
    <>
      {controller.uiVersion === 'v2' ? (
        <V2DesktopApp controller={controller} />
      ) : (
        <V1DesktopApp controller={controller} />
      )}

      {/* Shared modals — preserved live across V1/V2 switches */}
      <SendToPhoneModal
        open={controller.pickerPaths !== null}
        filePaths={controller.pickerPaths ?? []}
        devices={controller.devices}
        sending={controller.pushSending}
        onSelectTarget={(targetId) => {
          if (controller.pickerPaths) {
            void controller.pushFilesToTarget(controller.pickerPaths, targetId);
          }
        }}
        onClose={() => controller.setPickerPaths(null)}
      />

      <SettingsDrawer
        open={controller.settingsOpen}
        onClose={() => controller.setSettingsOpen(false)}
        trustedDevices={controller.trustedDevices}
        onForgetTrustedDevice={controller.forgetTrustedDevice}
        tlsKeyLostWarning={controller.tlsKeyLostWarning}
        onSettingsChange={(s) => {
          controller.setDownloadFolder(s.downloadFolder);
          if (s.uiVersion === 'v1' || s.uiVersion === 'v2') {
            controller.setUiVersion(s.uiVersion);
          }
          if (s.toastPosition) {
            useUIStore.getState().setToastPosition(s.toastPosition);
          }
          void controller.refreshServerInfo();
        }}
      />

      {controller.uiVersion === 'v1' && controller.pendingRequests.length > 0 && (
        <div className="v1-approval-dock" role="dialog" aria-label="Pending device approval">
          {controller.pendingRequests.map((req) => (
            <div key={req.id} className="v2-approval-card">
              <div className="v2-approval-head">
                <span className="v2-approval-title">
                  {req.kind === 'android_pair'
                    ? 'Android app pairing request'
                    : 'Connection request'}
                </span>
              </div>
              <div className="v2-approval-device">{req.deviceName}</div>
              <div className="v2-approval-meta">
                <span>{req.sourceIp}</span>
              </div>
              <div className="v2-approval-actions">
                <button
                  type="button"
                  className="v2-approval-btn v2-approval-btn--allow"
                  onClick={() => void controller.approvePendingRequest(req.id)}
                >
                  Allow
                </button>
                <button
                  type="button"
                  className="v2-approval-btn"
                  onClick={() => void controller.denyPendingRequest(req.id)}
                >
                  Deny
                </button>
                <button
                  type="button"
                  className="v2-approval-btn v2-approval-btn--block"
                  onClick={() => void controller.blockPendingRequest(req.id)}
                >
                  Block
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
