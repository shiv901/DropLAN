import { describe, expect, it } from 'vitest';
import { getAllowedChannels, isAllowedInvokeChannel, isAllowedSendChannel } from './security';

const EXPECTED_INVOKE_CHANNELS = [
  'server:status',
  'app:quit',
  'app:getVersion',
  'app:openDevTools',
  'app:getServerInfo',
  'app:revealFile',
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
  'app:openExternal',
] as const;

const EXPECTED_SEND_CHANNELS = [
  'server:status',
  'transfer:progress',
  'transfer:complete',
  'error:fatal',
  'file:received',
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
});
