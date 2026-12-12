import { z } from 'zod';
import type { Actor } from './auth.js';
import { AppError, errors, objectId, pairKey, pairLock, sameId, username, type RateLimits, type SerialQueue } from './core.js';
import type { Contact, Id, Models, User } from './db.js';

export interface Events {
  contacts: (users: Id[]) => void;
  conversation: (users: Id[], conversation: Id, reason: string) => void;
  typing: (users: Id[], conversation: Id, user: Id, active: boolean) => void;
}

export function identity(user: Pick<User, '_id' | 'usernameNormalized' | 'displayName'>) {
  return { id: user._id.toHexString(), username: user.usernameNormalized, displayName: user.displayName };
}
const isAccepted = (contact: Contact | null) => contact?.state === 'Accepted' && contact.blockedBy.length === 0;

export function createContacts(models: Models, queue: SerialQueue, limiter: RateLimits, events: Events,
  isOnline: (id: Id) => boolean) {
  const byPair = (left: Id, right: Id) => models.Contact.findOne({ pairKey: pairKey(left, right) }).lean();
  const accepted = async (left: Id, right: Id) => isAccepted(await byPair(left, right));
  const acceptedEdges = (id: Id) => models.Contact.find({ userIds: id, state: 'Accepted', blockedBy: { $size: 0 } }).lean();
  const others = (rows: Contact[], id: Id) => rows.map(row => row.userIds.find(other => !sameId(other, id))!);
  const person = (user: User, visible: boolean) => ({
    ...identity(user),
    ...(visible && user.presenceEnabled ? { online: isOnline(user._id),
      lastSeenAt: user.lastSeenEnabled ? user.lastSeenAt : undefined } : {}),
  });

  async function list(who: Actor) {
    const rows = await models.Contact.find({ userIds: who.userId }).sort({ updatedAt: -1 }).limit(151).lean();
    const users = await models.User.find({ _id: { $in: others(rows, who.userId) } }).lean();
    const indexed = new Map(users.map(user => [String(user._id), user]));
    const self = await models.User.findById(who.userId).lean();
    return rows.flatMap(row => {
      const user = indexed.get(String(row.userIds.find(id => !sameId(id, who.userId))));
      const blockedByMe = row.blockedBy.some(id => sameId(id, who.userId));
      if (!user || (row.blockedBy.length && !blockedByMe)) return [];
      return [{ id: String(row._id), user: person(user, Boolean(isAccepted(row) && self?.presenceEnabled)),
        state: row.state, blockedByMe, incoming: !sameId(row.requesterId, who.userId) }];
    });
  }

  return {
    accepted, acceptedEdges, others, person,
    async find(who: Actor, input: unknown) {
      limiter.use('find:' + who.userId, 30, 60_000);
      const query = z.strictObject({ username }).parse(input);
      const user = await models.User.findOne({ usernameNormalized: query.username, status: 'Active' }).lean();
      if (!user || sameId(user._id, who.userId)) throw errors.missing();
      const edge = await byPair(who.userId, user._id);
      if (edge?.blockedBy.length) throw errors.missing();
      return identity(user);
    },
    list,
    async request(who: Actor, input: unknown) {
      const other = z.strictObject({ userId: objectId }).parse(input).userId;
      if (sameId(other, who.userId)) throw errors.invalid();
      limiter.use('contact:' + who.userId, 12, 60_000);
      return queue.run(pairLock(who.userId, other), () => queue.run('contact-capacity', async () => {
        if (!await models.User.exists({ _id: other, status: 'Active' })) throw errors.missing();
        const edge = await byPair(who.userId, other);
        if (edge?.blockedBy.length) throw errors.missing();
        if (edge && edge.state !== 'Declined') {
          throw new AppError(409, 'CONTACT_EXISTS', 'A relationship or request already exists.');
        }
        if (!edge) {
          const counts = await Promise.all([who.userId, other].map(userIds => models.Contact.countDocuments({ userIds })));
          if (counts.some(total => total >= 150)) throw new AppError(422, 'CONTACT_LIMIT', 'A contact limit was reached.');
        }
        await who.assert();
        const row = await models.Contact.findOneAndUpdate({ pairKey: pairKey(who.userId, other) },
          { $set: { userIds: [who.userId, other], requesterId: who.userId, state: 'Pending', blockedBy: [], updatedAt: new Date() } },
          { upsert: true, returnDocument: 'after' }).lean();
        events.contacts([who.userId, other]);
        return { id: String(row!._id) };
      }));
    },
    async change(who: Actor, id: Id, action: 'accept' | 'decline' | 'block' | 'unblock') {
      limiter.use('contact-change:' + who.userId, 30, 60_000);
      const original = await models.Contact.findOne({ _id: id, userIds: who.userId }).lean();
      if (!original) throw errors.missing();
      const [other] = others([original], who.userId);
      return queue.run(pairLock(who.userId, other), async () => {
        const row = await byPair(who.userId, other);
        if (!row) throw errors.missing();
        if (action === 'accept' || action === 'decline') {
          if (row.state !== 'Pending' || row.blockedBy.length || sameId(row.requesterId, who.userId)) throw errors.forbidden();
          row.state = action === 'accept' ? 'Accepted' : 'Declined';
        } else {
          if (action === 'unblock' && !row.blockedBy.some(user => sameId(user, who.userId))) throw errors.forbidden();
          row.blockedBy = row.blockedBy.filter(user => !sameId(user, who.userId));
          if (action === 'block') row.blockedBy.push(who.userId);
          row.state = 'Declined';
        }
        await who.assert();
        await models.Contact.updateOne({ _id: row._id },
          { $set: { state: row.state, blockedBy: row.blockedBy, updatedAt: new Date() } });
        events.contacts(row.userIds);
        return { id: String(row._id) };
      });
    },
  };
}
export type Contacts = ReturnType<typeof createContacts>;
