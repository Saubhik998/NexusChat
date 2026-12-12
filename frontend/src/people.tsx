import { useQueryClient } from '@tanstack/react-query';
import { Bell, Search, UserPlus, UsersRound } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, errorText, isLive } from './api';
import { keys, useRealtime } from './realtime';
import type { Contact, Invite, Person, Profile, Summary } from './types';
import { Avatar, Confirm, Empty, Failure, Modal } from './ui';

export function useAction() {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [status, setStatus] = useState('');
  async function run(operation: () => Promise<void>) {
    if (busy) return false;
    setBusy(true);
    setFailure('');
    setStatus('');
    try { await operation(); return true; }
    catch (error) { setFailure(errorText(error)); return false; }
    finally { setBusy(false); }
  }
  return { busy, failure, status, run, setStatus };
}

export function useContactActions(user: string) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const action = useAction();
  async function invalidate() {
    await Promise.all([keys.contacts(user), keys.threads(user), keys.invites(user), ['thread', user], ['history', user]]
      .map(queryKey => client.invalidateQueries({ queryKey })));
  }
  function open(person: Person) {
    return action.run(async () => {
      const item = await api<{ id: string }>('/conversations/direct', { method: 'POST', body: { userId: person.id } });
      navigate('/chats/' + item.id);
      void invalidate();
    });
  }
  return { ...action, invalidate, open };
}

export function PersonRow({ person, detail, children }: {
  person: Person; detail?: string; children?: React.ReactNode;
}) {
  return <div className="person-row">
    <Avatar person={person} online={person.online} />
    <div className="person-label"><strong>{person.displayName}</strong><small>{detail ?? '@' + person.username}</small></div>
    <div className="person-actions">{children}</div>
  </div>;
}

export function ContactsView({ profile, contacts }: { profile: Profile; contacts: Contact[] }) {
  const [username, setUsername] = useState('');
  const [result, setResult] = useState<Person | null>(null);
  const [block, setBlock] = useState<Contact | null>(null);
  const action = useContactActions(profile.id);
  const accepted = contacts.filter(row => row.state === 'Accepted' && !row.blockedByMe);
  const pending = contacts.filter(row => row.state === 'Pending' && !row.blockedByMe);
  const blocked = contacts.filter(row => row.blockedByMe);

  function find(event: FormEvent) {
    event.preventDefault();
    void action.run(async () => {
      setResult(null);
      setResult(await api<Person>('/users/find?username=' + encodeURIComponent(username.trim())));
    });
  }
  function change(row: Contact, decision: string) {
    void action.run(async () => {
      await api('/contacts/' + row.id + '/' + decision, { method: 'POST' });
      setBlock(null);
      setResult(null);
      await action.invalidate();
    });
  }
  const foundContact = result && contacts.find(row => row.user.id === result.id);

  return <section className="view">
    <header className="view-header"><h1>Contacts</h1><p>Find people by username and choose who can message you directly.</p></header>
    <div className="view-body">
      <section className="panel"><h2><UserPlus size={19} /> Find a contact</h2>
        <form className="inline-form" onSubmit={find}>
          <label className="sr-only" htmlFor="contact-username">Exact username</label>
          <input id="contact-username" value={username} onChange={event => setUsername(event.target.value)} maxLength={24} placeholder="Exact username" required />
          <button className="button primary" type="submit" disabled={action.busy}><Search size={16} /> Search</button>
        </form>
        {result && <PersonRow person={result}>
          {foundContact?.state === 'Accepted' ? <button className="button subtle" onClick={() => void action.open(result)}>Message</button> :
            foundContact?.state === 'Pending' ? <span className="tag">Request pending</span> :
              <button className="button subtle" disabled={action.busy} onClick={() => void action.run(async () => {
                await api('/contacts/requests', { method: 'POST', body: { userId: result.id } });
                action.setStatus('Contact request sent.');
                await action.invalidate();
              })}>Send request</button>}
        </PersonRow>}
        {action.failure && <Failure>{action.failure}</Failure>}
        {action.status && <p className="success" role="status">{action.status}</p>}
      </section>
      <section className="panel"><h2><Bell size={18} /> Contact requests</h2>
        {pending.length ? pending.map(row => <PersonRow key={row.id} person={row.user} detail={row.incoming ? 'Incoming request' : 'Request sent'}>
          {row.incoming && <>
            <button className="button primary small" disabled={action.busy} onClick={() => change(row, 'accept')}>Accept</button>
            <button className="button subtle small" disabled={action.busy} onClick={() => change(row, 'decline')}>Decline</button>
          </>}<button className="text-button small" onClick={() => setBlock(row)}>Block</button>
        </PersonRow>) : <p className="muted">No pending requests.</p>}
      </section>
      <section className="panel"><h2><UsersRound size={19} /> Accepted contacts</h2>
        {accepted.length ? accepted.map(row => <PersonRow key={row.id} person={row.user}>
          <button className="button subtle small" onClick={() => void action.open(row.user)}>Message</button>
          <button className="text-button small" onClick={() => setBlock(row)}>Block</button>
        </PersonRow>) : <p className="muted">Accepted contacts will appear here.</p>}
      </section>
      {blocked.length > 0 && <section className="panel"><h2>Blocked contacts</h2>
        {blocked.map(row => <PersonRow key={row.id} person={row.user}>
          <button className="button subtle small" onClick={() => change(row, 'unblock')}>Unblock</button>
        </PersonRow>)}
      </section>}
    </div>
    {block && <Confirm title="Block contact" description={'Blocking ' + block.user.displayName + ' disables direct messaging. Shared group members can still see group messages.'}
      close={() => setBlock(null)} confirm={() => change(block, 'block')} />}
  </section>;
}

