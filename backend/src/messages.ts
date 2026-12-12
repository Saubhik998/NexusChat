import { z } from 'zod';
import type { Actor } from './auth.js';
import { MESSAGE_LIFETIME } from './config.js';
import type { Events } from './contacts.js';
import { active, type Conversations } from './conversations.js';
import { AppError, content, encodeCursor, errors, objectId, pageQuery, sameId, type RateLimits } from './core.js';
import type { Conversation, Id, Message, Models } from './db.js';

const address = { conversationId: objectId, messageId: objectId };
const revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const sendInput = z.strictObject({ conversationId: objectId, clientMessageId: z.uuid(), clientAttemptAt: z.number().int().nonnegative(),
  content, replyToId: objectId.optional() });
const addressInput = z.strictObject(address);
const editInput = z.strictObject({ ...address, revision, content });
const deleteInput = z.strictObject({ ...address, revision });

export function messageDto(message: Message, thread: Conversation, actor: Id) {
  const own = sameId(message.senderId, actor);
  const eligible = own ? message.recipients.filter(receipt =>
    thread.members.some(member => sameId(member.userId, receipt.userId) && member.joinedAt <= message.createdAt)) :
    message.recipients.filter(receipt => sameId(receipt.userId, actor));
  const deliveredCount = eligible.filter(receipt => receipt.deliveredAt).length;
  const readCount = eligible.filter(receipt => receipt.readAt).length;
  return {
    id: String(message._id), conversationId: String(message.conversationId), senderId: String(message.senderId),
    createdAt: message.createdAt, expiresAt: message.expiresAt, revision: message.revision,
    content: message.content, replyToId: message.replyToId?.toHexString(),
    ...(own ? { deliveredCount, readCount, recipientCount: eligible.length } :
      { delivered: deliveredCount > 0, read: readCount > 0 }),
  };
}

