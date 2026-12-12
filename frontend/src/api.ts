import type { Invite, Message, Page, Summary } from './types';

export class ApiError extends Error {
  constructor(public code: string, message: string, public status = 0) { super(message); }
}

interface ClockSample { server: number; received: number; wall: number }
let clock: ClockSample | undefined;
let sequence = -Infinity;
let csrf = '';
let sessionGeneration = 0;
let restricted = false;
let csrfPending: Promise<string> | undefined;

export function updateClock(value: unknown, started: number, latency = false) {
  if (typeof value !== 'string' || started < sequence) return;
  const server = Date.parse(value);
  if (!Number.isFinite(server)) return;
  const received = performance.now();
  clock = { server: Math.max(server + (latency ? Math.min(1500, received - started) : 0), estimateServerTime() || 0),
    received, wall: Date.now() };
  sequence = started;
}

export function estimateServerTime() {
  if (!clock) return 0;
  // The wall-time delta also advances the clock if this browser pauses its monotonic clock during sleep.
  return clock.server + Math.max(0, performance.now() - clock.received, Date.now() - clock.wall);
}

export function isLive(deadline: string, now: number) {
  return now > 0 && Date.parse(deadline) > now;
}

export function purgeMessages(page: Page<Message>, now: number): Page<Message> {
  const items = page.items.filter(item => isLive(item.expiresAt, now));
  return items.length === page.items.length ? page : { ...page, items };
}

export function purgeSummaries(page: Page<Summary>, now: number): Page<Summary> {
  let changed = false;
  const items = page.items.map(row => {
    const preview = row.preview && isLive(row.preview.expiresAt, now) ? row.preview : null;
    const unreadDeadlines = row.unreadDeadlines.filter(value => isLive(value, now));
    if (preview === row.preview && unreadDeadlines.length === row.unreadDeadlines.length) return row;
    changed = true;
    return { ...row, preview, unreadDeadlines, unreadCount: unreadDeadlines.length };
  });
  return changed ? { ...page, items } : page;
}

export function purgeInvites(rows: Invite[], now: number) {
  const live = rows.filter(row => isLive(row.expiresAt, now));
  return live.length === rows.length ? rows : live;
}

export function setCsrf(token: string) { csrf = token; }

export function resetSession() {
  sessionGeneration++;
  csrfPending = undefined;
  csrf = '';
  restricted = false;
  clock = undefined;
  sequence = -Infinity;
}

export function betaRestricted() { return restricted; }

export async function getCsrf(refresh = false) {
  if (csrfPending) return csrfPending;
  if (csrf && !refresh) return csrf;
  const generation = sessionGeneration;
  const pending = api<{ csrfToken: string; registrationRestricted: boolean }>('/auth/csrf').then(data => {
    if (generation !== sessionGeneration) throw new ApiError('SESSION_CHANGED', 'The session changed.');
    csrf = data.csrfToken;
    restricted = data.registrationRestricted;
    return csrf;
  }).finally(() => { if (csrfPending === pending) csrfPending = undefined; });
  csrfPending = pending;
  return pending;
}

export async function api<T>(path: string, options: { method?: string; body?: unknown; signal?: AbortSignal } = {}, retry = true): Promise<T> {
  const { method = 'GET', body, signal } = options;
  const headers: Record<string, string> = {};
  const generation = sessionGeneration;
  if (method !== 'GET') headers['X-CSRF-Token'] = await getCsrf();
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const started = performance.now();
  const response = await fetch('/api' + path, {
    method, credentials: 'same-origin', cache: 'no-store', signal, headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (generation !== sessionGeneration) throw new ApiError('SESSION_CHANGED', 'The session changed.');
  let payload: { data?: T; error?: { code: string; message: string }; serverNow?: string };
  try { payload = await response.json(); }
  catch { throw new ApiError('NETWORK_ERROR', 'NexusChat is temporarily unavailable.', response.status); }
  if (generation !== sessionGeneration) throw new ApiError('SESSION_CHANGED', 'The session changed.');
  updateClock(payload.serverNow, started, true);
  if (!response.ok) {
    if (payload.error?.code === 'CSRF_INVALID' && retry && method !== 'GET') {
      await getCsrf(true);
      return api(path, options, false);
    }
    if (payload.error?.code === 'UNAUTHENTICATED') window.dispatchEvent(new Event('nexus-session-ended'));
    throw new ApiError(payload.error?.code ?? 'REQUEST_FAILED', payload.error?.message ?? 'The request failed.', response.status);
  }
  return payload.data as T;
}

export function errorText(error: unknown) {
  return error instanceof ApiError ? error.message : 'The connection was interrupted. Try again.';
}
