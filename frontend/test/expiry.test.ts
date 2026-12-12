import { afterEach, describe, expect, it, vi } from 'vitest';
import { estimateServerTime, isLive, purgeInvites, purgeMessages, purgeSummaries, resetSession, updateClock } from '../src/api';
import type { Invite, Message, Page, Summary } from '../src/types';

const now = Date.parse('2026-12-12T00:05:00.000Z');
const date = (offset: number) => new Date(now + offset).toISOString();
const message: Message = {
  id: 'old', conversationId: 'room', senderId: 'person', createdAt: date(-300_000), expiresAt: date(0),
  content: 'Temporary text', revision: 0,
};
afterEach(() => { vi.restoreAllMocks(); resetSession(); });

describe('client expiry', () => {
  it('hides deadline-bound records at the exact boundary and whenever the clock is unavailable', () => {
    expect(isLive(date(0), now - 1)).toBe(true);
    expect(isLive(date(0), now)).toBe(false);
    expect(isLive(date(1000), 0)).toBe(false);
  });
  it('purges cached message bodies and preserves pagination', () => {
    const live = { ...message, id: 'new', expiresAt: date(1) };
    const page: Page<Message> = { items: [live, message], nextCursor: 'next' };
    expect(purgeMessages(page, now)).toEqual({ items: [live], nextCursor: 'next' });
    expect(purgeMessages(page, now - 1)).toBe(page);
  });
  it('recomputes live unread counts and purges previews and expired invites', () => {
    const thread: Summary = {
      id: 'room', name: 'Group', type: 'Group', role: 'Owner', muted: false, createdAt: date(-1000), revision: 0, members: [],
      preview: { id: 'old', text: 'Temporary preview', createdAt: date(-300_000), expiresAt: date(0) },
      unreadDeadlines: [date(0), date(1)], unreadCount: 2,
    };
    const page: Page<Summary> = { items: [thread], nextCursor: null };
    const live = purgeSummaries(page, now);
    expect(live.items[0]).toMatchObject({ preview: null, unreadCount: 1, unreadDeadlines: [date(1)] });
    expect(purgeSummaries(live, now)).toBe(live);
    const invite: Invite = { id: 'invite', name: 'Group', expiresAt: date(0), inviter: { id: 'p', username: 'person', displayName: 'Person' } };
    expect(purgeInvites([invite], now)).toEqual([]);
  });
  it('advances on resume even if the monotonic clock stopped and ignores stale samples', () => {
    const wall = vi.spyOn(Date, 'now').mockReturnValue(now);
    const perf = vi.spyOn(performance, 'now').mockReturnValue(100);
    updateClock(date(0), 100);
    wall.mockReturnValue(now + 301_000);
    perf.mockReturnValue(110);
    updateClock(date(-3000), 90);
    expect(estimateServerTime()).toBe(now + 301_000);
    expect(isLive(date(300_000), estimateServerTime())).toBe(false);
    resetSession();
    expect(estimateServerTime()).toBe(0);
  });
});
