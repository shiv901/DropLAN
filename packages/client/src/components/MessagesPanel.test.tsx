import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MessagesPanel } from './MessagesPanel';
import type { ConnectedDevice, SharedMessage } from '@droplan/types';

const noopProps = {
  disabled: false,
  onSend: vi.fn(async () => true),
  onSendClipboard: vi.fn(async () => {}),
  onCopy: vi.fn(async () => true),
  onClear: vi.fn(async () => {}),
  onError: vi.fn(),
};

describe('MessagesPanel component', () => {
  it('renders empty state and offline chip when no devices are connected', () => {
    const html = renderToStaticMarkup(<MessagesPanel {...noopProps} messages={[]} devices={[]} />);
    expect(html).toContain('No devices connected');
    expect(html).toContain('No messages yet.');
    expect(html).toContain('Send Clipboard');
  });

  it('auto-targets single device and renders device selector when multiple devices connect', () => {
    const oneDevice: ConnectedDevice[] = [
      { id: 'd1', socketId: 's1', name: 'Pixel 9', connectedAt: '2026-01-01T00:00:00.000Z' },
    ];
    const singleHtml = renderToStaticMarkup(
      <MessagesPanel {...noopProps} messages={[]} devices={oneDevice} />
    );
    expect(singleHtml).toContain('To: Pixel 9');
    expect(singleHtml).not.toContain('All connected devices');

    const twoDevices: ConnectedDevice[] = [
      ...oneDevice,
      { id: 'd2', socketId: 's2', name: 'iPhone 16', connectedAt: '2026-01-01T00:00:01.000Z' },
    ];
    const multiHtml = renderToStaticMarkup(
      <MessagesPanel {...noopProps} messages={[]} devices={twoDevices} />
    );
    expect(multiHtml).toContain('All connected devices (2)');
    expect(multiHtml).toContain('iPhone 16');
  });

  it('renders sent and received cards and escapes HTML payloads safely', () => {
    const devices: ConnectedDevice[] = [
      { id: 'd1', socketId: 's1', name: 'iPhone 16', connectedAt: '2026-01-01T00:00:00.000Z' },
    ];
    const messages: SharedMessage[] = [
      {
        id: 'm1',
        text: '<script>alert(1)</script>',
        sender: 'phone',
        deviceId: 'd1',
        deviceName: 'iPhone 16',
        targetDeviceId: 'mac',
        createdAt: '2026-01-01T10:00:00.000Z',
      },
      {
        id: 'm2',
        text: 'Clipboard from Mac',
        sender: 'mac',
        deviceId: 'mac',
        deviceName: 'Mac',
        targetDeviceId: 'd1',
        createdAt: '2026-01-01T09:59:00.000Z',
      },
    ];

    const html = renderToStaticMarkup(
      <MessagesPanel {...noopProps} messages={messages} devices={devices} />
    );
    expect(html).toContain('msg-card--received');
    expect(html).toContain('msg-card--sent');
    expect(html).toContain('From iPhone 16');
    expect(html).toContain('Sent to iPhone 16');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html.match(/aria-label="Copy message"/g)).toHaveLength(2);
  });
});
