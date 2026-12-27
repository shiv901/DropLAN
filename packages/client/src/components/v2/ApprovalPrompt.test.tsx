import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ApprovalPrompt } from './ApprovalPrompt';

describe('ApprovalPrompt', () => {
  it('renders nothing when there are no pending requests', () => {
    expect(renderToStaticMarkup(<ApprovalPrompt pendingRequests={[]} />)).toBe('');
  });

  it('renders top-center floating cards for browser and android pairing requests with icon buttons', () => {
    const now = new Date('2026-06-01T12:00:00.000Z').toISOString();
    const html = renderToStaticMarkup(
      <ApprovalPrompt
        pendingRequests={[
          {
            id: 'req-b',
            kind: 'browser',
            deviceId: 'd-b',
            deviceName: 'iPhone, Safari',
            sourceIp: '192.168.1.10',
            createdAt: now,
            expiresAt: now,
          },
          {
            id: 'req-a',
            kind: 'android_pair',
            deviceId: 'd-a',
            deviceName: 'OnePlus 11R',
            sourceIp: '192.168.1.3',
            createdAt: now,
            expiresAt: now,
          },
        ]}
        onApprove={vi.fn()}
        onDeny={vi.fn()}
        onBlock={vi.fn()}
      />
    );

    expect(html).toContain('v2-approval-overlay');
    expect(html).toContain('Connection request');
    expect(html).toContain('iPhone, Safari');
    expect(html).toContain('Android app pairing request');
    expect(html).toContain('OnePlus 11R');

    const buttons = html.match(/<button\b[\s\S]*?<\/button>/g) ?? [];
    expect(buttons).toHaveLength(6);
    for (const btn of buttons) {
      expect(btn).toContain('<svg');
    }
  });
});
