import { type InfiniteData, useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type PropsWithChildren } from 'react';
import { io, type Socket } from 'socket.io-client';
import { api, ApiError, estimateServerTime, getCsrf, isLive, purgeInvites, purgeMessages, purgeSummaries, updateClock } from './api';
import type { Invite, Message, Page, Summary } from './types';

export const keys = {
  threads: (user: string) => ['threads', user] as const,
  thread: (user: string, id: string) => ['thread', user, id] as const,
  contacts: (user: string) => ['contacts', user] as const,
  invites: (user: string) => ['invites', user] as const,
  history: (user: string, id: string) => ['history', user, id] as const,
};

type Ack<T> = { ok: true; data: T; serverNow: string } | { ok: false; error: { code: string; message: string }; serverNow: string };
type Typing = { conversationId: string; userId: string; isTyping: boolean; serverNow: string };

function socketRequest<T>(socket: Socket, event: string, data: object): Promise<T> {
  if (!socket.connected) return Promise.reject(new ApiError('OFFLINE', 'Reconnect before sending.'));
  const started = performance.now();
  return new Promise((resolve, reject) => {
    socket.timeout(5500).emit(event, data, (error: Error | null, ack?: Ack<T>) => {
      if (error || !ack) {
        reject(new ApiError('DELIVERY_UNKNOWN', 'The server did not confirm this action.'));
        return;
      }
      updateClock(ack.serverNow, started);
      if (ack.ok) resolve(ack.data);
      else reject(new ApiError(ack.error.code, ack.error.message));
    });
  });
}

interface Realtime {
  connected: boolean;
  now: number;
  typing: Typing[];
  request: <T = unknown>(event: string, data: object) => Promise<T>;
  reconcile: (id: string) => void;
}
const Context = createContext<Realtime | null>(null);

function purgePages<T>(cache: InfiniteData<Page<T>> | undefined, transform: (page: Page<T>) => Page<T>) {
  if (!cache) return cache;
  const pages = cache.pages.map(transform);
  return pages.some((page, index) => page !== cache.pages[index]) ? { ...cache, pages } : cache;
}

