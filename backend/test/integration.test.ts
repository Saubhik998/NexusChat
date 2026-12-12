import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Types } from 'mongoose';
import request from 'supertest';
import { io, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApplication } from '../src/app.js';
import { MESSAGE_LIFETIME, parseConfig } from '../src/config.js';

const origin = 'http://localhost:5173';
const password = 'correct-horse-battery-staple';
const dbName = 'nexuschat_test_' + randomUUID().replaceAll('-', '');
const configured = new URL(process.env.MONGO_URI ?? 'mongodb://127.0.0.1:27017/nexuschat_test_local');
if (!/^\/nexuschat_test_[a-zA-Z0-9_]+$/.test(configured.pathname) || !['127.0.0.1', 'localhost', '[::1]'].includes(configured.hostname)) {
  throw new Error('The integration suite requires a loopback MongoDB URI with an explicit nexuschat_test_ database.');
}
configured.pathname = '/' + dbName;
let runtime: Awaited<ReturnType<typeof createApplication>>;
let url: string;
const sockets = new Set<Socket>();
type Account = { id: string; cookie: string; csrf: string };
type Ack = {
  ok: boolean; error?: { code: string };
  data?: { id: string; content?: string; expiresAt?: string; createdAt?: string; readCount?: number; revision?: number };
};
function emit(socket: Socket, event: string, body: object): Promise<Ack> {
  return socket.timeout(4000).emitWithAck(event, body);
}
function once<T>(socket: Socket, event: string, predicate: (value: T) => boolean = () => true): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.off(event, listener); reject(new Error('Timed out waiting for ' + event)); }, 5000);
    function listener(value: T) {
      if (!predicate(value)) return;
      clearTimeout(timer);
      socket.off(event, listener);
      resolve(value);
    }
    socket.on(event, listener);
  });
}
function socketFor(account: Account, options: { origin?: string; csrf?: string } = {}) {
  const socket = io(url, { forceNew: true, autoConnect: false, reconnection: false, transports: ['websocket'],
    extraHeaders: { Cookie: account.cookie, Origin: options.origin ?? origin }, auth: { csrfToken: options.csrf ?? account.csrf } });
  sockets.add(socket);
  return socket;
}
async function connect(account: Account) {
  const socket = socketFor(account);
  const connected = once(socket, 'connect');
  socket.connect();
  await connected;
  return socket;
}
function cookie(headers: Record<string, unknown>) {
  return (headers['set-cookie'] as string[])[0].split(';')[0];
}
async function anonymous() {
  const response = await request(runtime.server).get('/api/auth/csrf').expect(200);
  return { cookie: cookie(response.headers), csrf: response.body.data.csrfToken as string };
}
function signup(username: string, email = username + '@example.com') {
  return { username, email, displayName: username, password };
}
async function register(username: string): Promise<Account> {
  const session = await anonymous();
  const response = await request(runtime.server).post('/api/auth/register').set('Origin', origin)
    .set('Cookie', session.cookie).set('X-CSRF-Token', session.csrf).send(signup(username)).expect(201);
  expect(cookie(response.headers)).not.toBe(session.cookie);
  return { cookie: cookie(response.headers), csrf: response.body.data.csrfToken, id: response.body.data.user.id };
}
function call(account: Account, method: 'get' | 'post' | 'patch' | 'delete', path: string, body?: object) {
  const response = request(runtime.server)[method]('/api' + path).set('Cookie', account.cookie).set('Origin', origin)
    .set('X-CSRF-Token', account.csrf);
  return body ? response.send(body) : response;
}
async function friendship(alice: Account, bob: Account) {
  const response = await call(alice, 'post', '/contacts/requests', { userId: bob.id }).expect(201);
  const id = response.body.data.id as string;
  await call(alice, 'post', '/contacts/' + id + '/accept').expect(403);
  await call(bob, 'post', '/contacts/' + id + '/accept').expect(200);
  return id;
}
const sendAttempt = (conversationId: string, content = 'Temporary test message') =>
  ({ conversationId, content, clientAttemptAt: Date.now(), clientMessageId: randomUUID() });

