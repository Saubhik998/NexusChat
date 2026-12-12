import { zodResolver } from '@hookform/resolvers/zod';
import { ArrowRight, Clock3, Eye, EyeOff, LockKeyhole, MessageCircle, UsersRound } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { api, betaRestricted, errorText } from './api';
import type { Session } from './types';
import { Brand, Failure } from './ui';

const formSchema = z.object({
  displayName: z.string().trim().max(60).optional(), username: z.string().trim().max(24).optional(),
  email: z.string().trim().max(254).pipe(z.email('Enter a valid email address.')),
  password: z.string().min(12, 'Use at least 12 characters.').max(128), registrationCode: z.string().max(128).optional(),
});

export function AuthScreen({ signedIn }: { signedIn: (result: Session) => void }) {
  const [register, setRegister] = useState(false);
  const [visible, setVisible] = useState(false);
  const [failure, setFailure] = useState('');
  const { register: bind, handleSubmit, setError, clearErrors, formState: { errors, isSubmitting } } =
    useForm<z.input<typeof formSchema>>({ resolver: zodResolver(formSchema), shouldUnregister: true });

  async function submit(values: z.output<typeof formSchema>) {
    setFailure('');
    if (register) {
      let invalid = false;
      if (!values.displayName) { setError('displayName', { message: 'Enter a display name.' }); invalid = true; }
      if (!values.username || !/^[a-z0-9_]{3,24}$/i.test(values.username)) {
        setError('username', { message: 'Use 3–24 letters, digits, or underscores.' }); invalid = true;
      }
      if (betaRestricted() && !values.registrationCode) {
        setError('registrationCode', { message: 'Enter the access code.' }); invalid = true;
      }
      if (invalid) return;
    }
    try {
      const body = register ? values : { email: values.email, password: values.password };
      signedIn(await api<Session>(register ? '/auth/register' : '/auth/login', { method: 'POST', body }));
    } catch (error) { setFailure(errorText(error)); }
  }

  return <main className="auth-layout">
    <section className="auth-info" aria-label="About NexusChat">
      <Brand />
      <div className="auth-intro">
        <div className="auth-emblem"><MessageCircle size={46} strokeWidth={1.45} /><span><Clock3 size={18} /></span></div>
        <h1>Real conversations.<br /><span>Five-minute messages.</span></h1>
        <p>A private workspace for the people you choose. Messages expire five minutes after they’re sent.</p>
        <ul><li><LockKeyhole size={16} /> Account-only access</li><li><UsersRound size={16} /> Direct and group chats</li></ul>
      </div>
    </section>
    <section className="auth-main">
      <div className="auth-card">
        <div className="mobile-brand"><Brand /></div>
        <h2>{register ? 'Create your account' : 'Welcome back'}</h2>
        <p>{register ? 'Set up your profile to start chatting.' : 'Sign in to your NexusChat workspace.'}</p>
        <form noValidate onSubmit={handleSubmit(submit)} className="stack">
          {register && <>
            <label>Display name<input {...bind('displayName')} autoComplete="name" maxLength={60} placeholder="Your name" aria-invalid={Boolean(errors.displayName)} />
              {errors.displayName && <small className="field-error">{errors.displayName.message}</small>}</label>
            <label>Username<input {...bind('username')} autoComplete="username" maxLength={24} placeholder="your_username" aria-invalid={Boolean(errors.username)} />
              {errors.username && <small className="field-error">{errors.username.message}</small>}</label>
          </>}
          <label>Email address<input {...bind('email')} type="email" autoComplete="email" maxLength={254} placeholder="you@example.com" aria-invalid={Boolean(errors.email)} />
            {errors.email && <small className="field-error">{errors.email.message}</small>}</label>
          <label htmlFor="auth-password">Password<span className="password-field"><input id="auth-password" aria-label="Password" {...bind('password')} type={visible ? 'text' : 'password'}
            autoComplete={register ? 'new-password' : 'current-password'} maxLength={128} placeholder={register ? 'At least 12 characters' : 'Enter your password'} aria-invalid={Boolean(errors.password)} />
            <button type="button" className="icon-button" aria-label={visible ? 'Hide password' : 'Show password'} onClick={() => setVisible(!visible)}>
              {visible ? <EyeOff size={18} /> : <Eye size={18} />}</button></span>
            {errors.password && <small className="field-error">{errors.password.message}</small>}</label>
          {register && betaRestricted() && <label>Beta access code<input {...bind('registrationCode')} type="password" autoComplete="off" />
            {errors.registrationCode && <small className="field-error">{errors.registrationCode.message}</small>}</label>}
          {failure && <Failure>{failure}</Failure>}
          <button type="submit" className="button primary auth-submit" disabled={isSubmitting}>{isSubmitting ? 'Please wait…' : register ? 'Create account' : 'Sign in'} <ArrowRight size={17} /></button>
        </form>
        <div className="auth-switch">{register ? 'Already have an account?' : 'New to NexusChat?'}
          <button className="text-button" onClick={() => { setRegister(!register); clearErrors(); setFailure(''); setVisible(false); }}>
            {register ? 'Sign in' : 'Create an account'}
          </button>
        </div>
      </div>
    </section>
  </main>;
}
