/**
 * DropLAN — Root Application Switcher
 * Owns shared business logic/sockets via useDropLanController and isolates V1/V2 shells.
 */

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
        onSettingsChange={(s) => {
          controller.setDownloadFolder(s.downloadFolder);
          if (s.uiVersion === 'v1' || s.uiVersion === 'v2') {
            controller.setUiVersion(s.uiVersion);
          }
          if (s.toastPosition) {
            useUIStore.getState().setToastPosition(s.toastPosition);
          }
        }}
      />
    </>
  );
}
