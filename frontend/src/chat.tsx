import { useInfiniteQuery, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { Bell, BellOff, Check, CheckCheck, ChevronUp, Clock3, Info, LockKeyhole, MessageCircle, Pencil, Reply, Send, Trash2, UsersRound, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, ApiError, errorText, estimateServerTime, isLive } from './api';
import { PersonRow, useContactActions } from './people';
import { keys, useRealtime } from './realtime';
import type { Contact, Message, Page, Profile, Thread } from './types';
import { Avatar, Back, Confirm, Empty, ExpiryTag, Failure, Loading, Modal, timeLabel } from './ui';

const attemptWindow = 60_000;
type Attempt = { conversationId: string; clientMessageId: string; clientAttemptAt: number; content: string; replyToId?: string };
const emptyMessages: Message[] = [];
const countdown = (ms: number) => {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
};

function Details({ thread, profile, contacts, close }: { thread: Thread; profile: Profile; contacts: Contact[]; close: () => void }) {
  const action = useContactActions(profile.id);
  const navigate = useNavigate();
  const [name, setName] = useState(thread.name);
  const [invite, setInvite] = useState('');
  const [remove, setRemove] = useState<{ id: string; name: string } | null>(null);
  const manage = thread.role === 'Owner' || thread.role === 'Admin';
  const available = contacts.filter(contact => contact.state === 'Accepted' && !contact.blockedByMe &&
    !thread.members.some(member => member.id === contact.user.id));
  const path = '/conversations/' + thread.id;
  function update(endpoint: string, method: string, body?: object, status?: string) {
    return action.run(async () => {
      await api(path + endpoint, { method, body });
      if (status) action.setStatus(status);
      await action.invalidate();
    });
  }
  return <Modal title={thread.type === 'Group' ? 'Group details' : 'Conversation details'} close={close}>
    <div className="modal-content">
      <div className="details-title"><Avatar person={{ displayName: thread.name }} size="large" />
        <div><strong>{thread.name}</strong><p className="muted">{thread.type === 'Group' ? thread.members.length + ' members' : '@' + thread.direct?.username}</p></div></div>
      <button className="button subtle" disabled={action.busy} onClick={() => void update('', 'PATCH', { muted: !thread.muted })}>
        {thread.muted ? <Bell size={17} /> : <BellOff size={17} />}{thread.muted ? 'Unmute conversation' : 'Mute conversation'}
      </button>
      {thread.type === 'Group' && <>
        {manage && <form className="stack" onSubmit={event => { event.preventDefault(); void update('', 'PATCH', { name }, 'Group renamed.'); }}>
          <label>Group name<input value={name} maxLength={80} onChange={event => setName(event.target.value)} required /></label>
          <button className="button subtle" disabled={action.busy || !name.trim() || name.trim() === thread.name}>Rename group</button>
        </form>}
        {manage && <form className="stack" onSubmit={event => {
          event.preventDefault();
          void update('/invites', 'POST', { userId: invite }, 'Invitation sent.');
        }}>
          <label>Invite a contact<select value={invite} onChange={event => setInvite(event.target.value)}><option value="">Select a contact</option>
            {available.map(contact => <option key={contact.id} value={contact.user.id}>{contact.user.displayName}</option>)}</select></label>
          <button className="button primary" disabled={action.busy || !invite}>Send invitation</button>
        </form>}
        <section><h3>Members</h3>
          {thread.members.map(member => <PersonRow key={member.id} person={member} detail={member.role + (member.id === profile.id ? ' · You' : '')}>
            {member.role !== 'Owner' && member.id !== profile.id && manage && <>
              {thread.role === 'Owner' && <button className="text-button small" disabled={action.busy} onClick={() => void update('/members/' + member.id, 'PATCH',
                { role: member.role === 'Admin' ? 'Member' : 'Admin' })}>{member.role === 'Admin' ? 'Make member' : 'Make admin'}</button>}
              {(thread.role === 'Owner' || member.role === 'Member') && <button className="text-button small"
                onClick={() => setRemove({ id: member.id, name: member.displayName })}>Remove</button>}
            </>}
          </PersonRow>)}
        </section>
        {thread.role !== 'Owner' && <button className="button danger" onClick={() => setRemove({ id: profile.id, name: profile.displayName })}>Leave group</button>}
        <p className="muted">New members can see messages sent after they join. Direct contact blocks do not hide shared group messages.</p>
      </>}
      {remove && <div className="inline-confirm">
        <p>{remove.id === profile.id ? 'Leave this group?' : 'Remove ' + remove.name + ' from this group?'}</p>
        <div className="button-row"><button className="button subtle" onClick={() => setRemove(null)}>Cancel</button>
          <button className="button danger" disabled={action.busy} onClick={() => void action.run(async () => {
            await api(path + '/members/' + remove.id, { method: 'DELETE' });
            setRemove(null);
            if (remove.id === profile.id) navigate('/groups');
            await action.invalidate();
          })}>{remove.id === profile.id ? 'Confirm leave' : 'Confirm removal'}</button></div>
      </div>}
      {action.failure && <Failure>{action.failure}</Failure>}
      {action.status && <p className="success" role="status">{action.status}</p>}
    </div>
  </Modal>;
}

function receipts(message: Message, group: boolean) {
  if (group) return (message.readCount ?? 0) > 0 ? 'Read by ' + message.readCount :
    (message.deliveredCount ?? 0) > 0 ? 'Delivered to ' + message.deliveredCount : 'Sent';
  return message.readCount ? 'Read' : message.deliveredCount ? 'Delivered' : 'Sent';
}

export function Chat({ id, profile, contacts }: { id: string; profile: Profile; contacts: Contact[] }) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const { now, connected, request, reconcile, typing } = useRealtime();
  const path = '/conversations/' + id;
  const thread = useQuery({ queryKey: keys.thread(profile.id, id), queryFn: ({ signal }) => api<Thread>(path, { signal }) });
  const account = profile.id;
  const history = useInfiniteQuery({
    queryKey: keys.history(account, id), initialPageParam: '',
    enabled: thread.isSuccess && !thread.isError,
    queryFn: ({ signal, pageParam }) => api<Page<Message>>(path + '/messages' + (pageParam ? '?cursor=' + encodeURIComponent(pageParam) : ''), { signal }),
    getNextPageParam: page => page.nextCursor ?? undefined,
  });
  const [body, setBody] = useState('');
  const [reply, setReply] = useState<{ id: string; expiresAt: string } | null>(null);
  const [editing, setEditing] = useState<{ id: string; expiresAt: string; revision: number } | null>(null);
  const [deleting, setDeleting] = useState<Pick<Message, 'id' | 'revision' | 'expiresAt'> | null>(null);
  const [unknown, setUnknown] = useState<Attempt | null>(null);
  const [details, setDetails] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [announcement, setAnnouncement] = useState('');
  const [nearBottom, setNearBottom] = useState(true);
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible');
  const feed = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const paging = useRef<{ height: number; top: number } | null>(null);
  const announced = useRef(new Set<string>());
  const inFlight = useRef(new Set<string>());
  const lastTyping = useRef(0);
  const typingActive = useRef(false);
  const conversation = thread.isError || history.isError ? undefined : thread.data;

  const records = useMemo(() => {
    if (!history.data || !conversation) return emptyMessages;
    const indexed = new Map<string, Message>();
    for (const page of history.data.pages) for (const message of page.items) {
      const previous = indexed.get(message.id);
      if (!previous || previous.revision < message.revision) indexed.set(message.id, message);
    }
    return [...indexed.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  }, [history.data, conversation]);
  const messages = useMemo(() => records.filter(message => isLive(message.expiresAt, now)), [records, now]);
  const newest = messages.at(-1)?.id;
  const oldest = messages[0]?.id;
  const mode = editing && isLive(editing.expiresAt, now) ? editing : null;
  const target = reply && isLive(reply.expiresAt, now) && messages.some(row => row.id === reply.id) ? reply : null;
  const retryable = unknown && now - unknown.clientAttemptAt < attemptWindow ? unknown : null;

  useEffect(() => {
    const update = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  useEffect(() => {
    if (editing && !mode) { setBody(''); setEditing(null); setError('The message expired while you were editing.'); }
    if (reply && !target) setReply(null);
    if (unknown && !retryable) setUnknown(null);
    if (deleting && !isLive(deleting.expiresAt, now)) setDeleting(null);
  }, [editing, mode, reply, target, unknown, retryable, deleting, now]);

  useLayoutEffect(() => {
    const node = feed.current;
    if (!node) return;
    if (paging.current && !history.isFetchingNextPage) {
      node.scrollTop = paging.current.top + node.scrollHeight - paging.current.height;
      paging.current = null;
    } else if (nearBottom && !paging.current) node.scrollTop = node.scrollHeight;
  }, [newest, oldest, nearBottom, history.isFetchingNextPage]);

  useEffect(() => {
    if (!connected || !conversation) return;
    const root = feed.current;
    if (!root) return;
    const liveIds = new Set(records.filter(row => isLive(row.expiresAt, estimateServerTime())).map(row => row.id));
    for (const id of announced.current) if (!liveIds.has(id)) announced.current.delete(id);
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting && visible) {
          const message = records.find(row => row.id === (entry.target as HTMLElement).dataset.messageId);
          if (message) mark(message, 'read');
        }
      }
    }, { root });

    function mark(message: Message, kind: 'read' | 'delivered') {
      const key = kind + ':' + message.id;
      if (inFlight.current.has(key) || !isLive(message.expiresAt, estimateServerTime())) return;
      const pending = inFlight.current;
      pending.add(key);
      void request('message:' + kind, { conversationId: id, messageId: message.id }).then(() => {
        client.setQueryData<InfiniteData<Page<Message>>>(keys.history(account, id), cache => cache && {
          ...cache, pages: cache.pages.map(page => ({ ...page, items: page.items.map(row => row.id === message.id ?
            { ...row, delivered: true, read: row.read || kind === 'read' } : row) })),
        });
      }).catch(() => {}).finally(() => pending.delete(key));
    }

    for (const message of records) {
      if (message.senderId === account || !isLive(message.expiresAt, estimateServerTime())) continue;
      if (!announced.current.has(message.id)) {
        announced.current.add(message.id);
        setAnnouncement('New message from ' + (conversation.members.find(person => person.id === message.senderId)?.displayName ?? 'a member'));
      }
      if (!message.delivered) mark(message, 'delivered');
      const node = document.getElementById('message-' + message.id);
      if (node && !message.read) observer.observe(node);
    }
    return () => observer.disconnect();
  }, [records, connected, conversation, visible, request, id, account, client]);

  function stopTyping() {
    if (typingActive.current) void request('typing:stop', { conversationId: id }).catch(() => {});
    typingActive.current = false;
    lastTyping.current = 0;
  }

  function type(value: string) {
    setBody(value);
    if (!value.trim()) { stopTyping(); return; }
    if (connected && (performance.now() - lastTyping.current >= 1800 || !typingActive.current)) {
      lastTyping.current = performance.now();
      typingActive.current = true;
      void request('typing:start', { conversationId: id }).catch(() => {});
    }
  }

  async function transmit(previous?: Attempt) {
    if (!conversation || !connected || busy || (!previous && (!body.trim() || retryable))) return;
    const compose = () => ({ conversationId: id, clientMessageId: crypto.randomUUID(),
      clientAttemptAt: Math.round(estimateServerTime()), content: body.trim(), ...(target ? { replyToId: target.id } : {}) });
    const attempt = mode ? undefined : previous ?? compose();
    setBusy(true);
    setError('');
    stopTyping();
    try {
      if (mode) await request('message:edit', { conversationId: id, messageId: mode.id, revision: mode.revision, content: body.trim() });
      else await request('message:send', attempt!);
      setBody('');
      setReply(null);
      setEditing(null);
      setUnknown(null);
      reconcile(id);
      composer.current?.focus();
    } catch (failure) {
      if (attempt && failure instanceof ApiError && failure.code === 'DELIVERY_UNKNOWN') {
        setUnknown(attempt);
        setBody('');
        setReply(null);
        setError('Delivery unknown. Retry uses the same message ID.');
      } else {
        if (previous) setUnknown(null);
        setError(errorText(failure));
        reconcile(id);
      }
    } finally { setBusy(false); }
  }

  async function remove() {
    if (!deleting || busy || !connected) return;
    const item = deleting;
    setBusy(true);
    setDeleting(null);
    setError('');
    try {
      await request('message:delete', { conversationId: id, messageId: item.id, revision: item.revision });
      client.setQueryData<InfiniteData<Page<Message>>>(keys.history(account, id), cache => cache && {
        ...cache, pages: cache.pages.map(page => ({ ...page, items: page.items.filter(row => row.id !== item.id) })),
      });
    } catch (failure) { setError(errorText(failure)); }
    finally { setBusy(false); reconcile(id); }
  }

  function submit(event: FormEvent) { event.preventDefault(); void transmit(); }
  function keyboard(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void transmit(); }
  }
  function loadMore() {
    if (feed.current) paging.current = { height: feed.current.scrollHeight, top: feed.current.scrollTop };
    void history.fetchNextPage();
  }

  if (thread.isPending) return <section className="chat"><header className="chat-header"><Back onClick={() => navigate('/')} /> <h1>Conversation</h1></header>
    <div className="chat-center"><Loading /></div></section>;
  if (!conversation) return <section className="chat"><header className="chat-header"><Back onClick={() => navigate('/')} /> <h1>Conversation</h1></header>
    <div className="chat-center"><Empty icon={<LockKeyhole size={28} />} title="Conversation unavailable"
      action={<button className="button subtle" onClick={() => { void thread.refetch(); if (thread.data) void history.refetch(); }}>Refresh</button>}>
      {errorText(thread.error ?? history.error)}
    </Empty></div></section>;

  const typingNames = typing.filter(item => item.conversationId === id).flatMap(item => {
    const person = conversation.members.find(member => member.id === item.userId);
    return person ? [person.displayName] : [];
  });
  const status = conversation.type === 'Group' ? conversation.members.length + ' members' :
    conversation.direct?.online ? 'Online' : conversation.direct?.lastSeenAt ? 'Last seen ' + timeLabel(conversation.direct.lastSeenAt) :
      conversation.direct?.online === false ? 'Offline' : '@' + (conversation.direct?.username ?? '');
  return <section className="chat">
    <header className="chat-header">
      <Back onClick={() => navigate('/')} />
      <Avatar person={{ displayName: conversation.name }} online={conversation.direct?.online} />
      <div className="chat-heading"><h1>{conversation.name}</h1><p className={conversation.direct?.online ? 'online-text' : ''}>{status}</p></div>
      <ExpiryTag />
      <button className="icon-button detail-button" type="button" aria-label={conversation.type === 'Group' ? 'Group details' : 'Conversation details'}
        onClick={() => setDetails(true)}>{conversation.type === 'Group' ? <UsersRound size={19} /> : <Info size={20} />}</button>
    </header>
    <div className="expiry-banner"><Clock3 size={15} /> Messages disappear five minutes after sending.</div>
    <div className="chat-feed" ref={feed} onScroll={event => {
      const node = event.currentTarget;
      setNearBottom(node.scrollHeight - node.scrollTop - node.clientHeight <= 90);
    }} role="region" aria-label="Message history" tabIndex={0}>
      <div className="messages">
        {history.hasNextPage && <button className="button subtle load-older" disabled={history.isFetchingNextPage} onClick={loadMore}><ChevronUp size={15} /> Load older messages</button>}
        {history.isPending ? <div className="chat-center"><Loading /></div> : !messages.length ? <div className="chat-center">
          <Empty icon={<MessageCircle size={29} />} title="No active messages">Send a message to start this conversation.</Empty>
        </div> : messages.map(message => {
          const own = message.senderId === account;
          const sender = conversation.members.find(person => person.id === message.senderId)?.displayName ?? 'Former member';
          const receipt = receipts(message, conversation.type === 'Group');
          const availableReply = message.replyToId && messages.find(row => row.id === message.replyToId);
          const replyStillLive = message.replyExpiresAt && isLive(message.replyExpiresAt, now);
          return <article key={message.id} id={'message-' + message.id} data-message-id={message.id} className={'message ' + (own ? 'message-own' : '')}>
            {!own && conversation.type === 'Group' && <span className="sender">{sender}</span>}
            <div className="bubble">
              {message.replyToId && <div className="quoted">
                <Reply size={14} />{availableReply ? <button className="text-button" onClick={() => document.getElementById('message-' + availableReply.id)?.scrollIntoView({ block: 'nearest' })}>Original message</button> :
                  replyStillLive ? 'Reply to an earlier message' : 'Message expired'}</div>}
              <p>{message.content}</p>
            </div>
            <div className="message-meta">
              <time dateTime={message.createdAt}>{timeLabel(message.createdAt)}</time>
              <span className="countdown" aria-label="Time remaining"><Clock3 size={13} />{countdown(Date.parse(message.expiresAt) - now)}</span>
              {own && <span className={'receipt ' + (message.readCount ? 'receipt-read' : '')}>
                {receipt === 'Sent' ? <Check size={14} /> : <CheckCheck size={15} />}{receipt}</span>}
              <div className="message-actions">
                <button className="icon-button" type="button" title="Reply to message" aria-label="Reply to message" disabled={!connected} onClick={() => {
                  setEditing(null); setReply({ id: message.id, expiresAt: message.expiresAt }); composer.current?.focus();
                }}><Reply size={15} /></button>
                {own && <>
                  <button className="icon-button" type="button" title="Edit message" aria-label="Edit message" disabled={!connected} onClick={() => {
                    setReply(null); setEditing({ id: message.id, expiresAt: message.expiresAt, revision: message.revision }); setBody(message.content); composer.current?.focus();
                  }}><Pencil size={14} /></button>
                  <button className="icon-button" type="button" title="Delete message" aria-label="Delete message" disabled={!connected} onClick={() => setDeleting({ id: message.id, revision: message.revision, expiresAt: message.expiresAt })}><Trash2 size={14} /></button>
                </>}
              </div>
            </div>
          </article>;
        })}
      </div>
    </div>
    <p aria-live="polite" className="sr-only">{announcement}</p>
    <div className="compose-area">
      {typingNames.length > 0 && <p className="typing" role="status"><span />{typingNames.join(', ')} {typingNames.length === 1 ? 'is' : 'are'} typing…</p>}
      {!connected && <p className="offline" role="status">Connection interrupted. Reconnecting…</p>}
      {error && <Failure>{error}</Failure>}
      {retryable && <div className="retry-bar">
        <button className="button subtle small" disabled={!connected || busy} onClick={() => void transmit(retryable)}>Retry delivery</button>
        <button className="text-button" onClick={() => { setUnknown(null); setError(''); }}>Dismiss</button></div>}
      <form className="composer" onSubmit={submit}>
        {(target || mode) && <div className="compose-context">{mode ? <Pencil size={15} /> : <Reply size={15} />}
          <span>{mode ? 'Editing message' : 'Replying to a message'}</span>
          <button type="button" className="icon-button" aria-label="Cancel message action" onClick={() => { if (mode) setBody(''); setReply(null); setEditing(null); }}><X size={16} /></button></div>}
        <div className="compose-row"><textarea ref={composer} aria-label="Message" placeholder={mode ? 'Edit your message…' : 'Write a message…'}
          rows={2} maxLength={2000} value={body} onChange={event => type(event.target.value)} onKeyDown={keyboard}
          disabled={!connected || Boolean(retryable)} />
          <button className="send-button" type="submit" aria-label={mode ? 'Save edit' : 'Send message'} disabled={!connected || !body.trim() || busy || Boolean(retryable)}>
            {mode ? <Check size={19} /> : <Send size={18} />}</button></div>
      </form>
      <div className="compose-foot"><span>Enter to send · Shift+Enter for a new line</span><span>{body.length}/2000</span></div>
    </div>
    {details && <Details thread={conversation} profile={profile} contacts={contacts} close={() => setDetails(false)} />}
    {deleting && <Confirm title="Delete message" description="Remove this message for everyone in the conversation?"
      close={() => setDeleting(null)} confirm={() => void remove()} />}
  </section>;
}
