export interface Person { id: string; username: string; displayName: string; online?: boolean; lastSeenAt?: string }
export interface Profile extends Person { presenceEnabled: boolean; lastSeenEnabled: boolean }
export interface Contact {
  id: string; user: Person; state: 'Pending' | 'Accepted' | 'Declined'; incoming: boolean; blockedByMe: boolean;
}
export type Role = 'Owner' | 'Admin' | 'Member';
export interface Thread {
  id: string; type: 'Direct' | 'Group'; name: string; direct?: Person; muted: boolean;
  role: Role; members: (Person & { role: Role })[]; createdAt: string; revision: number;
}
export interface Summary extends Thread {
  preview: { id: string; text: string; expiresAt: string; createdAt: string } | null;
  unreadCount: number; unreadDeadlines: string[];
}
export interface Message {
  id: string; conversationId: string; senderId: string; createdAt: string; expiresAt: string;
  content: string; revision: number; replyToId?: string; replyExpiresAt?: string;
  delivered?: boolean; read?: boolean; deliveredCount?: number; readCount?: number; recipientCount?: number;
}
export interface Invite { id: string; name: string; inviter: Person; expiresAt: string }
export interface Page<T> { items: T[]; nextCursor: string | null }
export interface Session { user: Profile; csrfToken: string }
