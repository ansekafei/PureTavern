/**
 * Session state for the current tab.
 *
 * sessionStorage on purpose: the token dies with the tab. Combined with a 12h server TTL this means
 * "close the browser, log in again" — which is the behaviour asked for, and it keeps a stolen token
 * from outliving the visit.
 */

import type { AccountSummary, AuthSession } from './backend-client';
import { clearKek } from './kek-store';

const SESSION_KEY = 'pt.auth.session';
const LAST_BACKEND_KEY = 'pt.auth.last-backend';

export interface StoredSession {
  backend: string;
  token: string;
  expiresAt: string;
  account: AccountSummary;
}

export function readSession(): StoredSession | null {
  const raw = safeGet('sessionStorage', SESSION_KEY);
  if (raw === null) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== 'object') return null;

  const record = parsed as Record<string, unknown>;
  const backend = record['backend'];
  const token = record['token'];
  const expiresAt = record['expiresAt'];
  const account = record['account'];
  if (typeof backend !== 'string' || typeof token !== 'string' || typeof expiresAt !== 'string') {
    return null;
  }
  if (account === null || typeof account !== 'object') return null;

  const accountRecord = account as Record<string, unknown>;
  if (typeof accountRecord['accountId'] !== 'string' || typeof accountRecord['username'] !== 'string') {
    return null;
  }

  return {
    backend,
    token,
    expiresAt,
    account: {
      accountId: accountRecord['accountId'],
      username: accountRecord['username'],
      admin: accountRecord['admin'] === true,
      createdAt: typeof accountRecord['createdAt'] === 'string' ? accountRecord['createdAt'] : '',
    },
  };
}

export function writeSession(backend: string, session: AuthSession): StoredSession {
  const stored: StoredSession = {
    backend,
    token: session.token,
    expiresAt: session.expiresAt,
    account: session.account,
  };
  safeSet('sessionStorage', SESSION_KEY, JSON.stringify(stored));
  safeSet('localStorage', LAST_BACKEND_KEY, backend);
  return stored;
}

export function clearSession(): void {
  safeRemove('sessionStorage', SESSION_KEY);
  // The vault key is only meaningful while the session that derived it is alive.
  clearKek();
}

export function isExpired(session: StoredSession, now: number = Date.now()): boolean {
  const deadline = Date.parse(session.expiresAt);
  return Number.isNaN(deadline) || deadline <= now;
}

/** The backend we last talked to, so the account page can prefill it after a reload. */
export function readLastBackend(): string | null {
  return safeGet('localStorage', LAST_BACKEND_KEY);
}

function safeGet(storage: 'localStorage' | 'sessionStorage', key: string): string | null {
  try {
    return globalThis[storage].getItem(key);
  } catch {
    return null;
  }
}

function safeSet(storage: 'localStorage' | 'sessionStorage', key: string, value: string): void {
  try {
    globalThis[storage].setItem(key, value);
  } catch {
    // Private mode or a full quota — the caller keeps working in memory.
  }
}

function safeRemove(storage: 'localStorage' | 'sessionStorage', key: string): void {
  try {
    globalThis[storage].removeItem(key);
  } catch {
    // ignore
  }
}
