import mongoose, { type Connection, Schema, Types } from 'mongoose';

import MongoStore from 'connect-mongo';
import type { Config } from './config.js';
import { SESSION_LIFETIME } from './config.js';

export type Id = Types.ObjectId;
export type Role = 'Owner' | 'Admin' | 'Member';
export interface User {
  _id: Id; usernameNormalized: string; emailNormalized: string; displayName: string;
  passwordHash: string; status: 'Active'; presenceEnabled: boolean; lastSeenEnabled: boolean;
  lastSeenAt?: Date; createdAt: Date;
}
export interface Contact {
  _id: Id; pairKey: string; userIds: Id[]; requesterId: Id; state: 'Pending' | 'Accepted' | 'Declined';
  blockedBy: Id[]; updatedAt: Date;
}
export interface Member { userId: Id; role: Role; joinedAt: Date }
export interface Invite { userId: Id; invitedBy: Id; expiresAt: Date }
export interface Conversation {
  _id: Id; type: 'Direct' | 'Group'; directKey?: string; name?: string; members: Member[];
  pendingInvites: Invite[]; mutedBy: Id[]; createdAt: Date; revision: number;
}
export interface Receipt { userId: Id; deliveredAt?: Date; readAt?: Date }
export interface Message {
  _id: Id; conversationId: Id; senderId: Id; clientMessageId: string; createdAt: Date; expiresAt: Date;
  revision: number; content?: string; replyToId?: Id; deletedAt?: Date; recipients: Receipt[];
}
const id = Schema.Types.ObjectId;
const options = { strict: 'throw' as const, versionKey: false, autoIndex: false, bufferCommands: false } as const;
const sub = { _id: false, strict: 'throw' as const };

export function createModels(connection: Connection) {
  const user = new Schema<User>({
    usernameNormalized: { type: String, required: true }, emailNormalized: { type: String, required: true },
    displayName: { type: String, required: true }, passwordHash: { type: String, required: true, select: false },
    status: { type: String, enum: ['Active'], default: 'Active' },
    presenceEnabled: { type: Boolean, default: true }, lastSeenEnabled: { type: Boolean, default: false },
    lastSeenAt: Date, createdAt: { type: Date, immutable: true, required: true },
  }, options);
  user.index({ usernameNormalized: 1 }, { name: 'ux_username', unique: true });
  user.index({ emailNormalized: 1 }, { name: 'ux_email', unique: true });

  const contact = new Schema<Contact>({
    pairKey: { type: String, required: true }, userIds: [id], requesterId: { type: id, required: true },
    state: { type: String, enum: ['Pending', 'Accepted', 'Declined'], required: true },
    blockedBy: [id], updatedAt: { type: Date, required: true },
  }, options);
  contact.index({ pairKey: 1 }, { name: 'ux_contact_pair', unique: true });
  contact.index({ userIds: 1 }, { name: 'ix_contact_users' });

  const member = new Schema<Member>({ userId: id, role: { type: String, enum: ['Owner', 'Admin', 'Member'] }, joinedAt: Date }, sub);
  const invite = new Schema<Invite>({ userId: id, invitedBy: id, expiresAt: Date }, sub);
  const conversation = new Schema<Conversation>({
    type: { type: String, enum: ['Direct', 'Group'], required: true }, directKey: String, name: String,
    members: [member], pendingInvites: [invite], mutedBy: [id], createdAt: { type: Date, immutable: true, required: true },
    revision: { type: Number, default: 0 },
  }, options);
  conversation.index({ directKey: 1 }, { name: 'ux_direct', unique: true, partialFilterExpression: { type: 'Direct' } });
  conversation.index({ 'members.userId': 1, createdAt: -1, _id: -1 }, { name: 'ix_members' });
  conversation.index({ 'pendingInvites.userId': 1 }, { name: 'ix_invites' });

  const receipt = new Schema<Receipt>({ userId: id, deliveredAt: Date, readAt: Date }, sub);
  const message = new Schema<Message>({
    conversationId: { type: id, immutable: true, required: true }, senderId: { type: id, immutable: true, required: true },
    clientMessageId: { type: String, immutable: true, required: true },
    createdAt: { type: Date, immutable: true, required: true }, expiresAt: { type: Date, immutable: true, required: true },
    revision: { type: Number, default: 0 }, content: { type: String, maxlength: 2000 },
    replyToId: id, deletedAt: Date, recipients: [receipt],
  }, options);
  message.index({ conversationId: 1, senderId: 1, clientMessageId: 1 }, { name: 'ux_message_retry', unique: true });
  message.index({ conversationId: 1, createdAt: -1, _id: -1 }, { name: 'ix_history' });
  message.index({ expiresAt: 1 }, { expireAfterSeconds: 0, name: 'ttl_messages' });

  return {
    User: connection.model('User', user), Contact: connection.model('Contact', contact),
    Conversation: connection.model('Conversation', conversation), Message: connection.model('Message', message),
  };
}
export type Models = ReturnType<typeof createModels>;

export async function openDatabase(config: Config) {
  const connection = mongoose.createConnection(config.MONGO_URI, {
    autoIndex: false, bufferCommands: false, serverSelectionTimeoutMS: 4000, socketTimeoutMS: 6000, maxPoolSize: 30,
  });
  try {
    await connection.asPromise();
    const models = createModels(connection);
    await Promise.all([models.User.createIndexes(), models.Contact.createIndexes(),
      models.Conversation.createIndexes(), models.Message.createIndexes()]);
    const database = connection.db!;
    await database.collection('sessions').createIndex({ expires: 1 }, { expireAfterSeconds: 0, name: 'expires_1' });
    await database.collection('sessions').createIndex({ 'session.userId': 1, expires: -1 }, { name: 'ix_session_user' });
    const store = MongoStore.create({
      client: connection.getClient() as unknown as Parameters<typeof MongoStore.create>[0]['client'], dbName: database.databaseName,
      ttl: SESSION_LIFETIME / 1000, collectionName: 'sessions', autoRemove: 'disabled', stringify: false,
    });
    // A request cannot move the session's original deadline or resurrect a revoked record.
    store.touch = (_id, _session, callback) => callback?.(null);
    return { connection, database, models, store };
  } catch (error) {
    await connection.close().catch(() => {});
    throw error;
  }
}
export type Database = Awaited<ReturnType<typeof openDatabase>>;
