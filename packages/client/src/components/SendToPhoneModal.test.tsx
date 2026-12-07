import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ConnectedDevice } from '@droplan/types';
import { SendToPhoneModal } from './SendToPhoneModal';

const devices: ConnectedDevice[] = [
  { id: 'dev-1', socketId: 'sock-1', connectedAt: '2026-12-07T10:00:00.000Z', name: 'iPhone' },
  { id: 'dev-2', socketId: 'sock-2', connectedAt: '2026-12-07T10:05:00.000Z', name: 'Android' },
];

describe('SendToPhoneModal', () => {
  it('renders nothing when closed', () => {
    const html = renderToStaticMarkup(
      <SendToPhoneModal
        open={false}
        filePaths={['/tmp/photo.jpg']}
        devices={devices}
        sending={false}
        onSelectTarget={() => {}}
        onClose={() => {}}
      />
    );
    expect(html).toBe('');
  });

  it('renders single file basename, all devices, and broadcast option when >1 devices', () => {
    const html = renderToStaticMarkup(
      <SendToPhoneModal
        open
        filePaths={['/Users/test/Desktop/vacation.mov']}
        devices={devices}
        sending={false}
        onSelectTarget={() => {}}
        onClose={() => {}}
      />
    );
    expect(html).toContain('Send to Phone');
    expect(html).toContain('vacation.mov');
    expect(html).toContain('iPhone');
    expect(html).toContain('Android');
    expect(html).toContain('All Connected Devices (2)');
  });

  it('renders multi-file count, hides broadcast option for 1 device, and disables controls while sending', () => {
    const singleDevice: ConnectedDevice = {
      id: 'dev-1',
      socketId: 'sock-1',
      connectedAt: '2026-12-07T10:00:00.000Z',
      name: 'iPhone',
    };
    const html = renderToStaticMarkup(
      <SendToPhoneModal
        open
        filePaths={['/tmp/a.png', '/tmp/b.png', '/tmp/c.png']}
        devices={[singleDevice]}
        sending
        onSelectTarget={() => {}}
        onClose={() => {}}
      />
    );
    expect(html).toContain('3 files selected');
    expect(html).not.toContain('All Connected Devices');
    expect(html).toContain('disabled=""');
  });
});