export function NewChat({ user, contacts, close }: { user: string; contacts: Contact[]; close: () => void }) {
  const action = useContactActions(user);
  const navigate = useNavigate();
  const accepted = contacts.filter(contact => contact.state === 'Accepted' && !contact.blockedByMe);
  return <Modal title="New conversation" close={close}>
    {accepted.length ? accepted.map(contact => <PersonRow person={contact.user} key={contact.id}>
      <button className="button subtle" disabled={action.busy} onClick={() => void action.open(contact.user).then(success => { if (success) close(); })}>Message</button>
    </PersonRow>) : <Empty icon={<UserPlus size={25} />} title="Add a contact first"
      action={<button className="button primary" onClick={() => { close(); navigate('/contacts'); }}>Find a contact</button>}>
      Direct messaging opens once the other person accepts your request.
    </Empty>}
    {action.failure && <Failure>{action.failure}</Failure>}
  </Modal>;
}

export function GroupsView({ user, groups, invites }: { user: string; groups: Summary[]; invites: Invite[] }) {
  const [name, setName] = useState('');
  const action = useContactActions(user);
  const navigate = useNavigate();
  const { now } = useRealtime();
  function create(event: FormEvent) {
    event.preventDefault();
    void action.run(async () => {
      const data = await api<{ id: string }>('/conversations/groups', { method: 'POST', body: { name } });
      setName('');
      navigate('/chats/' + data.id);
      void action.invalidate();
    });
  }
  function answer(id: string, accept: boolean) {
    void action.run(async () => {
      await api('/conversations/' + id + (accept ? '/accept' : '/decline'), { method: 'POST' });
      if (accept) navigate('/chats/' + id);
      await action.invalidate();
    });
  }
  const liveInvites = invites.filter(invite => isLive(invite.expiresAt, now));
  return <section className="view">
    <header className="view-header"><h1>Groups</h1><p>Create a group and invite people from your accepted contacts.</p></header>
    <div className="view-body">
      <section className="panel"><h2><UsersRound size={19} /> Create a group</h2>
        <form className="inline-form" onSubmit={create}>
          <label className="sr-only" htmlFor="group-name">Group name</label>
          <input id="group-name" value={name} onChange={event => setName(event.target.value)} maxLength={80} placeholder="Group name" required />
          <button className="button primary" disabled={action.busy || !name.trim()}>Create group</button>
        </form>
        {action.failure && <Failure>{action.failure}</Failure>}
      </section>
      <section className="panel"><h2><Bell size={18} /> Group invitations</h2>
        {liveInvites.length ? liveInvites.map(invite => <div className="person-row" key={invite.id}>
          <Avatar person={{ displayName: invite.name }} />
          <div className="person-label"><strong>{invite.name}</strong><small>Invited by {invite.inviter.displayName}</small></div>
          <div className="person-actions">
            <button className="button primary small" disabled={action.busy} onClick={() => answer(invite.id, true)}>Join group</button>
            <button className="button subtle small" disabled={action.busy} onClick={() => answer(invite.id, false)}>Decline</button>
          </div>
        </div>) : <p className="muted">No outstanding group invitations.</p>}
      </section>
      {groups.length > 0 && <section className="panel"><h2>Your groups</h2>{groups.map(group =>
        <button key={group.id} className="person-row thread-link" onClick={() => navigate('/chats/' + group.id)}>
          <Avatar person={{ displayName: group.name }} /><div className="person-label"><strong>{group.name}</strong><small>{group.role}</small></div>
        </button>)}</section>}
    </div>
  </section>;
}

export function SettingsView({ profile, profileChanged, signedOut }: {
  profile: Profile; profileChanged: (value: Profile) => void; signedOut: () => void;
}) {
  const [name, setName] = useState(profile.displayName);
  const [presence, setPresence] = useState(profile.presenceEnabled);
  const [lastSeen, setLastSeen] = useState(profile.lastSeenEnabled);
  const action = useAction();
  const save = (event: FormEvent) => {
    event.preventDefault();
    void action.run(async () => {
      profileChanged(await api<Profile>('/profile', { method: 'PATCH', body: {
        displayName: name, presenceEnabled: presence, lastSeenEnabled: presence && lastSeen,
      } }));
      action.setStatus('Settings saved.');
    });
  };
  return <section className="view">
    <header className="view-header"><h1>Settings</h1><p>Manage your profile, availability, and account session.</p></header>
    <div className="view-body">
      <section className="panel"><h2>Your profile</h2>
        <PersonRow person={profile} />
        <form className="stack" onSubmit={save}>
          <label>Display name<input value={name} maxLength={60} required onChange={event => setName(event.target.value)} /></label>
          <label className="check-label"><input type="checkbox" checked={presence} onChange={event => setPresence(event.target.checked)} /> Share online status with accepted contacts</label>
          <label className="check-label"><input type="checkbox" checked={presence && lastSeen} disabled={!presence} onChange={event => setLastSeen(event.target.checked)} /> Share last seen with accepted contacts</label>
          <div><button className="button primary" disabled={action.busy || !name.trim()}>Save settings</button></div>
        </form>
      </section>
      <section className="panel"><h2>Message privacy</h2><p className="muted">Messages become unavailable five minutes after sending. MongoDB removes them in the background. Recipients can still keep copies, and chats use server-side storage during the live window. End-to-end encryption is unavailable.</p></section>
      <section className="panel"><h2>Account session</h2>
        <button className="button danger" disabled={action.busy} onClick={() => void action.run(async () => { await api('/auth/logout', { method: 'POST' }); signedOut(); })}>Sign out</button>
      </section>
      {action.failure && <Failure>{action.failure}</Failure>}{action.status && <p className="success" role="status">{action.status}</p>}
    </div>
  </section>;
}
