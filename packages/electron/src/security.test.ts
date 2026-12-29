import { describe, expect, it } from 'vitest';
import {
  getAllowedChannels,
  isAllowedInvokeChannel,
  isAllowedSendChannel,
  isAuthorizedLocalSecretCaller,
} from './security';

const EXPECTED_INVOKE_CHANNELS = [
  'server:status',
  'app:quit',
  'app:getVersion',
  'app:openDevTools',
  'app:getServerInfo',
  'app:refreshQr',
  'app:mintAndroidPairQr',
  'app:focusWindow',
  'app:apiRequest',
  'app:pushFiles',
  'app:socketConnect',
  'app:socketDisconnect',
  'app:openFile',
  'app:previewFile',
  'app:openDownloadFolder',
  'app:notify',
  'app:setDockBadge',
  'app:setPowerSave',
  'app:getSettings',
  'app:saveSettings',
  'app:selectFolder',
  'app:selectFiles',
  'app:readClipboard',
  'app:writeClipboard',
  'app:getLoginItemEnabled',
  'app:showFileContextMenu',
  'app:getFileThumbnail',
  'app:validateDropPaths',
  'app:trashFile',
  'app:showItemInFolder',
  'app:copyFile',
  'app:openExternal',
] as const;

const EXPECTED_SEND_CHANNELS = [
  'server:status',
  'transfer:progress',
  'transfer:complete',
  'error:fatal',
  'file:received',
  'notification:open-approval',
  'server:event',
] as const;

describe('Electron IPC Security', () => {
  describe('isAllowedInvokeChannel', () => {
    it('should allow valid invoke channels', () => {
      for (const ch of EXPECTED_INVOKE_CHANNELS) {
        expect(isAllowedInvokeChannel(ch)).toBe(true);
      }
    });

    it('should reject invalid invoke channels', () => {
      expect(isAllowedInvokeChannel('malicious:channel')).toBe(false);
      expect(isAllowedInvokeChannel('process:exit')).toBe(false);
      expect(isAllowedInvokeChannel('eval')).toBe(false);
      expect(isAllowedInvokeChannel(null)).toBe(false);
      expect(isAllowedInvokeChannel(undefined)).toBe(false);
    });
  });

  describe('isAllowedSendChannel', () => {
    it('should allow valid send channels', () => {
      for (const ch of EXPECTED_SEND_CHANNELS) {
        expect(isAllowedSendChannel(ch)).toBe(true);
      }
    });

    it('should reject invalid send channels', () => {
      expect(isAllowedSendChannel('malicious:send')).toBe(false);
      expect(isAllowedSendChannel('__proto__')).toBe(false);
      expect(isAllowedSendChannel('constructor')).toBe(false);
    });
  });

  describe('getAllowedChannels', () => {
    it('should return all allowed channels', () => {
      const channels = getAllowedChannels();

      expect(channels.invoke).toHaveLength(EXPECTED_INVOKE_CHANNELS.length);
      expect(channels.send).toHaveLength(EXPECTED_SEND_CHANNELS.length);
      for (const ch of EXPECTED_INVOKE_CHANNELS) {
        expect(channels.invoke).toContain(ch);
      }
      for (const ch of EXPECTED_SEND_CHANNELS) {
        expect(channels.send).toContain(ch);
      }
    });
  });

  describe('isAuthorizedLocalSecretCaller', () => {
    const devBase = {
      hasMainWindow: true,
      mainWindowDestroyed: false,
      senderId: 1,
      mainWebContentsId: 1,
      hasSenderFrame: true,
      senderFrameEqualsMainFrame: true,
      senderFrameUrl: 'http://127.0.0.1:5173/',
      devOrigin: 'http://127.0.0.1:5173',
      expectedAppUrl: undefined,
    };

    const packagedBase = {
      hasMainWindow: true,
      mainWindowDestroyed: false,
      senderId: 1,
      mainWebContentsId: 1,
      hasSenderFrame: true,
      senderFrameEqualsMainFrame: true,
      senderFrameUrl: 'app://droplan/index.html',
      devOrigin: undefined,
      expectedAppUrl: 'app://droplan/index.html',
    };

    it('authorizes main window main frame at dev origin or app://droplan URL', () => {
      expect(isAuthorizedLocalSecretCaller(devBase)).toBe(true);
      expect(isAuthorizedLocalSecretCaller(packagedBase)).toBe(true);
    });

    it('rejects missing or destroyed main window', () => {
      expect(isAuthorizedLocalSecretCaller({ ...devBase, hasMainWindow: false })).toBe(false);
      expect(isAuthorizedLocalSecretCaller({ ...devBase, mainWindowDestroyed: true })).toBe(false);
    });

    it('rejects child windows or other webContents', () => {
      expect(isAuthorizedLocalSecretCaller({ ...devBase, senderId: 2 })).toBe(false);
      expect(isAuthorizedLocalSecretCaller({ ...packagedBase, senderId: undefined })).toBe(false);
    });

    it('rejects iframes / subframes even from matching window', () => {
      expect(isAuthorizedLocalSecretCaller({ ...devBase, senderFrameEqualsMainFrame: false })).toBe(
        false
      );
      expect(isAuthorizedLocalSecretCaller({ ...packagedBase, hasSenderFrame: false })).toBe(false);
    });

    it('rejects foreign origins, file:// URLs, wrong app hosts, and query tampering', () => {
      expect(
        isAuthorizedLocalSecretCaller({ ...devBase, senderFrameUrl: 'https://evil.example/' })
      ).toBe(false);
      expect(
        isAuthorizedLocalSecretCaller({ ...devBase, senderFrameUrl: 'http://127.0.0.1:5174/' })
      ).toBe(false);
      expect(
        isAuthorizedLocalSecretCaller({
          ...packagedBase,
          senderFrameUrl: 'file:///Applications/DropLAN.app/Contents/Resources/client/index.html',
        })
      ).toBe(false);
      expect(
        isAuthorizedLocalSecretCaller({
          ...packagedBase,
          senderFrameUrl: 'app://other/index.html',
        })
      ).toBe(false);
      expect(
        isAuthorizedLocalSecretCaller({
          ...packagedBase,
          senderFrameUrl: 'app://droplan/index.html?evil=1',
        })
      ).toBe(false);
    });
  });
});