export function createMessages(models: Models, conversations: Conversations, limiter: RateLimits, events: Events) {
  const collection = models.Message;
  const changed = (thread: Conversation, reason: string) =>
    events.conversation(thread.members.map(item => item.userId), thread._id, reason);

  return {
    history(who: Actor, conversationId: Id, query: unknown) {
      const { limit, where } = pageQuery(query, 50);
      limiter.use('history:' + who.userId, 240, 60_000);
      return conversations.access(who, conversationId, async (thread, member) => {
        const rows = await collection.find({ conversationId, ...active(member), ...where })
          .sort({ createdAt: -1, _id: -1 }).limit(limit + 1).lean();
        const references = rows.slice(0, limit).flatMap(row => row.replyToId ? [row.replyToId] : []);
        const originals = references.length ? await collection.find({
          _id: { $in: references }, conversationId, ...active(member),
        }).select('expiresAt').lean() : [];
        const deadlines = new Map(originals.map(row => [String(row._id), row.expiresAt]));
        await who.assert();
        const now = Date.now();
        return {
          items: rows.slice(0, limit).filter(row => +row.expiresAt > now).map(row => {
            const replyExpiresAt = row.replyToId && deadlines.get(String(row.replyToId));
            return { ...messageDto(row, thread, who.userId), replyExpiresAt: replyExpiresAt && +replyExpiresAt > now ? replyExpiresAt : undefined };
          }),
          nextCursor: rows.length > limit ? encodeCursor(rows[limit - 1]) : null,
        };
      });
    },
    async send(who: Actor, input: unknown) {
      const body = sendInput.parse(input);
      limiter.use('send-attempt:' + who.userId, 40, 60_000);
      return conversations.access(who, body.conversationId, async (thread, member) => {
        const key = { conversationId: thread._id, senderId: who.userId, clientMessageId: body.clientMessageId.toLowerCase() };
        const existing = await collection.findOne(key).lean();
        if (existing) {
          if (+existing.expiresAt <= Date.now() || existing.deletedAt || existing.createdAt < member.joinedAt) throw errors.expired();
          return messageDto(existing, thread, who.userId);
        }
        const assertAttempt = (now: number) => {
          if (body.clientAttemptAt < now - 60_000 || body.clientAttemptAt > now + 5000) {
            throw new AppError(422, 'STALE_ATTEMPT', 'The send window ended. Compose a new message to try again.');
          }
        };
        assertAttempt(Date.now());
        const reply = body.replyToId && await collection.findOne({
          _id: body.replyToId, conversationId: thread._id, ...active(member),
        }).select('expiresAt').lean();
        await who.assert();
        const now = new Date();
        assertAttempt(+now);
        if (body.replyToId && (!reply || reply.expiresAt <= now)) throw errors.expired();
        limiter.use('send:second:' + who.userId, 5, 1000);
        limiter.use('send:minute:' + who.userId, 20, 60_000);
        const row = await collection.create({
          ...key, content: body.content, replyToId: body.replyToId, createdAt: now,
          expiresAt: new Date(+now + MESSAGE_LIFETIME),
          recipients: thread.members.filter(item => !sameId(item.userId, who.userId)).map(item => ({ userId: item.userId })),
        });
        changed(thread, 'message');
        if (+row.expiresAt <= Date.now()) throw errors.expired();
        return messageDto(row, thread, who.userId);
      });
    },
    change(who: Actor, input: unknown, edit: boolean) {
      const body = edit ? editInput.parse(input) : deleteInput.parse(input);
      return conversations.access(who, body.conversationId, async (thread, member) => {
        const row = await collection.findOne({ _id: body.messageId, conversationId: thread._id, ...active(member) }).lean();
        if (!row) throw errors.expired();
        if (!sameId(row.senderId, who.userId)) throw errors.forbidden();
        if (row.revision !== body.revision) throw new AppError(409, 'STALE_REVISION', 'The message changed. Refresh and try again.');
        await who.assert();
        const now = new Date();
        const updated = await collection.findOneAndUpdate({
          _id: row._id, revision: body.revision, ...active(member, now),
        }, 'content' in body ? { $set: { content: body.content }, $inc: { revision: 1 } } : {
          $set: { deletedAt: now }, $unset: { content: 1, replyToId: 1 }, $inc: { revision: 1 },
        }, { returnDocument: 'after' }).lean();
        if (!updated || +updated.expiresAt <= Date.now()) throw errors.expired();
        changed(thread, edit ? 'edit' : 'delete');
        return edit ? messageDto(updated, thread, who.userId) : { id: String(updated._id), deleted: true, revision: updated.revision };
      });
    },
    receipt(who: Actor, input: unknown, read: boolean) {
      const { conversationId, messageId } = addressInput.parse(input);
      return conversations.access(who, conversationId, async (thread, member) => {
        const row = await collection.findOne({ _id: messageId, conversationId, ...active(member) }).lean();
        if (!row) throw errors.expired();
        const receipt = row.recipients.find(item => sameId(item.userId, who.userId));
        if (!receipt) throw errors.forbidden();
        if (read ? receipt.readAt : receipt.deliveredAt) {
          if (+row.expiresAt <= Date.now()) throw errors.expired();
          return { id: String(row._id), recorded: true };
        }
        await who.assert();
        const now = new Date();
        const condition = read ? 'readAt' : 'deliveredAt';
        const updated = await collection.updateOne({
          _id: row._id, ...active(member, now),
          recipients: { $elemMatch: { userId: who.userId, [condition]: { $exists: false } } },
        }, { $set: {
          'recipients.$.deliveredAt': receipt.deliveredAt ?? now,
          ...(read ? { 'recipients.$.readAt': now } : {}),
        } });
        if (!updated.modifiedCount || +row.expiresAt <= Date.now()) throw errors.expired();
        changed(thread, 'receipt');
        return { id: String(row._id), recorded: true };
      });
    },
  };
}
export type Messages = ReturnType<typeof createMessages>;
