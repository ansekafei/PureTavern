/**
 * Gate for the legacy UI (the SillyTavern app at /).
 *
 * The owner's decision, recorded 2026-12-02: visiting the app shows the account page first, with a
 * local-only escape hatch. Two sessions satisfy it:
 *
 *   cloud  — a login on a remote backend (sessionStore, sessionStorage, 12h server TTL)
 *   local  — "仅前端使用", one flag in localStorage, no backend, no account
 *
 * The gate runs from the legacy hook, which loads before any upstream script. Without a session it
 * replaces the document with a minimal chooser instead of a redirect: no navigation means no flash
 * of the loaded app and no back-button weirdness.
 */

import { readSession } from '@/features/accounts/application/session-store';

const LOCAL_MODE_KEY = 'pt.local-mode';

export function isLocalMode(): boolean {
  try {
    return globalThis.localStorage.getItem(LOCAL_MODE_KEY) === '1';
  } catch {
    return false;
  }
}

export function clearLocalMode(): void {
  setLocalMode(false);
}

export function setLocalMode(enabled: boolean): void {
  try {
    if (enabled) globalThis.localStorage.setItem(LOCAL_MODE_KEY, '1');
    else globalThis.localStorage.removeItem(LOCAL_MODE_KEY);
  } catch {
    // Storage refused us; the gate just asks again next visit.
  }
}

export function hasAppAccess(): boolean {
  const session = readSession();
  if (session !== null && !isExpired(session)) return true;
  return isLocalMode();
}

function isExpired(session: { expiresAt: string }): boolean {
  const deadline = Date.parse(session.expiresAt);
  return Number.isNaN(deadline) || deadline <= Date.now();
}

/** Decides at hook-install time whether the legacy app may start. Returns true when gated. */
export function installAppGate(): boolean {
  if (hasAppAccess()) {
    document.documentElement.dataset.pureTavernGate = 'open';
    return false;
  }

  document.documentElement.dataset.pureTavernGate = 'locked';
  renderGate();
  return true;
}

const GATE_STYLES = `
  *{box-sizing:border-box}
  html,body{height:100%;margin:0}
  body{display:grid;place-items:center;padding:24px;background:#12141a;color:#e6e8ee;
    font-family:'Inter','PingFang SC','Hiragino Sans GB','Microsoft YaHei',system-ui,sans-serif;font-size:15px}
  .gate{width:100%;max-width:400px;padding:28px 24px;border:1px solid #2a2f3a;border-radius:14px;
    background:#191c24;box-shadow:0 24px 60px -30px #000;text-align:center}
  #pure-tavern-gate h1{margin:0 !important;font-size:20px !important;font-weight:600 !important;
    letter-spacing:.02em !important;color:#e6e8ee !important}
  #pure-tavern-gate p{margin:8px 0 24px !important;color:#9aa1b1 !important;font-size:13px !important}
  #pure-tavern-gate a{display:block;margin-bottom:10px}
  .gate a:hover{filter:brightness(1.08)}
  #pure-tavern-gate button{width:100%}
  .gate button:hover{color:#e6e8ee}
`;

function renderGate(): void {
  const previous = document.currentScript;
  const gate = document.createElement('div');
  gate.id = 'pure-tavern-gate';

  // A <style> tag loses to the upstream stylesheet (it loads later and redefines button styles).
  // Inline styles are the only robust way when we own neither the document nor its load order.
  const style = document.createElement('style');
  style.textContent = GATE_STYLES;
  const INLINE = {
    login:
      'display:block;width:100%;padding:11px 16px;border:none;border-radius:10px;margin-bottom:10px;'
      + 'background:#4fd1a5;color:#06231a;font:inherit;font-weight:600;text-decoration:none;cursor:pointer',
    local:
      'width:100%;padding:10px 16px;border:1px solid #2a2f3a;border-radius:10px;background:#191c24;'
      + 'color:#9aa1b1;font:inherit;font-size:13px;cursor:pointer;appearance:none',
  };

  const nextPath = `${globalThis.location.pathname}${globalThis.location.search}`;
  const accountHref = `/account.html?next=${encodeURIComponent(nextPath)}`;

  // Buttons inside innerHTML pick up the host page's UA styles; force the intended look explicitly.
  gate.innerHTML = `
    <h1>PureTavern</h1>
    <p>登录云端账号，把你的数据带过来；或者先在这台设备上逛逛。</p>
    <a id="gate-login" href="${accountHref}">登录 / 注册</a>
    <button id="gate-local" type="button">仅前端使用（不连后端）</button>
  `;

  const mount = () => {
    document.head.append(style);
    document.body.replaceChildren(gate);
    // Inline styles must be applied AFTER the gate is in the document: assigning cssText before
    // insertion works, but the upstream stylesheet's later `button` rule was observed winning in
    // practice because our elements were still detached when the cascade was computed.
    const loginLink = gate.querySelector<HTMLAnchorElement>('#gate-login');
    const localButton = gate.querySelector<HTMLButtonElement>('#gate-local');
    if (loginLink !== null) loginLink.style.cssText = INLINE['login'] ?? '';
    if (localButton !== null) localButton.style.cssText = INLINE['local'] ?? '';
  };

  // The hook script loads before <body> finishes parsing, so wait for it.
  if (document.body === null) {
    document.addEventListener('DOMContentLoaded', mount, { once: true });
  } else {
    mount();
  }

  gate.querySelector('#gate-local')?.addEventListener('click', () => {
    setLocalMode(true);
    gate.dataset['state'] = 'starting';
    // Reload so the whole normal boot path (hook + upstream scripts) runs untouched.
    globalThis.location.reload();
  });

  void previous;
}
