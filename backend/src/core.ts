import { createHash, timingSafeEqual } from 'node:crypto';
import { Types } from 'mongoose';
import { z } from 'zod';

export class AppError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

export const errors = {
  invalid: () => new AppError(400, 'INVALID_INPUT', 'Check the submitted fields and try again.'),
  unauthorized: () => new AppError(401, 'UNAUTHENTICATED', 'Sign in to continue.'),
  forbidden: () => new AppError(403, 'FORBIDDEN', 'You do not have permission for this action.'),
  missing: () => new AppError(404, 'NOT_FOUND', 'This item is unavailable.'),
  expired: () => new AppError(404, 'MESSAGE_EXPIRED_OR_MISSING', 'This message has expired or is unavailable.'),
  limit: () => new AppError(429, 'RATE_LIMITED', 'Too many requests. Try again shortly.'),
  unavailable: () => new AppError(503, 'SERVICE_UNAVAILABLE', 'The service is temporarily unavailable.'),
};

export function normalizedError(error: unknown) {
  if (error instanceof AppError) return error;
  if (error instanceof z.ZodError) return errors.invalid();
  if (typeof error === 'object' && error && 'status' in error) {
    if (error.status === 400) return errors.invalid();
    if (error.status === 404) return errors.missing();
    if (error.status === 413) return new AppError(413, 'PAYLOAD_TOO_LARGE', 'The request is too large.');
    if (error.status === 415) return new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Use a supported request format.');
  }
  return errors.unavailable();
}

export function parse<T>(schema: z.ZodType<T>, input: unknown) {
  return schema.parse(input);
}

export const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/).transform(value => new Types.ObjectId(value));
export const username = z.string().trim().toLowerCase().regex(/^[a-z0-9_]{3,24}$/);
export const displayName = z.string().trim().min(1).max(60);
export const email = z.string().trim().toLowerCase().max(254).pipe(z.email());
export const password = z.string().min(12).max(128);
export const content = z.string().trim().min(1).max(2000);

export const sameId = (left: Types.ObjectId, right: Types.ObjectId) => left.equals(right);
export const pairKey = (left: Types.ObjectId, right: Types.ObjectId) => [left.toHexString(), right.toHexString()].sort().join(':');
export const pairLock = (left: Types.ObjectId, right: Types.ObjectId) => 'pair:' + pairKey(left, right);
export const groupLock = (id: Types.ObjectId) => 'group:' + id.toHexString();

export function equalSecret(value: unknown, expected: string) {
  if (typeof value !== 'string' || value.length > 256) return false;
  const hash = (text: string) => createHash('sha256').update(text).digest();
  return timingSafeEqual(hash(value), hash(expected));
}

export function duplicate(error: unknown) {
  return typeof error === 'object' && !!error && 'code' in error && error.code === 11000;
}

export class SerialQueue {
  private readonly queues = new Map<string, { tail: Promise<void>; depth: number }>();

  async run<T>(key: string, action: () => Promise<T>): Promise<T> {
    let queue = this.queues.get(key);
    if (queue ? queue.depth >= 64 : this.queues.size >= 2048) throw errors.limit();
    if (!queue) {
      queue = { tail: Promise.resolve(), depth: 0 };
      this.queues.set(key, queue);
    }
    const previous = queue.tail;
    let release!: () => void;
    queue.tail = new Promise(resolve => { release = resolve; });
    queue.depth++;
    await previous;
    try {
      return await action();
    } finally {
      queue.depth--;
      if (!queue.depth) this.queues.delete(key);
      release();
    }
  }
}

export class RateLimits {
  private readonly entries = new Map<string, { count: number; expires: number }>();
  private nextCleanup = 0;

  use(key: string, limit: number, window: number) {
    const now = Date.now();
    if (now >= this.nextCleanup) {
      for (const [entry, value] of this.entries) {
        if (value.expires <= now) this.entries.delete(entry);
      }
      this.nextCleanup = now + 10_000;
    }
    const current = this.entries.get(key);
    if (!current || current.expires <= now) {
      if (!current && this.entries.size >= 20_000) throw errors.limit();
      this.entries.set(key, { count: 1, expires: now + window });
      return;
    }
    if (current.count >= limit) throw errors.limit();
    current.count++;
  }
}

export type Keyset = { createdAt: Date; _id: Types.ObjectId };
export function encodeCursor(row: Keyset) {
  return Buffer.from(row.createdAt.toISOString() + ',' + row._id.toHexString()).toString('base64url');
}

export function pageQuery(query: unknown, max: number) {
  const { limit, cursor } = z.strictObject({
    limit: z.coerce.number().int().min(1).max(max).default(max),
    cursor: z.string().max(100).regex(/^[\w-]+$/).optional(),
  }).parse(query);
  if (!cursor) return { limit, where: {} };
  const parts = Buffer.from(cursor, 'base64url').toString().split(',');
  const date = z.iso.datetime().parse(parts[0]);
  const id = objectId.parse(parts[1]);
  if (parts.length !== 2 || encodeCursor({ createdAt: new Date(date), _id: id }) !== cursor) throw errors.invalid();
  const createdAt = new Date(date);
  return { limit, where: { $or: [{ createdAt: { $lt: createdAt } }, { createdAt, _id: { $lt: id } }] } };
}
