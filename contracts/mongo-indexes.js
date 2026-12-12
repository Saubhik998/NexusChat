// Run against nexuschat_dev only; app creates and verifies indexes at startup.
const d = db.getSiblingDB("nexuschat_dev");
d.users.createIndex({usernameNormalized:1},{unique:true,name:"ux_username"});
d.users.createIndex({emailNormalized:1},{unique:true,name:"ux_email"});
d.contacts.createIndex({pairKey:1},{unique:true,name:"ux_contact_pair"});
d.contacts.createIndex({userIds:1},{name:"ix_contact_users"});
d.conversations.createIndex({directKey:1},{unique:true,partialFilterExpression:{type:"Direct"},name:"ux_direct"});
d.conversations.createIndex({"members.userId":1,createdAt:-1,_id:-1},{name:"ix_members"});
d.conversations.createIndex({"pendingInvites.userId":1},{name:"ix_invites"});
d.messages.createIndex({conversationId:1,senderId:1,clientMessageId:1},{unique:true,name:"ux_message_retry"});
d.messages.createIndex({conversationId:1,createdAt:-1,_id:-1},{name:"ix_history"});
d.messages.createIndex({expiresAt:1},{expireAfterSeconds:0,name:"ttl_messages"});
// The application creates this separate index before starting the connect-mongo store.
d.sessions.createIndex({expires:1},{expireAfterSeconds:0,name:"expires_1"});
d.sessions.createIndex({"session.userId":1,expires:-1},{name:"ix_session_user"});
