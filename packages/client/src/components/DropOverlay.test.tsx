import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ConnectedDevice } from '@droplan/types';
import { DropOverlay, isExternalFileDrag, resolveDropTarget } from './DropOverlay';

const DEVICES: ConnectedDevice[] = [
  { id: 'd1', socketId: 's1', name: 'Pixel 9', connectedAt: '2026-01-01T00:00:00.000Z' },
  { id: 'd2', socketId: 's2', name: 'iPhone 16', connectedAt: '2026-01-01T00:01:00.000Z' },
];

describe('DropOverlay helpers & rendering', () => {
  it('detects external file drags and ignores in-app text drags', () => {
    expect(isExternalFileDrag({ types: ['Files'] } as unknown as DataTransfer)).toBe(true);
    expect(isExternalFileDrag({ types: ['text/plain'] } as unknown as DataTransfer)).toBe(false);
    expect(isExternalFileDrag(null)).toBe(false);
  });

  it('resolves 0, 1, and multiple devices cleanly', () => {
    const first = DEVICES[0];
    if (!first) throw new Error('Expected device fixture');
    expect(resolveDropTarget([])).toEqual({ mode: 'no-devices' });
    expect(resolveDropTarget([first])).toEqual({
      mode: 'send',
      targetDeviceId: 'd1',
      targetLabel: 'Pixel 9',
    });
    expect(resolveDropTarget(DEVICES)).toEqual({ mode: 'choose-target' });
    expect(resolveDropTarget(DEVICES, 'd2')).toEqual({
      mode: 'send',
      targetDeviceId: 'd2',
      targetLabel: 'iPhone 16',
    });
    expect(resolveDropTarget(DEVICES, 'all')).toEqual({
      mode: 'send',
      targetDeviceId: 'all',
      targetLabel: 'All devices',
    });
  });

  it('renders target chips when multiple devices are connected', () => {
    const html = renderToStaticMarkup(
      <DropOverlay visible={true} devices={DEVICES} onDropFiles={() => {}} />
    );
    expect(html).toContain('Pixel 9');
    expect(html).toContain('iPhone 16');
    expect(html).toContain('All devices');
  });
});