beforeAll(async () => {
  runtime = await createApplication(parseConfig({ NODE_ENV: 'test', APP_ORIGIN: origin,
    MONGO_URI: configured.toString(), SESSION_SECRET: randomBytes(48).toString('hex') }));
  await new Promise<void>(resolve => { runtime.server.listen(0, '127.0.0.1', resolve); });
  const address = runtime.server.address() as { port: number };
  url = 'http://127.0.0.1:' + address.port;
});
afterAll(async () => {
  for (const socket of sockets) socket.disconnect();
  if (!runtime) return;
  try {
    if (runtime.db.database.databaseName === dbName && /^nexuschat_test_[a-f0-9]{32}$/.test(dbName)) {
      await runtime.db.database.dropDatabase();
    }
  } finally { await runtime.close(); }
});

describe('real MongoDB and Socket.IO', () => {
  it('uses rotating sessions, strict origin and CSRF, generic login errors and revocation', async () => {
    await request(runtime.server).get('/health/ready').expect(200);
    const anon = await anonymous();
    await request(runtime.server).post('/api/auth/register').set('Cookie', anon.cookie).set('Origin', origin)
      .send(signup('auth_user')).expect(403);
    await request(runtime.server).post('/api/auth/register').set('Cookie', anon.cookie).set('Origin', 'https://other.example')
      .set('X-CSRF-Token', anon.csrf).send(signup('auth_user')).expect(403);
    const user = await register('auth_user');
    await call(user, 'get', '/auth/me').expect('Cache-Control', 'no-store').expect(200);
    await call(user, 'post', '/auth/register', signup('auth_user', 'other@example.com')).expect(409);
    await call(user, 'post', '/auth/register', signup('different_user', 'auth_user@example.com')).expect(409);
    const fresh = await anonymous();
    const login = (email: string, attempt: string) => request(runtime.server).post('/api/auth/login').set('Origin', origin)
      .set('Cookie', fresh.cookie).set('X-CSRF-Token', fresh.csrf).send({ email, password: attempt });
    const wrong = await login('auth_user@example.com', 'wrong-but-long-enough').expect(401);
    const unknown = await login('missing@example.com', 'wrong-but-long-enough').expect(401);
    expect(wrong.body.error.message).toBe(unknown.body.error.message);
    const loginResult = await login('auth_user@example.com', password).expect(200);
    expect(loginResult.headers['set-cookie'][0]).toContain('HttpOnly');
    expect(loginResult.headers['set-cookie'][0]).toContain('SameSite=Lax');
    const badOrigin = socketFor(user, { origin: 'https://other.example' });
    const noHandshake = once(badOrigin, 'connect_error');
    badOrigin.connect();
    await noHandshake;
    const badCsrf = socketFor(user, { csrf: 'bad' });
    const denied = once<Error>(badCsrf, 'connect_error');
    badCsrf.connect();
    expect((await denied).message).toBe('UNAUTHENTICATED');
    const live = await connect(user);
    const disconnected = once(live, 'disconnect');
    await call(user, 'post', '/auth/logout').expect(200);
    await disconnected;
    await call(user, 'get', '/auth/me').expect(401);
    const secondCookie = cookie(loginResult.headers);
    const stored = await runtime.db.database.collection('sessions').findOne({ 'session.userId': user.id });
    expect(stored).toBeTruthy();
    await runtime.db.database.collection('sessions').updateOne({ _id: stored!._id }, { $set: { 'session.absoluteExpiry': Date.now() - 10 } });
    await call({ ...user, cookie: secondCookie }, 'get', '/auth/me').expect(401);
  });

  it('persists once, sends metadata-only changes, enforces revisions, receipts, block and logical expiry', async () => {
    const alice = await register('direct_alice');
    const bob = await register('direct_bob');
    const charlie = await register('direct_charlie');
    await call(alice, 'post', '/conversations/direct', { userId: bob.id }).expect(404);
    const contact = await friendship(alice, bob);
    const input = await call(alice, 'post', '/conversations/direct', { userId: bob.id }).expect(200);
    const id = input.body.data.id as string;
    const [a, b, c] = await Promise.all([connect(alice), connect(bob), connect(charlie)]);
    const notification = once<{ conversationId: string; reason: string }>(b, 'conversation:changed', event => event.reason === 'message');
    const body = sendAttempt(id);
    const [first, duplicate] = await Promise.all([emit(a, 'message:send', body), emit(a, 'message:send', body)]);
    expect(first.ok).toBe(true);
    expect(duplicate.data).toEqual(first.data);
    const messageId = first.data!.id;
    expect(+new Date(first.data!.expiresAt!) - +new Date(first.data!.createdAt!)).toBe(MESSAGE_LIFETIME);
    const notice = await notification;
    expect(Object.keys(notice).sort()).toEqual(['conversationId', 'reason', 'serverNow']);
    expect(notice.conversationId).toBe(id);
    expect(await runtime.db.models.Message.countDocuments({ clientMessageId: body.clientMessageId })).toBe(1);
    const unread = await call(bob, 'get', '/conversations').expect(200);
    expect(unread.body.data.items[0]).toMatchObject({ id, unreadCount: 1, preview: { id: messageId, text: body.content } });
    await call(charlie, 'get', '/conversations/' + id + '/messages').expect(404);
    expect((await emit(c, 'message:read', { conversationId: id, messageId })).ok).toBe(false);
    expect((await emit(a, 'message:read', { conversationId: id, messageId })).error?.code).toBe('FORBIDDEN');
    expect((await emit(b, 'message:read', { conversationId: id, messageId })).ok).toBe(true);
    expect((await emit(b, 'message:delivered', { conversationId: id, messageId })).ok).toBe(true);
    const receiptDoc = await runtime.db.models.Message.findById(messageId).lean();
    expect(receiptDoc?.recipients[0].deliveredAt).toEqual(receiptDoc?.recipients[0].readAt);
    const authorList = await call(alice, 'get', '/conversations/' + id + '/messages').expect(200);
    expect(authorList.body.data.items[0].readCount).toBe(1);
    const recipientList = await call(bob, 'get', '/conversations/' + id + '/messages').expect(200);
    expect(recipientList.body.data.items[0].read).toBe(true);
    const limits = await call(bob, 'get', '/conversations/' + id + '/messages?limit=51').expect(400);
    expect(limits.body.error.code).toBe('INVALID_INPUT');
    const edits = await Promise.all([
      emit(a, 'message:edit', { conversationId: id, messageId, revision: 0, content: 'Edited first value' }),
      emit(a, 'message:edit', { conversationId: id, messageId, revision: 0, content: 'Edited second value' }),
    ]);
    const edit = edits.filter(result => result.ok);
    const stale = edits.filter(result => !result.ok);
    expect(edit).toHaveLength(1);
    expect(stale).toHaveLength(1);
    expect(edit[0].data?.expiresAt).toBe(first.data?.expiresAt);
    expect(stale[0].error?.code).toBe('STALE_REVISION');
    const reply = await emit(b, 'message:send', { ...sendAttempt(id), replyToId: messageId });
    expect(reply.ok).toBe(true);
    const firstPage = await call(alice, 'get', '/conversations/' + id + '/messages?limit=1').expect(200);
    expect(firstPage.body.data.items[0]).toMatchObject({ id: reply.data?.id, replyToId: messageId, replyExpiresAt: first.data?.expiresAt });
    expect(firstPage.body.data.nextCursor).toBeTypeOf('string');
    const secondPage = await call(alice, 'get', '/conversations/' + id + '/messages?limit=1&cursor=' + firstPage.body.data.nextCursor).expect(200);
    expect(secondPage.body.data.items[0].id).toBe(messageId);
    const deleted = await emit(a, 'message:delete', { conversationId: id, messageId, revision: 1 });
    expect(deleted.ok).toBe(true);
    const tombstone = await runtime.db.models.Message.findById(messageId).lean();
    expect(tombstone?.content).toBeUndefined();
    expect(tombstone?.expiresAt.toISOString()).toBe(first.data?.expiresAt);
    expect((await emit(b, 'message:send', { ...sendAttempt(id), replyToId: messageId })).error?.code).toBe('MESSAGE_EXPIRED_OR_MISSING');
    expect((await emit(a, 'message:send', { ...sendAttempt(id), clientAttemptAt: Date.now() - 65_000 })).error?.code).toBe('STALE_ATTEMPT');

    const expired = new Types.ObjectId();
    const oneMinuteAgo = new Date(Date.now() - 60_000);
    await runtime.db.models.Message.collection.insertOne({
      _id: expired, conversationId: new Types.ObjectId(id), senderId: new Types.ObjectId(alice.id),
      clientMessageId: randomUUID(), createdAt: new Date(+oneMinuteAgo - MESSAGE_LIFETIME),
      expiresAt: oneMinuteAgo, content: 'Expired fixture', revision: 0, recipients: [{ userId: new Types.ObjectId(bob.id) }],
    });
    const afterExpiry = await call(bob, 'get', '/conversations/' + id + '/messages').expect(200);
    expect(afterExpiry.body.data.items.some((item: { id: string }) => item.id === String(expired))).toBe(false);
    expect((await emit(a, 'message:edit', { conversationId: id, messageId: String(expired), revision: 0, content: 'Too late' }))
      .error?.code).toBe('MESSAGE_EXPIRED_OR_MISSING');

    await call(bob, 'post', '/contacts/' + contact + '/block').expect(200);
    await call(alice, 'get', '/conversations/' + id).expect(404);
    expect((await emit(a, 'message:send', sendAttempt(id))).error?.code).toBe('NOT_FOUND');
    await call(alice, 'post', '/contacts/' + contact + '/unblock').expect(403);
    await call(bob, 'post', '/contacts/' + contact + '/unblock').expect(200);
    await call(alice, 'get', '/conversations/' + id).expect(404);
  });

  it('enforces explicit group invitations, role boundaries, and a fresh history cutoff on rejoin', async () => {
    const owner = await register('group_owner');
    const member = await register('group_member');
    const outsider = await register('group_outsider');
    const contact = await friendship(owner, member);
    const response = await call(owner, 'post', '/conversations/groups', { name: 'Test group' }).expect(201);
    const path = '/conversations/' + response.body.data.id;
    const ownerSocket = await connect(owner);
    const id = response.body.data.id as string;
    await call(owner, 'delete', path + '/members/' + owner.id).expect(403);
    await call(outsider, 'post', path + '/accept').expect(404);
    await call(owner, 'post', path + '/invites', { userId: member.id }).expect(201);
    const old = await emit(ownerSocket, 'message:send', sendAttempt(id, 'Before join'));
    await call(member, 'post', path + '/accept').expect(200);
    await call(member, 'patch', path, { name: 'Unauthorized rename' }).expect(403);
    let history = await call(member, 'get', path + '/messages').expect(200);
    expect(history.body.data.items).toEqual([]);
    const joined = await emit(ownerSocket, 'message:send', sendAttempt(id, 'After join'));
    history = await call(member, 'get', path + '/messages').expect(200);
    expect(history.body.data.items.map((item: { id: string }) => item.id)).toEqual([joined.data?.id]);
    expect(history.body.data.items[0].id).not.toBe(old.data?.id);
    await call(owner, 'patch', path + '/members/' + member.id, { role: 'Admin' }).expect(200);
    await call(member, 'patch', path, { name: 'Authorized rename', muted: true }).expect(200);
    await call(owner, 'delete', path + '/members/' + member.id).expect(200);
    await call(member, 'get', path + '/messages').expect(404);
    await call(owner, 'post', path + '/invites', { userId: member.id }).expect(201);
    await call(member, 'post', path + '/accept').expect(200);
    history = await call(member, 'get', path + '/messages').expect(200);
    expect(history.body.data.items).toEqual([]);
    await friendship(owner, outsider);
    const capacityFixtures = Array.from({ length: 18 }, () => ({
      userId: new Types.ObjectId(), role: 'Member' as const, joinedAt: new Date(),
    }));
    await runtime.db.models.Conversation.updateOne({ _id: id }, { $push: { members: { $each: capacityFixtures } } });
    const full = await call(owner, 'post', path + '/invites', { userId: outsider.id }).expect(422);
    expect(full.body.error.code).toBe('GROUP_LIMIT');
    await runtime.db.models.Conversation.updateOne({ _id: id },
      { $pull: { members: { userId: { $in: capacityFixtures.map(row => row.userId) } } } });
    await call(member, 'post', '/contacts/' + contact + '/block').expect(200);
    const message = await emit(ownerSocket, 'message:send', sendAttempt(id, 'Shared group still works'));
    expect(message.ok).toBe(true);
    history = await call(member, 'get', path + '/messages').expect(200);
    expect(history.body.data.items[0].id).toBe(message.data?.id);
  });

  it('exposes no successful ack when MongoDB rejects a message insert, and applies request limits', async () => {
    const user = await register('mongo_reject');
    const group = await call(user, 'post', '/conversations/groups', { name: 'Insert boundary' }).expect(201);
    const socket = await connect(user);
    const body = sendAttempt(group.body.data.id);
    await runtime.db.database.command({ collMod: 'messages', validator: { content: 'Never accepted by schema fixture' } });
    try {
      const reply = await emit(socket, 'message:send', body);
      expect(reply.ok).toBe(false);
      expect(reply.error?.code).toBe('SERVICE_UNAVAILABLE');
      expect(await runtime.db.models.Message.countDocuments({ clientMessageId: body.clientMessageId })).toBe(0);
    } finally {
      await runtime.db.database.command({ collMod: 'messages', validator: {} });
    }
    for (let attempt = 0; attempt < 30; attempt++) await call(user, 'get', '/users/find?username=missing_person').expect(404);
    await call(user, 'get', '/users/find?username=missing_person').expect(429);
  });

  it('observes physical Mongo TTL removal and a separate session TTL index', async () => {
    const indexes = await runtime.db.models.Message.collection.indexes();
    expect(indexes.find(index => index.name === 'ttl_messages')).toMatchObject({ key: { expiresAt: 1 }, expireAfterSeconds: 0 });
    expect((await runtime.db.database.collection('sessions').indexes()).find(index => index.name === 'expires_1'))
      .toMatchObject({ key: { expires: 1 }, expireAfterSeconds: 0 });
    const _id = new Types.ObjectId();
    const senderId = new Types.ObjectId();
    const expiresAt = new Date(Date.now() + 1500);
    await runtime.db.models.Message.collection.insertOne({ _id, senderId, conversationId: new Types.ObjectId(),
      clientMessageId: randomUUID(), expiresAt, createdAt: new Date(+expiresAt - MESSAGE_LIFETIME), revision: 0, content: 'TTL probe', recipients: [] });
    expect(await runtime.db.models.Message.exists({ _id })).toBeTruthy();
    const deadline = +expiresAt + 180_000;
    while (Date.now() < deadline && await runtime.db.models.Message.exists({ _id })) await delay(1000);
    expect(await runtime.db.models.Message.exists({ _id })).toBeNull();
    process.stdout.write('MongoDB TTL observed after ' + (Date.now() - +expiresAt) + ' ms from expiration\n');
  }, 190_000);
});
