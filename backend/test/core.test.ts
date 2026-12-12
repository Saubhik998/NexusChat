import { Types } from 'mongoose';
import { describe, expect, it } from 'vitest';
import { MESSAGE_LIFETIME, parseConfig } from '../src/config.js';
import { active } from '../src/conversations.js';
import { encodeCursor, pageQuery, pairKey, RateLimits, SerialQueue } from '../src/core.js';
import { messageDto } from '../src/messages.js';

describe('domain boundaries', () => {
  it('uses a five-minute immutable deadline and queries strictly after now', () => {
    const time = new Date('2026-12-12T00:00:00Z');
    expect(MESSAGE_LIFETIME).toBe(300_000);
    expect(active({ userId: new Types.ObjectId(), joinedAt: time, role: 'Member' }, time)).toEqual({
      expiresAt: { $gt: time }, deletedAt: { $exists: false }, createdAt: { $gte: time },
    });
  });
  it('has canonical contact and strict round-trip cursor keys', () => {
    const left = new Types.ObjectId();
    const right = new Types.ObjectId();
    const createdAt = new Date();
    expect(pairKey(left, right)).toBe(pairKey(right, left));
    expect(pageQuery({ cursor: encodeCursor({ _id: left, createdAt }) }, 10).where).toEqual({
      $or: [{ createdAt: { $lt: createdAt } }, { createdAt, _id: { $lt: left } }],
    });
    expect(() => pageQuery({ cursor: 'malformed' }, 10)).toThrow();
    expect(() => pageQuery({ limit: '11' }, 10)).toThrow();
  });
  it('serializes equal keys and releases the lock on rejection', async () => {
    const queue = new SerialQueue();
    const order: number[] = [];
    const first = queue.run('same', async () => { order.push(1); throw new Error('failed'); });
    const second = queue.run('same', async () => { order.push(2); });
    expect((await Promise.allSettled([first, second])).map(result => result.status)).toEqual(['rejected', 'fulfilled']);
    expect(order).toEqual([1, 2]);
    const limiter = new RateLimits();
    limiter.use('same', 1, 1000);
    expect(() => limiter.use('same', 1, 1000)).toThrow('Too many requests');
  });
  it('excludes removed and rejoined members from old sender receipt counts', () => {
    const _id = new Types.ObjectId();
    const senderId = new Types.ObjectId();
    const receiver = new Types.ObjectId();
    const removed = new Types.ObjectId();
    const createdAt = new Date();
    const expiresAt = new Date(+createdAt + MESSAGE_LIFETIME);
    const message = { _id, conversationId: _id, clientMessageId: 'test', senderId, content: 'temporary', createdAt, expiresAt,
      revision: 0, recipients: [receiver, removed].map(userId => ({ userId, deliveredAt: createdAt, readAt: createdAt })) };
    const thread = { _id, createdAt, name: 'Group', type: 'Group' as const, mutedBy: [], pendingInvites: [], revision: 0,
      members: [{ userId: receiver, joinedAt: new Date(+createdAt + 1), role: 'Member' as const }] };
    expect(messageDto(message, thread, senderId)).toMatchObject({ recipientCount: 0, deliveredCount: 0, readCount: 0 });
  });
  it('requires a strong secret and an HTTPS origin for hosted beta', () => {
    expect(() => parseConfig({ NODE_ENV: 'production', MONGO_URI: 'mongodb://local/test', APP_ORIGIN: 'http://localhost:5000',
      SESSION_SECRET: 'weak' })).toThrow();
  });
});
