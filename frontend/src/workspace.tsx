import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { ArrowRight, Bell, BellOff, Clock3, MessageCircle, MessageSquarePlus, Search, Settings, UserRound, UsersRound } from 'lucide-react';
import { useState } from 'react';
import { NavLink, useLocation, useMatch, useNavigate } from 'react-router-dom';
import { api, errorText, isLive } from './api';
import { Chat } from './chat';
import { ContactsView, GroupsView, NewChat, SettingsView } from './people';
import { keys, useRealtime } from './realtime';
import type { Contact, Invite, Page, Profile, Summary } from './types';
import { Avatar, Brand, Empty, ExpiryTag, Failure, Loading, Modal, timeLabel } from './ui';

const tabs = [
  { path: '/', title: 'Chats', icon: MessageCircle },
  { path: '/contacts', title: 'Contacts', icon: UserRound },
  { path: '/groups', title: 'Groups', icon: UsersRound },
  { path: '/settings', title: 'Settings', icon: Settings },
];

export function Workspace({ profile, profileChanged, signedOut }: {
  profile: Profile; profileChanged: (value: Profile) => void; signedOut: () => void;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const match = useMatch('/chats/:id');
  const selected = match?.params.id;
  const section = location.pathname;
  const isChatRoute = section === '/' || Boolean(selected);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'All' | 'Unread' | 'Groups'>('All');
  const [newChat, setNewChat] = useState(false);
  const [alerts, setAlerts] = useState(false);
  const { now, connected } = useRealtime();

  const contacts = useQuery({
    queryKey: keys.contacts(profile.id),
    queryFn: ({ signal }) => api<Contact[]>('/contacts', { signal }),
  });
  const invites = useQuery({
    queryKey: keys.invites(profile.id),
    queryFn: ({ signal }) => api<Invite[]>('/conversations/invites', { signal }),
  });
  const threads = useInfiniteQuery({
    queryKey: keys.threads(profile.id), initialPageParam: '',
    queryFn: ({ signal, pageParam }) => api<Page<Summary>>('/conversations' + (pageParam ? '?cursor=' + encodeURIComponent(pageParam) : ''), { signal }),
    getNextPageParam: page => page.nextCursor ?? undefined,
  });
  const summaries = (threads.isError ? [] : threads.data?.pages.flatMap(page => page.items) ?? []).map(item => ({
    ...item, unreadCount: item.unreadDeadlines.filter(deadline => isLive(deadline, now)).length,
    preview: item.preview && isLive(item.preview.expiresAt, now) ? item.preview : null,
  })).sort((left, right) => (right.preview?.createdAt ?? right.createdAt).localeCompare(left.preview?.createdAt ?? left.createdAt));

  const contactsList = contacts.isError ? [] : contacts.data ?? [];
  const invitations = (invites.isError ? [] : invites.data ?? []).filter(invite => isLive(invite.expiresAt, now));
  const requests = contactsList.filter(row => row.incoming && row.state === 'Pending' && !row.blockedByMe).length;
  const unread = summaries.filter(item => item.unreadCount && !item.muted);
  const alertsCount = requests + invitations.length + unread.length;
  const search = query.trim().toLocaleLowerCase();
  const visibleThreads = summaries.filter(item => (item.name.toLocaleLowerCase().includes(search) ||
    item.direct?.username.toLocaleLowerCase().includes(search)) &&
    (filter === 'All' || (filter === 'Unread' && item.unreadCount > 0) || (filter === 'Groups' && item.type === 'Group')));

  function switchTo(path: string) { setAlerts(false); navigate(path); }

  return <main className={'workspace ' + (selected ? 'has-chat' : '') + (!isChatRoute ? ' non-chat' : '')}>
    <aside className="rail">
      <NavLink className="rail-brand" to="/" aria-label="NexusChat home"><img src="/nexus.svg" width="39" height="39" alt="" /></NavLink>
      <nav aria-label="Workspace navigation">{tabs.map(({ path, title, icon: Icon }) => {
        const active = path === '/' ? isChatRoute : section === path;
        return <NavLink key={path} to={path} end={path === '/'} className={'rail-link' + (active ? ' active' : '')}
          aria-current={active ? 'page' : undefined}><Icon size={20} strokeWidth={1.8} /><span>{title}</span>
          {path === '/contacts' && requests > 0 && <i />}
          {path === '/groups' && invitations.length > 0 && <i />}
        </NavLink>;
      })}</nav>
      <NavLink className="rail-account" to="/settings" aria-label="Profile settings"><Avatar person={profile} size="small" /></NavLink>
    </aside>
    <aside className="sidebar" aria-label="Conversations">
      <div className="sidebar-head">
        <Brand />
        <button className="icon-button alerts-button" type="button" title="Notifications" aria-label="Notifications"
          onClick={() => setAlerts(true)}><Bell size={19} />{alertsCount > 0 && <i />}</button>
      </div>
      <div className="sidebar-intro"><div><h1>Chats</h1><p>Private conversations</p></div>
        <button className="icon-button new-chat" aria-label="New conversation" title="New conversation" onClick={() => setNewChat(true)}><MessageSquarePlus size={20} /></button>
      </div>
      <label className="search-field"><Search size={17} /><span className="sr-only">Search conversations</span>
        <input value={query} onChange={event => setQuery(event.target.value)} placeholder="Search conversations" maxLength={80} /></label>
      <div className="filters" aria-label="Conversation filters">{(['All', 'Unread', 'Groups'] as const).map(choice =>
        <button key={choice} type="button" className={filter === choice ? 'selected' : ''} aria-pressed={filter === choice} onClick={() => setFilter(choice)}>{choice}</button>,
      )}</div>
      <div className="thread-list">
        {threads.isPending ? <Loading /> : threads.isError ? <><Failure>{errorText(threads.error)}</Failure>
          <button className="text-button" onClick={() => void threads.refetch()}>Try again</button></> :
          !visibleThreads.length ? <div className="sidebar-empty"><MessageCircle size={22} /><strong>{query || filter !== 'All' ? 'No matching conversations' : 'No conversations yet'}</strong>
            <p>{query || filter !== 'All' ? 'Try a different search or filter.' : 'Start by adding a contact or creating a group.'}</p></div> :
            visibleThreads.map(thread => <NavLink key={thread.id} to={'/chats/' + thread.id} className="thread-link">
              <Avatar person={{ displayName: thread.name }} online={thread.direct?.online} />
              <span className="thread-label"><strong>{thread.name}{thread.muted && <BellOff size={13} aria-label="Muted" />}</strong>
                <small>{thread.preview?.text ?? 'No active messages'}</small></span>
              <span className="thread-meta">
                {thread.preview && <time dateTime={thread.preview.createdAt}>{timeLabel(thread.preview.createdAt)}</time>}
                {thread.unreadCount > 0 && <span className="unread" aria-label={thread.unreadCount + ' unread'}>{thread.unreadCount > 99 ? '99+' : thread.unreadCount}</span>}
              </span>
            </NavLink>)}
        {threads.hasNextPage && <button className="button subtle load-older" onClick={() => void threads.fetchNextPage()} disabled={threads.isFetchingNextPage}>Load more conversations</button>}
      </div>
      <footer className="sidebar-footer"><span className={connected ? 'connection online' : 'connection'}><i />{connected ? 'Connected' : 'Reconnecting…'}</span><Clock3 size={14} /><span>Messages expire in 5 min</span></footer>
    </aside>
    {selected ? <Chat key={selected} id={selected} profile={profile} contacts={contactsList} /> :
      section === '/contacts' ? <>
        {contacts.isError && <div className="top-error"><Failure>{errorText(contacts.error)}</Failure></div>}
        <ContactsView profile={profile} contacts={contactsList} />
      </> : section === '/groups' ? <>
        {invites.isError && <div className="top-error"><Failure>{errorText(invites.error)}</Failure></div>}
        <GroupsView user={profile.id} groups={summaries.filter(thread => thread.type === 'Group')} invites={invitations} />
      </> : section === '/settings' ? <SettingsView profile={profile} profileChanged={profileChanged} signedOut={signedOut} /> :
        <section className="chat welcome">
          <header className="chat-header"><div className="chat-heading"><h1>Messages</h1></div><ExpiryTag /></header>
          <div className="chat-center welcome-center">
            <Empty icon={<MessageCircle size={37} strokeWidth={1.5} />} title="Start a conversation"
              action={<button className="button primary" onClick={() => navigate('/contacts')}>Find a contact <ArrowRight size={17} /></button>}>
              Choose a chat to pick up where you left off, or add a contact to send your first message.
            </Empty>
          </div>
        </section>}
    {newChat && <NewChat user={profile.id} contacts={contactsList} close={() => setNewChat(false)} />}
    {alerts && <Modal title="Notifications" close={() => setAlerts(false)}>
      {!alertsCount && <p className="modal-copy muted">You’re all caught up.</p>}
      {!!requests && <button className="button subtle" onClick={() => switchTo('/contacts')}>{requests} contact request{requests === 1 ? '' : 's'}</button>}
      {!!invitations.length && <button className="button subtle" onClick={() => switchTo('/groups')}>{invitations.length} group invitation{invitations.length === 1 ? '' : 's'}</button>}
      {unread.map(thread => <button key={thread.id} className="person-row thread-link" onClick={() => switchTo('/chats/' + thread.id)}>
        <Avatar person={{ displayName: thread.name }} /><div className="person-label"><strong>{thread.name}</strong>
          <small>{thread.unreadCount} unread message{thread.unreadCount === 1 ? '' : 's'}</small></div>
      </button>)}
    </Modal>}
  </main>;
}
