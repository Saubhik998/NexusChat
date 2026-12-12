import { AlertCircle, ArrowLeft, Clock3, LoaderCircle } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import type { Person } from './types';

export function Brand() {
  return <span className="brand"><img src="/nexus.svg" alt="" width="34" height="34" /><span>Nexus<span>Chat</span></span></span>;
}
export function Avatar({ person, size = 'normal', online }: {
  person: Pick<Person, 'displayName'>; size?: 'small' | 'normal' | 'large'; online?: boolean;
}) {
  const name = person.displayName;
  const letters = name.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase();
  const color = Array.from(name).reduce((sum, character) => sum + (character.codePointAt(0) ?? 0), 0) % 6;
  return <span aria-hidden="true" className={'avatar avatar-' + size + ' avatar-color-' + color}>{letters}{online && <i />}</span>;
}
export function Empty({ icon, title, children, action }: { icon: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return <div className="empty"><div className="empty-icon">{icon}</div><h2>{title}</h2>
    {children && <p>{children}</p>}{action}</div>;
}
export function Failure({ children }: { children: ReactNode }) {
  return <p className="failure" role="alert"><AlertCircle size={17} />{children}</p>;
}
export function Loading({ children = 'Loading…' }: { children?: ReactNode }) {
  return <p className="loading" role="status"><LoaderCircle size={16} />{children}</p>;
}
export function Modal({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); };
  }, []);
  return <dialog ref={dialog} aria-label={title} className="modal" onCancel={event => { event.preventDefault(); close(); }}>
    <header><h2>{title}</h2><button type="button" className="icon-button" aria-label="Close dialog" onClick={close}>×</button></header>
    {children}
  </dialog>;
}
export function Confirm({ title, description, confirm, close }: {
  title: string; description: string; confirm: () => void; close: () => void;
}) {
  return <Modal title={title} close={close}>
    <p className="modal-copy">{description}</p>
    <div className="button-row"><button className="button subtle" onClick={close} autoFocus>Cancel</button>
      <button className="button danger" onClick={confirm}>{title}</button></div>
  </Modal>;
}
export function ExpiryTag() { return <span className="expiry-tag"><Clock3 size={14} /> 5-minute expiry</span>; }
export function Back({ onClick }: { onClick: () => void }) {
  return <button className="icon-button mobile-back" type="button" aria-label="Back to conversations" onClick={onClick}><ArrowLeft size={20} /></button>;
}
export const timeLabel = (date: string) => new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(date));
