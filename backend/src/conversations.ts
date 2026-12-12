import { z } from 'zod';
import type { Actor } from './auth.js';
import { identity, type Contacts, type Events } from './contacts.js';
import { AppError, encodeCursor, errors, groupLock, objectId, pageQuery, pairKey, pairLock, sameId, type RateLimits, type SerialQueue } from './core.js';
import type { Conversation, Id, Member, Message, Models } from './db.js';

const DAY = 86_400_000;
const groupName = z.string().trim().min(1).max(80);
export const active = (member: Member, now = new Date()) => ({
  expiresAt: { $gt: now }, deletedAt: { $exists: false }, createdAt: { $gte: member.joinedAt },
});
export const memberFor = (conversation: Conversation, id: Id) =>
  conversation.members.find(member => sameId(member.userId, id));

const changeSchema = z.strictObject({ name: groupName.optional(), muted: z.boolean().optional() })
  .refine(fields => fields.name !== undefined || fields.muted !== undefined);
const hasRole = (member: Member) => member.role === 'Owner' || member.role === 'Admin';

export function createConversations(models: Models, queue: SerialQueue, limiter: RateLimits, contacts: Contacts, events: Events) {
  const collection = models.Conversation;
  const find = (id: Id) => collection.findById(id).lean();

  async function access<T>(who: Actor, id: Id, operation: (thread: Conversation, member: Member) => Promise<T>) {
    const candidate = await find(id);
    const initialMember = candidate && memberFor(candidate, who.userId);
    if (!candidate || !initialMember) throw errors.missing();
    const other = candidate.members.find(member => !sameId(member.userId, who.userId));
    if (candidate.type === 'Direct' && !other) throw errors.missing();
    const lock = candidate.type === 'Direct' ? pairLock(who.userId, other!.userId) : groupLock(id);
    return queue.run(lock, async () => {
      const thread = await find(id);
      const member = thread && memberFor(thread, who.userId);
      if (!thread || !member || (thread.type === 'Direct' && !await contacts.accepted(who.userId, other!.userId))) {
        throw errors.missing();
      }
      await who.assert();
      return operation(thread, member);
    });
  }

  async function assertCapacity(id: Id) {
    if (await collection.countDocuments({ 'members.userId': id }) >= 50) {
      throw new AppError(422, 'CONVERSATION_LIMIT', 'The account has reached its conversation limit.');
    }
  }

  function groupOnly(thread: Conversation) {
    if (thread.type !== 'Group') throw errors.invalid();
  }

  async function describe(thread: Conversation, member: Member) {
    const people = await models.User.find({ _id: { $in: thread.members.map(row => row.userId) } }).lean();
    const indexed = new Map(people.map(user => [String(user._id), user]));
    const other = people.find(person => !sameId(person._id, member.userId));
    const self = indexed.get(String(member.userId));
    const direct = thread.type === 'Direct' && other ? contacts.person(other, Boolean(self?.presenceEnabled)) : undefined;
    return {
      id: String(thread._id), type: thread.type, name: thread.name ?? direct?.displayName ?? 'Direct chat',
      direct, role: member.role, muted: thread.mutedBy.some(user => sameId(user, member.userId)),
      createdAt: thread.createdAt, revision: thread.revision,
      members: thread.members.flatMap(row => {
        const user = indexed.get(String(row.userId));
        return user ? [{ ...identity(user), role: row.role }] : [];
      }),
    };
  }

  async function update(who: Actor, thread: Conversation, fields: Partial<Conversation>, removed?: Id) {
    await who.assert();
    await collection.updateOne({ _id: thread._id }, { $set: fields, $inc: { revision: 1 } });
    events.conversation((fields.members ?? thread.members).map(member => member.userId), thread._id, 'details');
    if (removed) events.contacts([removed]);
    return { id: String(thread._id) };
  }

  return {
    access,
    details: (who: Actor, id: Id) => access(who, id, async (thread, member) => {
      const dto = await describe(thread, member);
      await who.assert();
      return dto;
    }),
    async list(who: Actor, input: unknown) {
      const { limit, where } = pageQuery(input, 10);
      const edges = await contacts.acceptedEdges(who.userId);
      const rows = await collection.find({
        'members.userId': who.userId, ...where,
        $and: [{ $or: [{ type: 'Group' }, { directKey: { $in: edges.map(row => row.pairKey) } }] }],
      }).sort({ createdAt: -1, _id: -1 }).limit(limit + 1).lean();
      const list = await Promise.all(rows.slice(0, limit).map(async row => {
        try {
          return await access(who, row._id, async (thread, member) => {
            const query = { conversationId: row._id, ...active(member) };
            const [[result], dto] = await Promise.all([
              models.Message.aggregate<{
                latest: Pick<Message, '_id' | 'content' | 'createdAt' | 'expiresAt'>[];
                unread: Pick<Message, 'expiresAt'>[];
              }>([
                { $match: query }, { $sort: { createdAt: -1, _id: -1 } },
                { $facet: {
                  latest: [{ $limit: 1 }, { $project: { content: 1, createdAt: 1, expiresAt: 1 } }],
                  unread: [{ $match: { recipients: { $elemMatch: { userId: who.userId, readAt: { $exists: false } } } } },
                    { $project: { _id: 0, expiresAt: 1 } }],
                } },
              ]),
              describe(thread, member),
            ]);
            await who.assert();
            return { ...dto, preview: result?.latest[0] ?? null, unreadDeadlines: result?.unread.map(item => item.expiresAt) ?? [] };
          });
        } catch (error) {
          if (error instanceof AppError && error.status === 404) return null;
          throw error;
        }
      }));
      await who.assert();
      const now = Date.now();
      return {
        items: list.flatMap(row => {
          if (!row) return [];
          const unreadDeadlines = row.unreadDeadlines.filter(time => +time > now);
          return [{ ...row, preview: row.preview && +row.preview.expiresAt > now ? {
            id: String(row.preview._id), text: row.preview.content?.slice(0, 120),
            createdAt: row.preview.createdAt, expiresAt: row.preview.expiresAt,
          } : null, unreadDeadlines, unreadCount: unreadDeadlines.length }];
        }),
        nextCursor: rows.length > limit ? encodeCursor(rows[limit - 1]) : null,
      };
    },
    async direct(who: Actor, input: unknown) {
      const other = z.strictObject({ userId: objectId }).parse(input).userId;
      if (sameId(other, who.userId)) throw errors.invalid();
      return queue.run(pairLock(who.userId, other), () => queue.run('conversation-capacity', async () => {
        if (!await contacts.accepted(who.userId, other)) throw errors.missing();
        const directKey = pairKey(who.userId, other);
        const found = await collection.findOne({ type: 'Direct', directKey }).lean();
        if (found) return { id: String(found._id) };
        await Promise.all([assertCapacity(who.userId), assertCapacity(other)]);
        await who.assert();
        const now = new Date();
        const thread = await collection.create({ type: 'Direct', directKey, createdAt: now,
          members: [who.userId, other].map(userId => ({ userId, joinedAt: now, role: 'Member' })) });
        events.conversation([who.userId, other], thread._id, 'created');
        return { id: String(thread._id) };
      }));
    },
    async createGroup(who: Actor, input: unknown) {
      const { name } = z.strictObject({ name: groupName }).parse(input);
      limiter.use('group-create:' + who.userId, 8, 60_000);
      return queue.run('conversation-capacity', async () => {
        await assertCapacity(who.userId);
        await who.assert();
        const now = new Date();
        const thread = await collection.create({ type: 'Group', name, createdAt: now,
          members: [{ userId: who.userId, joinedAt: now, role: 'Owner' }] });
        events.conversation([who.userId], thread._id, 'created');
        return { id: String(thread._id) };
      });
    },
    async invitations(who: Actor) {
      const rows = await collection.find({ pendingInvites: { $elemMatch: {
        userId: who.userId, expiresAt: { $gt: new Date() },
      } } }).sort({ createdAt: -1 }).limit(50).lean();
      const invites = await Promise.all(rows.map(row => queue.run(groupLock(row._id), async () => {
        const current = await find(row._id);
        const invite = current?.pendingInvites.find(item => sameId(item.userId, who.userId) && +item.expiresAt > Date.now());
        if (!current || !invite || !memberFor(current, invite.invitedBy)) return [];
        return queue.run(pairLock(who.userId, invite.invitedBy), async () => {
          if (!await contacts.accepted(who.userId, invite.invitedBy)) return [];
          const inviter = await models.User.findById(invite.invitedBy).lean();
          return inviter && +invite.expiresAt > Date.now() ?
            [{ id: String(current._id), name: current.name, inviter: identity(inviter), expiresAt: invite.expiresAt }] : [];
        });
      })));
      await who.assert();
      return invites.flat().filter(invite => +invite.expiresAt > Date.now());
    },
    change(who: Actor, id: Id, input: unknown) {
      const fields = changeSchema.parse(input);
      return access(who, id, async (thread, member) => {
        if (fields.name !== undefined && (thread.type !== 'Group' || !hasRole(member))) throw errors.forbidden();
        const updateFields: Partial<Conversation> = {};
        if (fields.name !== undefined) updateFields.name = fields.name;
        if (fields.muted !== undefined) {
          updateFields.mutedBy = thread.mutedBy.filter(user => !sameId(user, who.userId));
          if (fields.muted) updateFields.mutedBy.push(who.userId);
        }
        return update(who, thread, updateFields);
      });
    },
    invite(who: Actor, id: Id, input: unknown) {
      const { userId } = z.strictObject({ userId: objectId }).parse(input);
      limiter.use('group-invite:' + who.userId, 16, 60_000);
      return access(who, id, async (thread, member) => {
        groupOnly(thread);
        if (!hasRole(member)) throw errors.forbidden();
        if (memberFor(thread, userId)) throw new AppError(409, 'ALREADY_MEMBER', 'That contact is already a member.');
        return queue.run(pairLock(who.userId, userId), async () => {
          if (!await contacts.accepted(who.userId, userId)) throw errors.missing();
          const pendingInvites = thread.pendingInvites.filter(invite => +invite.expiresAt > Date.now());
          if (pendingInvites.some(invite => sameId(invite.userId, userId))) {
            throw new AppError(409, 'INVITE_EXISTS', 'An invitation has already been sent.');
          }
          if (pendingInvites.length >= 20 || thread.members.length >= 20) throw new AppError(422, 'GROUP_LIMIT', 'The group is full.');
          pendingInvites.push({ userId, invitedBy: who.userId, expiresAt: new Date(Date.now() + DAY) });
          const result = await update(who, thread, { pendingInvites });
          events.contacts([userId]);
          return result;
        });
      });
    },
    async answer(who: Actor, id: Id, accept: boolean) {
      limiter.use('group-answer:' + who.userId, 30, 60_000);
      return queue.run(groupLock(id), async () => {
        const thread = await find(id);
        const pending = thread?.pendingInvites.filter(item => +item.expiresAt > Date.now());
        const invite = pending?.find(item => sameId(item.userId, who.userId));
        if (!thread || !invite || !memberFor(thread, invite.invitedBy)) throw errors.missing();
        const pendingInvites = pending!.filter(item => !sameId(item.userId, who.userId));
        if (!accept) return update(who, thread, { pendingInvites }, who.userId);
        return queue.run(pairLock(who.userId, invite.invitedBy), () => queue.run('conversation-capacity', async () => {
          if (!await contacts.accepted(who.userId, invite.invitedBy)) throw errors.missing();
          if (thread.members.length >= 20) throw new AppError(422, 'GROUP_LIMIT', 'The group is full.');
          await assertCapacity(who.userId);
          if (+invite.expiresAt <= Date.now()) throw errors.missing();
          return update(who, thread, { pendingInvites, members: [
            ...thread.members, { userId: who.userId, role: 'Member', joinedAt: new Date() },
          ] }, who.userId);
        }));
      });
    },
    remove(who: Actor, id: Id, userId: Id) {
      return access(who, id, async (thread, member) => {
        groupOnly(thread);
        const target = memberFor(thread, userId);
        if (!target) throw errors.missing();
        if (target.role === 'Owner' || (!sameId(who.userId, userId) &&
          (member.role === 'Member' || (member.role === 'Admin' && target.role !== 'Member')))) throw errors.forbidden();
        const invalidated = thread.pendingInvites.filter(invite => sameId(invite.invitedBy, userId)).map(invite => invite.userId);
        const result = await update(who, thread, {
          members: thread.members.filter(row => !sameId(row.userId, userId)),
          mutedBy: thread.mutedBy.filter(user => !sameId(user, userId)),
          pendingInvites: thread.pendingInvites.filter(invite => !sameId(invite.invitedBy, userId)),
        }, userId);
        events.contacts(invalidated);
        return result;
      });
    },
    setRole(who: Actor, id: Id, userId: Id, input: unknown) {
      const { role } = z.strictObject({ role: z.enum(['Admin', 'Member']) }).parse(input);
      return access(who, id, async (thread, member) => {
        groupOnly(thread);
        const target = memberFor(thread, userId);
        if (!target) throw errors.missing();
        if (member.role !== 'Owner' || target.role === 'Owner') throw errors.forbidden();
        return update(who, thread, { members: thread.members.map(row => sameId(row.userId, userId) ? { ...row, role } : row) });
      });
    },
  };
}
export type Conversations = ReturnType<typeof createConversations>;
