import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ServerInfo } from '@droplan/types';
import { CollapsibleQrCard, ConnectCard } from './CollapsibleQrCard';

const SERVER_INFO: ServerInfo = {
  port: 3000,
  lanUrl: 'http://192.168.1.5:3000',
  qrDataUrl: '',
  hostname: 'MacBook-Pro',
  sessionCode: '9141',
  downloadFolder: '/Users/dev/Downloads/DropLAN',
};

describe('ConnectCard (V2 compact sidebar Connect panel)', () => {
  it('renders Connect title, online count, QR popup trigger icon button, and plain PIN without URL row or Android button', () => {
    const html = renderToStaticMarkup(
      <ConnectCard serverInfo={SERVER_INFO} connectedDevices={2} onOpenConnectModal={vi.fn()} />
    );

    expect(html).toContain('Connect');
    expect(html).toContain('2 online');
    expect(html).toContain('aria-label="Connect a phone"');
    expect(html).toContain('<svg');
    expect(html).toContain('PIN');
    expect(html).toContain('>9<');
    expect(html).toContain('>1<');
    expect(html).toContain('>4<');
    expect(html).not.toContain('http://192.168.1.5:3000');
    expect(html).not.toContain('Pair Android app');
    expect(html).not.toContain('Scan with your phone');
    expect(html).not.toContain('Hides in');
  });

  it('shows 0 online when no devices are connected and exports CollapsibleQrCard alias', () => {
    expect(CollapsibleQrCard).toBe(ConnectCard);
    const html = renderToStaticMarkup(
      <CollapsibleQrCard
        serverInfo={SERVER_INFO}
        connectedDevices={0}
        onOpenConnectModal={vi.fn()}
      />
    );

    expect(html).toContain('0 online');
    expect(html).toContain('aria-label="Connect a phone"');
  });
});
