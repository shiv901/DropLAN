import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ConnectedDevice } from '@droplan/types';
import { Composer } from './Composer';

const DEVICES: ConnectedDevice[] = [
  { id: 'd1', socketId: 's1', name: 'iPhone', connectedAt: '2026-01-01T00:00:00.000Z' },
  { id: 'd2', socketId: 's2', name: 'Pixel', connectedAt: '2026-01-01T00:01:00.000Z' },
];

describe('V2 Composer', () => {
  it('defaults to "All devices" when multiple devices are connected', () => {
    const html = renderToStaticMarkup(
      <Composer
        devices={DEVICES}
        disabled={false}
        onSendText={vi.fn(async () => true)}
        onSendClipboard={vi.fn(async () => {})}
        onPickAndSendFiles={vi.fn(async () => {})}
        onDropFiles={vi.fn()}
      />
    );
    expect(html).toContain('To: All devices');
    expect(html).toContain('Paste');
    expect(html).toContain('Send text or a link to All devices');
    expect(html).toContain('Attach files to send');
  });

  it('defaults directly to single phone when exactly one is connected', () => {
    const first = DEVICES[0];
    if (!first) throw new Error('Expected device fixture');
    const html = renderToStaticMarkup(
      <Composer
        devices={[first]}
        disabled={false}
        onSendText={vi.fn(async () => true)}
        onSendClipboard={vi.fn(async () => {})}
        onPickAndSendFiles={vi.fn(async () => {})}
        onDropFiles={vi.fn()}
      />
    );
    expect(html).toContain('To: iPhone');
    expect(html).toContain('Send text or a link to iPhone');
  });

  it('keeps controls clickable when zero phones are connected so toast guidance can fire', () => {
    const html = renderToStaticMarkup(
      <Composer
        devices={[]}
        disabled={false}
        onSendText={vi.fn(async () => true)}
        onSendClipboard={vi.fn(async () => {})}
        onPickAndSendFiles={vi.fn(async () => {})}
        onDropFiles={vi.fn()}
      />
    );
    expect(html).toContain('To: No phones');
    expect(html).not.toContain('aria-label="Send" disabled=""');
  });
});