export function RealtimeProvider({ user, children }: PropsWithChildren<{ user: string }>) {
  const client = useQueryClient();
  const [socket] = useState(() => io({ autoConnect: false, reconnectionDelay: 600, reconnectionDelayMax: 6000,
    auth: callback => { void getCsrf(true).then(csrfToken => callback({ csrfToken }), () => callback({})); },
  }));
  const [connected, setConnected] = useState(false);
  const [now, setNow] = useState(estimateServerTime);
  const [typing, setTyping] = useState<Typing[]>([]);
  const reconcile = useCallback((id: string) => {
    void client.invalidateQueries({ queryKey: keys.history(user, id) });
    void client.invalidateQueries({ queryKey: keys.threads(user) });
  }, [client, user]);
  const request = useCallback(<T,>(event: string, data: object) => socketRequest<T>(socket, event, data), [socket]);

  useEffect(() => {
    const changes = new Map<string, boolean>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let lastRefresh = 0;
    let stopped = false;
    const background = new Map<string, AbortController>();

    function tick() {
      const current = estimateServerTime();
      setNow(current);
      if (!current) return;
      client.setQueriesData<InfiniteData<Page<Message>>>({ queryKey: ['history', user] }, cached =>
        purgePages(cached, page => purgeMessages(page, current)));
      client.setQueriesData<InfiniteData<Page<Summary>>>({ queryKey: keys.threads(user) }, cached =>
        purgePages(cached, page => purgeSummaries(page, current)));
      client.setQueryData<Invite[]>(keys.invites(user), rows => rows && purgeInvites(rows, current));
      setTyping(entries => entries.some(entry => Date.parse(entry.serverNow) + 3100 <= current)
        ? entries.filter(entry => Date.parse(entry.serverNow) + 3100 > current) : entries);
    }

    function refresh(force = false) {
      tick();
      if (!force && performance.now() - lastRefresh < 400 && lastRefresh !== 0) return;
      lastRefresh = performance.now();
      for (const queryKey of [keys.contacts(user), keys.invites(user), keys.threads(user), ['thread', user], ['history', user]]) {
        void client.invalidateQueries({ queryKey });
      }
    }

    function onConnect() { setConnected(true); refresh(); }
    function onDisconnect(reason: string) {
      setConnected(false);
      setTyping([]);
      if (reason === 'io server disconnect') onConnectError();
    }
    function onConnectError() {
      if (stopped || socket.active) return;
      clearTimeout(retry);
      retry = setTimeout(() => {
        if (stopped) return;
        void api('/auth/me').then(() => { if (!stopped) socket.connect(); }, () => {});
      }, 1500);
    }
    function visibility() { if (document.visibilityState === 'visible') refresh(); else tick(); }

    async function deliverInBackground(id: string) {
      const cached = client.getQueryCache().find({ queryKey: keys.history(user, id), exact: true });
      if (cached?.isActive() || !socket.connected || background.has(id)) return;
      const controller = new AbortController();
      background.set(id, controller);
      try {
        const history = await api<Page<Message>>('/conversations/' + id + '/messages', { signal: controller.signal });
        for (const message of history.items) {
          if (stopped || !socket.connected) break;
          if (message.senderId !== user && !message.delivered && isLive(message.expiresAt, estimateServerTime())) {
            await request('message:delivered', { conversationId: id, messageId: message.id }).catch(() => {});
          }
        }
      } catch { /* A changed relationship or connection can prevent delivery. */ }
      finally { background.delete(id); }
    }

    function flush() {
      timer = undefined;
      void client.invalidateQueries({ queryKey: keys.threads(user) });
      for (const [id, message] of changes) {
        void client.invalidateQueries({ queryKey: keys.thread(user, id) });
        void client.invalidateQueries({ queryKey: keys.history(user, id) });
        if (message) void deliverInBackground(id);
      }
      changes.clear();
    }

    function changed(event: { conversationId: string; reason: string }) {
      changes.set(event.conversationId, changes.get(event.conversationId) || event.reason === 'message');
      timer ??= setTimeout(flush, 80);
    }

    function contactChanged() { refresh(true); }
    function presence() {
      void client.invalidateQueries({ queryKey: keys.contacts(user) });
      void client.invalidateQueries({ queryKey: ['thread', user] });
    }
    function typingChanged(event: Typing) {
      setTyping(entries => {
        const filtered = entries.filter(row => row.userId !== event.userId || row.conversationId !== event.conversationId);
        return event.isTyping ? [...filtered, event] : filtered;
      });
    }

    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('connect_error', onConnectError);
    socket.on('conversation:changed', changed);
    socket.on('contacts:changed', contactChanged);
    socket.on('presence:changed', presence);
    socket.on('typing:changed', typingChanged);
    socket.connect();
    const interval = setInterval(tick, 250);
    const refreshVisible = () => refresh();
    window.addEventListener('focus', refreshVisible);
    window.addEventListener('online', refreshVisible);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      stopped = true;
      socket.off('connect', onConnect).off('disconnect', onDisconnect).off('connect_error', onConnectError)
        .off('conversation:changed', changed).off('contacts:changed', contactChanged).off('presence:changed', presence)
        .off('typing:changed', typingChanged).disconnect();
      clearInterval(interval);
      clearTimeout(timer);
      clearTimeout(retry);
      for (const controller of background.values()) controller.abort();
      window.removeEventListener('focus', refreshVisible);
      window.removeEventListener('online', refreshVisible);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [client, request, socket, user]);

  const context = useMemo(() => ({ connected, now, typing, request, reconcile }), [connected, now, typing, request, reconcile]);
  return <Context.Provider value={context}>{children}</Context.Provider>;
}

export function useRealtime() {
  const state = useContext(Context);
  if (!state) throw new Error('Realtime context is unavailable');
  return state;
}
