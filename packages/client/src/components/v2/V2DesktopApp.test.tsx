import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { V1DesktopApp } from '../v1/V1DesktopApp';
import { V2DesktopApp } from './V2DesktopApp';
import type { DropLanController } from '../../hooks/useDropLanController';

function makeController(overrides: Partial<DropLanController> = {}): DropLanController {
  return {
    serverInfo: {
      port: 3000,
      lanUrl: 'http://192.168.1.50:3000',
      qrDataUrl: 'data:image/png;base64,AA==',
      hostname: 'MacBook-Pro',
      sessionCode: '4829',
      downloadFolder: '/Users/dev/Downloads/DropLAN',
    },
    status: 'connected',
    socket: null,
    devices: [
      { id: 'd1', socketId: 's1', name: 'Pixel 9', connectedAt: '2026-01-01T00:00:00.000Z' },
      { id: 'd2', socketId: 's2', name: 'iPhone 16', connectedAt: '2026-01-01T00:01:00.000Z' },
    ],
    connectedDevices: 2,
    activeUploads: [],
    activePushes: [],
    pickerPaths: null,
    setPickerPaths: vi.fn(),
    pushSending: false,
    activeTab: 'files',
    selectTab: vi.fn(),
    messages: [],
    unreadMessages: 0,
    settingsOpen: false,
    setSettingsOpen: vi.fn(),
    downloadFolder: '/Users/dev/Downloads/DropLAN',
    setDownloadFolder: vi.fn(),
    uiVersion: 'v2',
    setUiVersion: vi.fn(),
    errorToast: null,
    clearError: vi.fn(),
    showError: vi.fn(),
    isStopped: false,
    stopSharing: vi.fn(async () => {}),
    pushFilesToTarget: vi.fn(async () => {}),
    startSendToPhone: vi.fn(),
    handlePickAndSend: vi.fn(async () => {}),
    cancelOrDismissPush: vi.fn(async () => {}),
    sendTextMessage: vi.fn(async () => true),
    sendClipboardMessage: vi.fn(async () => {}),
    copyMessageText: vi.fn(async () => true),
    clearAllMessages: vi.fn(async () => {}),
    ...overrides,
  };
}

describe('V1 and V2 Desktop Shells', () => {
  it('renders V2 connection sidebar with QR, PIN, URL, device list, and tabs', () => {
    const html = renderToStaticMarkup(<V2DesktopApp controller={makeController()} />);
    expect(html).toContain('app--v2');
    expect(html).toContain('http://192.168.1.50:3000');
    expect(html).toContain('2 online');
    expect(html).toContain('Pixel 9');
    expect(html).toContain('iPhone 16');
    expect(html).toContain('MacBook-Pro');
    expect(html).toContain('Send Files');
    expect(html).not.toContain('class="file-checkbox"');
  });

  it('renders V2 Messages workspace cleanly with unread badge on Files tab', () => {
    const html = renderToStaticMarkup(
      <V2DesktopApp controller={makeController({ activeTab: 'messages', unreadMessages: 3 })} />
    );
    expect(html).toContain('Messages &amp; Clipboard');
    expect(html).toContain('Send Clipboard');
    expect(html).toContain('>3<');
  });

  it('keeps V1 classic shell rendering identically from the same controller', () => {
    const html = renderToStaticMarkup(
      <V1DesktopApp controller={makeController({ uiVersion: 'v1' })} />
    );
    expect(html).toContain('Send to Phone');
    expect(html).toContain('Received Files');
  });

  it('shows truthful Devices empty state with QR/PIN hint in V2', () => {
    const html = renderToStaticMarkup(
      <V2DesktopApp controller={makeController({ devices: [], connectedDevices: 0 })} />
    );
    expect(html).toContain('No phones connected');
    expect(html).toContain('Scan the QR code or enter the PIN above');
  });
});
