import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AndroidPairQrInfo, ServerInfo } from '@droplan/types';
import { BROWSER_QR_ROTATE_MS, ConnectPhoneModal } from './ConnectPhoneModal';

const SERVER_INFO: ServerInfo = {
  port: 3000,
  lanUrl: 'http://192.168.1.5:3000',
  qrDataUrl: 'data:image/png;base64,BROWSERQR==',
  hostname: 'MacBook-Pro',
  sessionCode: '9141',
  downloadFolder: '/Users/dev/Downloads/DropLAN',
};

const PAIR_QR: AndroidPairQrInfo = {
  pairUrl: 'droplan://pair?host=192.168.1.5&port=3443&fp=abc&token=tok',
  qrDataUrl: 'data:image/png;base64,ANDROIDQR==',
  expiresAt: new Date(Date.now() + 90_000).toISOString(),
  fingerprintDisplay: 'sha256/TESTFP1234==',
  httpsPort: 3443,
  host: '192.168.1.5',
  serverId: 'srv-1',
};

function assertEveryButtonHasIcon(html: string): void {
  const buttons = html.match(/<button\b[\s\S]*?<\/button>/g) ?? [];
  expect(buttons.length).toBeGreaterThan(0);
  for (const btn of buttons) {
    expect(btn).toContain('<svg');
  }
}

describe('ConnectPhoneModal', () => {
  it('renders nothing when closed', () => {
    const html = renderToStaticMarkup(
      <ConnectPhoneModal
        open={false}
        serverInfo={SERVER_INFO}
        pairQr={PAIR_QR}
        loadingAndroid={false}
        androidEnabled={true}
        onRequestBrowserQr={vi.fn()}
        onRequestAndroidQr={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(html).toBe('');
  });

  it('renders Browser tab with QR, address, PIN, Copy address, 60s rotation constant, and icons on all buttons', () => {
    expect(BROWSER_QR_ROTATE_MS).toBe(60_000);
    const html = renderToStaticMarkup(
      <ConnectPhoneModal
        open={true}
        initialTab="browser"
        serverInfo={SERVER_INFO}
        pairQr={null}
        loadingAndroid={false}
        androidEnabled={true}
        onRequestBrowserQr={vi.fn()}
        onRequestAndroidQr={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(html).toContain('Connect a phone');
    expect(html).toContain('role="dialog"');
    expect(html).toContain('Browser');
    expect(html).toContain('Android app');
    expect(html).toContain('Browser Connection QR Code');
    expect(html).toContain('http://192.168.1.5:3000');
    expect(html).toContain('PIN 9141');
    expect(html).toContain('Copy address');
    expect(html).not.toContain('Android Pairing QR Code');
    expect(html).not.toContain('sha256/');
    assertEveryButtonHasIcon(html);
  });

  it('renders Android app tab with QR, countdown, Copy link, New code, no fingerprint, and icons on all buttons', () => {
    const androidHtml = renderToStaticMarkup(
      <ConnectPhoneModal
        open={true}
        initialTab="android"
        serverInfo={SERVER_INFO}
        pairQr={PAIR_QR}
        loadingAndroid={false}
        androidEnabled={true}
        onRequestBrowserQr={vi.fn()}
        onRequestAndroidQr={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(androidHtml).toContain('Android Pairing QR Code');
    expect(androidHtml).toContain('Copy link');
    expect(androidHtml).toContain('New code');
    expect(androidHtml).toContain('single use');
    expect(androidHtml).not.toContain('Browser Connection QR Code');
    expect(androidHtml).not.toContain('sha256/');
    assertEveryButtonHasIcon(androidHtml);
  });
});
