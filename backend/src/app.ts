import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { isAbsolute, join } from 'node:path';
import express, { type ErrorRequestHandler, type Request } from 'express';
import session from 'express-session';
import helmet from 'helmet';
import pino from 'pino';
import { Server } from 'socket.io';
import { z } from 'zod';
import { createAuth, type Actor } from './auth.js';
import { COOKIE_NAME, SESSION_LIFETIME, type Config } from './config.js';
import { createContacts, type Events } from './contacts.js';
import { createConversations } from './conversations.js';
import { AppError, equalSecret, errors, normalizedError, objectId, pairLock, RateLimits, SerialQueue } from './core.js';
import { openDatabase, type Id } from './db.js';
import { createMessages } from './messages.js';

export const logger = pino({ base: undefined, timestamp: pino.stdTimeFunctions.isoTime });
type SessionRequest = IncomingMessage & Pick<Request, 'session' | 'sessionID'>;
const time = () => new Date().toISOString();
const room = (id: Id) => 'user:' + id.toHexString();
const typingInput = z.strictObject({ conversationId: objectId });
const cookieOptions = (config: Config) => ({ path: '/', httpOnly: true, sameSite: 'lax' as const, secure: config.NODE_ENV === 'production' });

export async function createApplication(config: Config) {
  if (config.STATIC_DIR && (!isAbsolute(config.STATIC_DIR) || !existsSync(join(config.STATIC_DIR, 'index.html')))) {
    throw new Error('STATIC_DIR must be an absolute path containing the frontend build');
  }
  const db = await openDatabase(config);
  const app = express();
  const server = createServer(app);
  const limiter = new RateLimits();
  const queue = new SerialQueue();
  const sockets = new Map<string, Set<string>>();
  const online = new Map<string, number>();
  const pendingOffline = new Map<string, NodeJS.Timeout>();
  const cleanupTimers = new Set<NodeJS.Timeout>();
  app.disable('x-powered-by');
  if (config.TRUST_PROXY_HOPS) app.set('trust proxy', config.TRUST_PROXY_HOPS);

  const sessionMiddleware = session({ name: COOKIE_NAME, secret: config.SESSION_SECRET,
    store: db.store, resave: false, saveUninitialized: false, rolling: false,
    cookie: { ...cookieOptions(config), maxAge: SESSION_LIFETIME } });
  const io = new Server(server, {
    maxHttpBufferSize: 16 * 1024, connectTimeout: 8000, serveClient: false,
    allowRequest: (req, callback) => {
      try {
        limiter.use('engine:' + req.socket.remoteAddress, 120, 60_000);
        const origin = req.headers.origin;
        const polling = new URL(req.url ?? '/', config.APP_ORIGIN).searchParams.get('transport') === 'polling';
        const cookie = req.headers.cookie?.split(';').some(value => value.trimStart().startsWith(COOKIE_NAME + '='));
        callback(null, io.engine.clientsCount < 400 && Boolean(cookie) && (origin === config.APP_ORIGIN ||
          (!origin && polling && req.headers['sec-fetch-site'] !== 'cross-site')));
      } catch { callback(null, false); }
    },
  });
  const events: Events = {
    contacts: users => {
      if (users.length) io.to(users.map(room)).emit('contacts:changed', {});
    },
    conversation: (users, id, reason) => {
      if (users.length) io.to(users.map(room)).emit('conversation:changed', { conversationId: id.toHexString(), reason, serverNow: time() });
    },
    typing: (users, id, user, active) => {
      if (users.length) io.to(users.map(room)).emit('typing:changed',
        { conversationId: id.toHexString(), userId: user.toHexString(), isTyping: active, serverNow: time() });
    },
  };
  const contacts = createContacts(db.models, queue, limiter, events, id => online.has(String(id)) || pendingOffline.has(String(id)));
  const conversations = createConversations(db.models, queue, limiter, contacts, events);
  const messages = createMessages(db.models, conversations, limiter, events);

  async function broadcastPresence(user: Id, connected: boolean) {
    const edges = await contacts.acceptedEdges(user);
    await Promise.all(contacts.others(edges, user).map(other => queue.run(pairLock(user, other), async () => {
      if (!await contacts.accepted(user, other)) return;
      const people = await db.models.User.find({ _id: { $in: [user, other] }, presenceEnabled: true }).select('_id').lean();
      if (people.length !== 2 || (online.has(String(user)) || pendingOffline.has(String(user))) !== connected) return;
      io.to(room(other)).emit('presence:changed', { userId: String(user), online: connected, serverNow: time() });
    })));
  }

  function disconnect(id: string) {
    for (const socket of sockets.get(id) ?? []) io.sockets.sockets.get(socket)?.disconnect(true);
  }

  let auth: Awaited<ReturnType<typeof createAuth>>;
  try {
    auth = await createAuth(config, db, limiter, queue, disconnect, async id => {
      const edges = await contacts.acceptedEdges(id);
      events.contacts([id, ...contacts.others(edges, id)]);
    });
  } catch (error) {
    await db.connection.close();
    throw error;
  }

  io.engine.use((req: IncomingMessage, res: ServerResponse, next: (error?: unknown) => void) => {
    if (new URL(req.url ?? '/', config.APP_ORIGIN).searchParams.has('sid')) return next();
    sessionMiddleware(req as unknown as Request, res as unknown as express.Response, next);
  });

  io.use(async (socket, next) => {
    try {
      const request = socket.request as SessionRequest;
      const stored = await auth.loadSession(request.sessionID);
      if (!stored.csrfToken || !equalSecret(socket.handshake.auth.csrfToken, stored.csrfToken)) throw errors.unauthorized();
      socket.data.identity = { id: request.sessionID, user: objectId.parse(stored.userId), expires: stored.absoluteExpiry! };
      next();
    } catch { next(new Error('UNAUTHENTICATED')); }
  });

  io.on('connection', socket => {
    const { id: sid, user, expires } = socket.data.identity as { id: string; user: Id; expires: number };
    const registered = sockets.get(sid) ?? new Set<string>();
    if (registered.size >= 6) { socket.disconnect(true); return; }
    registered.add(socket.id);
    sockets.set(sid, registered);
    const key = user.toHexString();
    const who: Actor = { userId: user, assert: async () => {
      if ((await auth.loadSession(sid)).userId !== key) throw errors.unauthorized();
    } };
    socket.join(room(user));
    const offline = pendingOffline.get(key);
    if (offline) { clearTimeout(offline); cleanupTimers.delete(offline); }
    pendingOffline.delete(key);
    const previousCount = online.get(key) ?? 0;
    online.set(key, previousCount + 1);
    if (!previousCount && !offline) void broadcastPresence(user, true).catch(() => logger.warn({ event: 'presence_update_failed' }));
    const expiry = setTimeout(() => socket.disconnect(true), Math.max(0, expires - Date.now()));
    const typing = new Map<string, NodeJS.Timeout>();

    function operation(event: string, handler: (input: unknown) => Promise<unknown>) {
      socket.on(event, async (input: unknown, ack: unknown) => {
        if (typeof ack !== 'function') return;
        const requestId = randomUUID();
        try {
          limiter.use('socket:user:' + key, 240, 60_000);
          await who.assert();
          const data = await handler(input);
          if (data && typeof data === 'object' && 'expiresAt' in data && data.expiresAt instanceof Date && +data.expiresAt <= Date.now()) {
            throw errors.expired();
          }
          ack({ ok: true, data, serverNow: time() });
        } catch (error) {
          const failure = normalizedError(error);
          if (failure.status >= 500) logger.warn({ event: 'socket_failure', requestId, code: failure.code });
          ack({ ok: false, error: { code: failure.code, message: failure.message }, serverNow: time() });
          if (failure.status === 401) socket.disconnect(true);
        }
      });
    }

    function typingState(input: unknown, active: boolean) {
      const { conversationId } = typingInput.parse(input);
      limiter.use('typing:' + key, 40, 60_000);
      return conversations.access(who, conversationId, async thread => {
        const recipients = thread.members.filter(member => !member.userId.equals(user)).map(member => member.userId);
        const threadKey = String(conversationId);
        const oldTimer = typing.get(threadKey);
        if (oldTimer) clearTimeout(oldTimer);
        typing.delete(threadKey);
        events.typing(recipients, conversationId, user, active);
        if (active) {
          typing.set(threadKey, setTimeout(() => {
            typing.delete(threadKey);
            void conversations.access(who, conversationId, async current => {
              events.typing(current.members.filter(row => !row.userId.equals(user)).map(row => row.userId), conversationId, user, false);
            }).catch(() => {});
          }, 3000));
        }
        return {};
      });
    }

    operation('message:send', input => messages.send(who, input));
    operation('message:edit', input => messages.change(who, input, true));
    operation('message:delete', input => messages.change(who, input, false));
    operation('message:delivered', input => messages.receipt(who, input, false));
    operation('message:read', input => messages.receipt(who, input, true));
    operation('typing:start', input => typingState(input, true));
    operation('typing:stop', input => typingState(input, false));
    socket.on('disconnect', () => {
      clearTimeout(expiry);
      for (const timer of typing.values()) clearTimeout(timer);
      registered.delete(socket.id);
      if (!registered.size) sockets.delete(sid);
      const remaining = (online.get(key) ?? 1) - 1;
      if (remaining > 0) { online.set(key, remaining); return; }
      online.delete(key);
      const timer = setTimeout(() => {
        pendingOffline.delete(key);
        cleanupTimers.delete(timer);
        if (online.has(key)) return;
        void db.models.User.updateOne({ _id: user, lastSeenEnabled: true, presenceEnabled: true },
          { $set: { lastSeenAt: new Date() } }).then(() => broadcastPresence(user, false))
          .catch(() => logger.warn({ event: 'presence_update_failed' }));
      }, 650);
      pendingOffline.set(key, timer);
      cleanupTimers.add(timer);
    });
    // Close the handshake/logout race before this connection can remain authorized.
    void who.assert().catch(() => socket.disconnect(true));
  });

  const secure = config.NODE_ENV === 'production';
  app.use(helmet({
    strictTransportSecurity: secure ? undefined : false,
    contentSecurityPolicy: { directives: {
      defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'"], imgSrc: ["'self'", 'data:'],
      connectSrc: ["'self'", config.APP_ORIGIN.replace(/^http/, 'ws')],
      upgradeInsecureRequests: secure ? [] : null,
    } },
  }));
  app.use((req, res, next) => {
    res.locals.requestId = randomUUID();
    res.setHeader('X-Request-Id', res.locals.requestId);
    if (req.path.startsWith('/api') || req.path.startsWith('/health')) res.setHeader('Cache-Control', 'no-store');
    next();
  });
  const response = (res: express.Response, data: unknown, status = 200) => res.status(status).json({ data, serverNow: time() });

  app.get('/health/live', (_req, res) => response(res, { live: true }));
  app.get('/health/ready', async (_req, res) => {
    await db.database.command({ ping: 1 });
    response(res, { ready: true });
  });

  const api = express.Router();
  api.use((req, _res, next) => {
    limiter.use('http:' + req.ip, 900, 60_000);
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.get('Origin') !== config.APP_ORIGIN) {
      throw new AppError(403, 'ORIGIN_INVALID', 'The request origin is not allowed.');
    }
    next();
  });
  api.use(express.json({ limit: '12kb' }), sessionMiddleware);
  api.use((req, _res, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) &&
      (!req.session.csrfToken || !equalSecret(req.get('X-CSRF-Token'), req.session.csrfToken))) {
      throw new AppError(403, 'CSRF_INVALID', 'Refresh the session and try again.');
    }
    next();
  });

  api.get('/auth/csrf', async (req, res) => response(res, await auth.csrf(req)));
  api.post('/auth/register', async (req, res) => response(res, await auth.register(req), 201));
  api.post('/auth/login', async (req, res) => response(res, await auth.login(req)));
  api.post('/auth/logout', async (req, res) => {
    await auth.actor(req).assert();
    const result = await auth.logout(req);
    res.clearCookie(COOKIE_NAME, cookieOptions(config));
    response(res, result);
  });
  api.use(async (req, res, next) => {
    const who = auth.actor(req);
    await who.assert();
    res.locals.actor = who;
    next();
  });

  type Endpoint = (who: Actor, req: Request) => Promise<unknown>;
  function endpoint(action: Endpoint, status = 200) {
    return async (req: Request, res: express.Response) => {
      const who: Actor = res.locals.actor;
      const result = await action(who, req);
      response(res, result, status);
    };
  }
  const id = (req: Request) => objectId.parse(req.params.id);
  const user = (req: Request) => objectId.parse(req.params.userId);
  api.get('/auth/me', endpoint(who => auth.me(who)));
  api.patch('/profile', endpoint((who, req) => auth.updateProfile(who, req.body)));
  api.get('/users/find', endpoint((who, req) => contacts.find(who, req.query)));
  api.get('/contacts', endpoint(who => contacts.list(who)));
  api.post('/contacts/requests', endpoint((who, req) => contacts.request(who, req.body), 201));
  for (const action of ['accept', 'decline', 'block', 'unblock'] as const) {
    api.post('/contacts/:id/' + action, endpoint((who, req) => contacts.change(who, id(req), action)));
  }
  api.get('/conversations', endpoint((who, req) => conversations.list(who, req.query)));
  api.get('/conversations/invites', endpoint(who => conversations.invitations(who)));
  api.post('/conversations/direct', endpoint((who, req) => conversations.direct(who, req.body)));
  api.post('/conversations/groups', endpoint((who, req) => conversations.createGroup(who, req.body), 201));
  api.get('/conversations/:id', endpoint((who, req) => conversations.details(who, id(req))));
  api.patch('/conversations/:id', endpoint((who, req) => conversations.change(who, id(req), req.body)));
  api.post('/conversations/:id/invites', endpoint((who, req) => conversations.invite(who, id(req), req.body), 201));
  api.post('/conversations/:id/accept', endpoint((who, req) => conversations.answer(who, id(req), true)));
  api.post('/conversations/:id/decline', endpoint((who, req) => conversations.answer(who, id(req), false)));
  api.patch('/conversations/:id/members/:userId', endpoint((who, req) => conversations.setRole(who, id(req), user(req), req.body)));
  api.delete('/conversations/:id/members/:userId', endpoint((who, req) => conversations.remove(who, id(req), user(req))));
  api.get('/conversations/:id/messages', endpoint((who, req) => messages.history(who, id(req), req.query)));
  api.use(() => { throw errors.missing(); });
  app.use('/api', api);
  app.use(['/health', '/socket.io'], () => { throw errors.missing(); });

  if (config.STATIC_DIR) {
    const staticDir = config.STATIC_DIR;
    app.use('/assets', express.static(join(staticDir, 'assets'), { immutable: true, maxAge: '1y', fallthrough: false }));
    app.use(express.static(staticDir, { index: false, maxAge: 0, setHeaders: (res, file) => {
      if (file === join(staticDir, 'index.html')) res.setHeader('Cache-Control', 'no-store');
    } }));
    app.get('/{*path}', (_req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.sendFile(join(staticDir, 'index.html'));
    });
  }
  app.use(() => { throw errors.missing(); });
  const handleError: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) { next(error); return; }
    const failure = normalizedError(error);
    const requestId = res.locals.requestId;
    if (failure.status >= 500) logger.warn({ event: 'http_failure', code: failure.code, requestId });
    res.status(failure.status).json({ error: { code: failure.code, message: failure.message, requestId }, serverNow: time() });
  };
  app.use(handleError);

  return { app, server, db, async close() {
    await io.close();
    for (const timer of cleanupTimers) clearTimeout(timer);
    await db.connection.close();
  } };
}
