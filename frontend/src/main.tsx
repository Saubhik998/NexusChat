import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { lazy, StrictMode, Suspense, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, useNavigate } from 'react-router-dom';
import { api, ApiError, errorText, getCsrf, resetSession, setCsrf } from './api';
import { AuthScreen } from './auth';
import { RealtimeProvider } from './realtime';
const Workspace = lazy(async () => ({ default: (await import('./workspace')).Workspace }));
import type { Profile, Session } from './types';
import { Brand, Failure, Loading } from './ui';
import './styles.css';

const client = new QueryClient({ defaultOptions: {
  queries: { staleTime: 8000, gcTime: 60_000, refetchOnWindowFocus: false,
    retry: (count, failure) => count < 1 && (!(failure instanceof ApiError) || failure.status >= 500) },
} });

function App() {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState('');
  const [attempt, setAttempt] = useState(0);
  const navigate = useNavigate();

  const clear = useCallback(() => {
    setProfile(null);
    void client.cancelQueries();
    client.clear();
    resetSession();
    navigate('/', { replace: true });
    void getCsrf(true).catch(() => {});
  }, [navigate]);

  useEffect(() => {
    if (profile) window.addEventListener('nexus-session-ended', clear);
    return () => window.removeEventListener('nexus-session-ended', clear);
  }, [clear, profile]);

  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      try {
        let user: Profile | null = null;
        try { user = await api<Profile>('/auth/me', { signal: controller.signal }); }
        catch (error) { if (!(error instanceof ApiError && error.status === 401)) throw error; }
        if (controller.signal.aborted) return;
        await getCsrf(true);
        if (!controller.signal.aborted) setProfile(user);
      } catch (error) {
        if (!controller.signal.aborted) setFailure(errorText(error));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    void load();
    return () => controller.abort();
  }, [attempt]);

  function signedIn(result: Session) {
    client.clear();
    setCsrf(result.csrfToken);
    setProfile(result.user);
    navigate('/', { replace: true });
  }
  if (loading || failure) return <main className="startup"><Brand />
    {loading ? <Loading>Opening NexusChat…</Loading> : <><Failure>{failure}</Failure>
      <button className="button primary" onClick={() => { setFailure(''); setLoading(true); setAttempt(value => value + 1); }}>Try again</button></>}
  </main>;
  if (!profile) return <AuthScreen signedIn={signedIn} />;
  return <RealtimeProvider key={profile.id} user={profile.id}>
    <Suspense fallback={<main className="startup"><Brand /><Loading>Opening the workspace…</Loading></main>}>
      <Workspace profile={profile} profileChanged={setProfile} signedOut={clear} />
    </Suspense>
  </RealtimeProvider>;
}

createRoot(document.getElementById('root')!).render(<StrictMode><QueryClientProvider client={client}>
  <BrowserRouter><App /></BrowserRouter>
</QueryClientProvider></StrictMode>);
