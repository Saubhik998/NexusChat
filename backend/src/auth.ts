import { randomBytes } from 'node:crypto';
import argon2 from 'argon2';
import type { Request } from 'express';
import { z } from 'zod';
import type { Config } from './config.js';
import { SESSION_LIFETIME } from './config.js';
import { AppError, displayName, duplicate, email, equalSecret, errors, objectId, password, username, type RateLimits, type SerialQueue } from './core.js';
import type { Database, Id, User } from './db.js';

declare module 'express-session' {
  interface SessionData { userId?: string; csrfToken?: string; absoluteExpiry?: number }
}

export interface Actor {
  userId: Id;
  assert: () => Promise<void>;
}

export function csrfToken() {
  return randomBytes(32).toString('base64url');
}

export function ownProfile(user: User) {
  return { id: user._id.toHexString(), username: user.usernameNormalized, displayName: user.displayName,
    presenceEnabled: user.presenceEnabled, lastSeenEnabled: user.lastSeenEnabled };
}

const register = z.strictObject({ username, email, displayName, password, registrationCode: z.string().max(128).optional() });
const login = z.strictObject({ email, password });
const profile = z.strictObject({
  displayName: displayName.optional(), presenceEnabled: z.boolean().optional(), lastSeenEnabled: z.boolean().optional(),
}).refine(fields => Object.values(fields).some(value => value !== undefined));
const argonOptions = { type: argon2.argon2id as 2, memoryCost: 19_456, timeCost: 2, parallelism: 1 };

export function sessionOperation(action: (done: (error?: unknown) => void) => void) {
  return new Promise<void>((resolve, reject) => action(error => error ? reject(error) : resolve()));
}

export async function createAuth(config: Config, db: Database, limiter: RateLimits, queue: SerialQueue,
  disconnect: (id: string) => void, profileChanged: (id: Id) => Promise<void>) {
  const { models, store } = db;
  const dummyHash = await argon2.hash(csrfToken(), argonOptions);
  const sessions = db.database.collection<{ _id: string; expires: Date; session: { userId?: string } }>('sessions');
  let activeHashes = 0;

  async function hashOperation<T>(operation: () => Promise<T>) {
    if (activeHashes >= 6) throw errors.limit();
    activeHashes++;
    try { return await operation(); }
    finally { activeHashes--; }
  }

  async function loadSession(id: string) {
    const data = await new Promise<Express.Request['session'] | null | undefined>((resolve, reject) => {
      store.get(id, (error, session) => error ? reject(error) : resolve(session as Express.Request['session'] | null));
    });
    if (!data?.userId || !data.absoluteExpiry || data.absoluteExpiry <= Date.now()) throw errors.unauthorized();
    return data;
  }

  function actor(req: Request): Actor {
    const { userId, absoluteExpiry } = req.session;
    const sid = req.sessionID;
    if (!userId || !absoluteExpiry || absoluteExpiry <= Date.now()) throw errors.unauthorized();
    const id = objectId.parse(userId);
    return { userId: id, assert: async () => {
      if ((await loadSession(sid)).userId !== userId) throw errors.unauthorized();
    } };
  }

  async function establish(req: Request, user: User) {
    const userId = user._id.toHexString();
    return queue.run('session:' + userId, async () => {
      const previous = req.sessionID;
      await sessionOperation(done => req.session.regenerate(done));
      disconnect(previous);
      const excess = await sessions.find({ 'session.userId': userId, expires: { $gt: new Date() } })
        .sort({ expires: -1 }).skip(7).project<{ _id: string }>({ _id: 1 }).toArray();
      for (const row of excess) {
        await sessionOperation(done => store.destroy(row._id, done));
        disconnect(row._id);
      }
      req.session.userId = userId;
      req.session.absoluteExpiry = Date.now() + SESSION_LIFETIME;
      req.session.csrfToken = csrfToken();
      req.session.cookie.maxAge = SESSION_LIFETIME;
      await sessionOperation(done => req.session.save(done));
      return { user: ownProfile(user), csrfToken: req.session.csrfToken };
    });
  }

  return {
    actor, loadSession,
    async csrf(req: Request) {
      limiter.use('csrf:' + req.ip, 80, 60_000);
      if (!req.session.csrfToken || (req.session.absoluteExpiry && req.session.absoluteExpiry <= Date.now())) {
        if (req.session.absoluteExpiry) await sessionOperation(done => req.session.regenerate(done));
        req.session.cookie.maxAge = 20 * 60_000;
        req.session.csrfToken = csrfToken();
        await sessionOperation(done => req.session.save(done));
      }
      return { csrfToken: req.session.csrfToken, registrationRestricted: Boolean(config.REGISTRATION_CODE) };
    },
    async register(req: Request) {
      limiter.use('register:' + req.ip, 12, 60_000);
      const body = register.parse(req.body);
      if (config.REGISTRATION_CODE && !equalSecret(body.registrationCode, config.REGISTRATION_CODE)) {
        throw new AppError(403, 'REGISTRATION_CODE_INVALID', 'Enter a valid beta access code.');
      }
      const digest = await hashOperation(() => argon2.hash(body.password, argonOptions));
      const user = await queue.run('registration', async () => {
        if (config.NODE_ENV === 'production' && await models.User.countDocuments().limit(501) >= 500) {
          throw new AppError(422, 'REGISTRATION_CLOSED', 'The beta has reached its account limit.');
        }
        try {
          return await models.User.create({
            usernameNormalized: body.username, emailNormalized: body.email, displayName: body.displayName,
            passwordHash: digest, createdAt: new Date(),
          });
        } catch (error) {
          if (duplicate(error)) throw new AppError(409, 'ACCOUNT_EXISTS', 'That username or email is already registered.');
          throw error;
        }
      });
      return establish(req, user);
    },
    async login(req: Request) {
      limiter.use('login:ip:' + req.ip, 20, 60_000);
      const body = login.parse(req.body);
      limiter.use('login:account:' + body.email, 8, 60_000);
      const user = await models.User.findOne({ emailNormalized: body.email, status: 'Active' }).select('+passwordHash').lean();
      const valid = await hashOperation(() => argon2.verify(user?.passwordHash ?? dummyHash, body.password));
      if (!user || !valid) throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.');
      return establish(req, user);
    },
    async logout(req: Request) {
      const sid = req.sessionID;
      await sessionOperation(done => req.session.destroy(done));
      disconnect(sid);
      return {};
    },
    async me(who: Actor) {
      const user = await models.User.findById(who.userId).lean();
      if (!user) throw errors.unauthorized();
      return ownProfile(user);
    },
    async updateProfile(who: Actor, input: unknown) {
      const changes = profile.parse(input);
      const user = await queue.run('profile:' + who.userId, async () => {
        await who.assert();
        return models.User.findOneAndUpdate({ _id: who.userId }, {
          $set: changes,
          ...(changes.lastSeenEnabled === false || changes.presenceEnabled === false ? { $unset: { lastSeenAt: 1 } } : {}),
        }, { returnDocument: 'after' }).lean();
      });
      if (!user) throw errors.unauthorized();
      await profileChanged(who.userId);
      return ownProfile(user);
    },
  };
}
export type Auth = Awaited<ReturnType<typeof createAuth>>;
