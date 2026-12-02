import './account.css';

import {
  clearRemembered,
  hasRemembered,
  readRemembered,
  writeRemembered,
} from '@/platform/accounts/remember-store';
import {
  clearSession,
  isExpired,
  readSession,
  writeSession,
} from '@/platform/accounts/session-store';
import { deriveKeyMaterial } from '@/platform/accounts/key-material';
import { writeKek } from '@/platform/accounts/kek-store';
import { clearLocalMode, isLocalMode } from '@/platform/runtime/app-gate';
import {
  BackendError,
  type BackendErrorCode,
  login,
  normalizeBackendUrl,
  probeBackend,
  register,
} from '@/platform/accounts/backend-client';

type Mode = 'login' | 'register';
type ProbeState = 'idle' | 'checking' | 'ok' | 'error';

const form = must<HTMLFormElement>('auth-form');
const backendInput = must<HTMLInputElement>('backend');
const usernameInput = must<HTMLInputElement>('username');
const passphraseInput = must<HTMLInputElement>('passphrase');
const inviteInput = must<HTMLInputElement>('invite');
const inviteField = must<HTMLElement>('invite-field');
const rememberInput = must<HTMLInputElement>('remember');
const submitButton = must<HTMLButtonElement>('submit');
const errorBox = must<HTMLElement>('error');
const probeLine = must<HTMLElement>('probe');
const subtitle = must<HTMLElement>('subtitle');
const modeToggle = must<HTMLButtonElement>('mode-toggle');
const forgetButton = must<HTMLButtonElement>('forget');
const revealButton = must<HTMLButtonElement>('reveal');
const sessionStrip = must<HTMLElement>('session-strip');
const sessionUser = must<HTMLElement>('session-user');

let mode: Mode = 'login';
let probeState: ProbeState = 'idle';
let probeTimer: number | undefined;
let busy = false;

boot();

function boot(): void {
  wireLocalMode();
  // WebCrypto only exists in a secure context. Over plain HTTP on a LAN address the browser hides
  // `crypto.subtle`, and the failure would otherwise surface as a mystery error on submit.
  if (globalThis.crypto?.subtle === undefined) {
    showError(
      '这个页面不是安全上下文（https 或 localhost），浏览器把加密接口关掉了，没法生成密钥。换成 https 打开。',
    );
    submitButton.disabled = true;
    form.dataset['insecure'] = 'true';
    return;
  }

  const remembered = readRemembered();
  if (remembered !== null) {
    backendInput.value = remembered.backend;
    usernameInput.value = remembered.username;
    passphraseInput.value = remembered.passphrase;
    rememberInput.checked = true;
    void runProbe(remembered.backend);
  }

  forgetButton.hidden = !hasRemembered();
  renderExistingSession();
  setMode('login');
  updateSubmitState();

  backendInput.addEventListener('input', () => {
    scheduleProbe();
    updateSubmitState();
  });
  usernameInput.addEventListener('input', updateSubmitState);
  passphraseInput.addEventListener('input', updateSubmitState);
  inviteInput.addEventListener('input', updateSubmitState);

  revealButton.addEventListener('click', () => {
    const revealing = passphraseInput.type === 'password';
    passphraseInput.type = revealing ? 'text' : 'password';
    revealButton.textContent = revealing ? '隐藏' : '显示';
    revealButton.setAttribute('aria-label', revealing ? '隐藏密码' : '显示密码');
  });

  modeToggle.addEventListener('click', () => setMode(mode === 'login' ? 'register' : 'login'));
  forgetButton.addEventListener('click', () => {
    clearRemembered();
    rememberInput.checked = false;
    forgetButton.hidden = true;
    showError('已清除这台设备上保存的账号信息。', 'info');
  });

  must<HTMLButtonElement>('session-exit').addEventListener('click', () => {
    clearSession();
    renderExistingSession();
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void submit();
  });
}

/**
 * "仅前端使用" lands here with the flag already set, so offer a one-click way out of it. Entering
 * cloud mode clears the flag; the next reload of / boots the full app with the session in place.
 */
function wireLocalMode(): void {
  if (!isLocalMode()) return;
  subtitle.textContent = '这台设备当前是「仅前端使用」。登录云端账号即可切换过去，数据从下一次同步开始。';
  const exit = document.createElement('button');
  exit.type = 'button';
  exit.id = 'local-exit';
  exit.className = 'link-button subtle';
  exit.textContent = '退出仅前端模式';
  exit.addEventListener('click', () => {
    clearLocalMode();
    globalThis.location.replace('/');
  });
  forgetButton.insertAdjacentElement('afterend', exit);
}

function setMode(next: Mode): void {
  mode = next;
  inviteField.hidden = next === 'login';
  subtitle.textContent =
    next === 'login'
      ? '登录你的云端账号，把那台设备上的数据搬过来。'
      : '用邀请码开一个新账号，数据从这一台开始。';
  submitButton.textContent = next === 'login' ? '登录' : '注册';
  modeToggle.textContent = next === 'login' ? '还没有账号？用邀请码注册' : '已经有账号了，去登录';
  passphraseInput.autocomplete = next === 'login' ? 'current-password' : 'new-password';
  hideError();
  updateSubmitState();
}

function scheduleProbe(): void {
  if (probeTimer !== undefined) clearTimeout(probeTimer);
  const raw = backendInput.value.trim();
  if (raw.length === 0) {
    probeState = 'idle';
    renderProbe();
    return;
  }
  probeTimer = setTimeout(() => {
    let normalized: string;
    try {
      normalized = normalizeBackendUrl(raw);
    } catch {
      probeState = 'error';
      probeLine.textContent = '地址格式不对';
      probeLine.dataset['state'] = 'error';
      return;
    }
    void runProbe(normalized);
  }, 400) as unknown as number;
}

async function runProbe(backend: string): Promise<void> {
  probeState = 'checking';
  renderProbe();
  try {
    await probeBackend(backend);
    probeState = 'ok';
    probeLine.textContent = '连得上，是 PureTavern 后端';
  } catch (error) {
    probeState = 'error';
    probeLine.textContent =
      error instanceof BackendError && error.code === 'timeout'
        ? '后端没有响应（超时）'
        : '连不上这个地址';
  }
  renderProbe();
}

function renderProbe(): void {
  probeLine.dataset['state'] = probeState;
  if (probeState === 'checking') probeLine.textContent = '正在检查…';
  if (probeState === 'idle') probeLine.textContent = '';
}

function updateSubmitState(): void {
  // The invite code is deliberately not a client-side requirement: the very first account on a
  // freshly deployed backend is created without one, and only the backend knows which case it is.
  const ready =
    backendInput.value.trim().length > 0 &&
    usernameInput.value.trim().length > 0 &&
    passphraseInput.value.length > 0;
  submitButton.disabled = busy || !ready;
}

async function submit(): Promise<void> {
  if (busy) return;

  hideError();
  let backend: string;
  try {
    backend = normalizeBackendUrl(backendInput.value);
  } catch {
    showError('后端地址看起来不对，应该像 https://your-worker.example.workers.dev 这样。');
    backendInput.focus();
    return;
  }

  const username = usernameInput.value.trim();
  const passphrase = passphraseInput.value;
  if (username.length === 0 || passphrase.length === 0) return;

  setBusy(true, '正在生成密钥…');
  try {
    const material = await deriveKeyMaterial(username, passphrase);
    setBusy(true, mode === 'login' ? '正在登录…' : '正在注册…');

    const session =
      mode === 'login'
        ? await login(backend, username, material.verifier)
        : await register(backend, username, material.verifier, inviteInput.value.trim());

    // The KEK outlives the login call so the data panel can encrypt without asking again; it lives
    // in sessionStorage and dies with the tab, same as the token.
    writeKek(material.kek);
    material.kek.fill(0);
    writeSession(backend, session);

    if (rememberInput.checked) {
      writeRemembered({ backend, username, passphrase });
    } else {
      clearRemembered();
    }

    setBusy(true, '登录成功，正在进入…');
    globalThis.location.replace(nextPath());
  } catch (error) {
    setBusy(false);
    // The server answers "invalid-credentials" for an unknown username on purpose (no account
    // enumeration). On a freshly deployed backend that is almost always "you never registered yet",
    // so say it out loud instead of leaving the user to guess.
    const hint =
      mode === 'login' && error instanceof BackendError && error.code === 'invalid-credentials'
        ? '\n如果这个后端刚部署、还没有任何账号，点下面那行去注册——第一个账号不需要邀请码。'
        : '';
    showError(`${describe(error)}${hint}`);
    if (hint !== '') modeToggle.classList.add('nudge');
    else modeToggle.classList.remove('nudge');
    if (error instanceof BackendError && error.code === 'invite-required') {
      inviteInput.focus();
    }
  }
}

function setBusy(next: boolean, label?: string): void {
  busy = next;
  submitButton.textContent = next ? (label ?? '请稍候…') : mode === 'login' ? '登录' : '注册';
  form.dataset['busy'] = next ? 'true' : 'false';
  updateSubmitState();
}

function showError(message: string, tone: 'error' | 'info' = 'error'): void {
  errorBox.textContent = message;
  errorBox.dataset['tone'] = tone;
  errorBox.hidden = false;
}

function hideError(): void {
  errorBox.hidden = true;
  errorBox.textContent = '';
}

function describe(error: unknown): string {
  if (!(error instanceof BackendError)) {
    return '出了点意外，再试一次。';
  }
  return ERROR_TEXT[error.code] ?? `出了点意外（${error.code}）。`;
}

const ERROR_TEXT: Partial<Record<BackendErrorCode, string>> = {
  'invalid-url': '后端地址看起来不对。',
  unreachable: '连不上这个后端：可能地址写错了，或者这台设备到不了它。',
  timeout: '后端半天没回应，稍后再试。',
  'not-pure-tavern': '这个地址有回应，但它不是 PureTavern 后端。',
  'invalid-credentials': '账号或密码不对。',
  'invite-required': '这个后端是邀请制，需要一个邀请码。',
  'invite-invalid': '邀请码无效，或者已经被用掉了。',
  'username-taken': '这个名字已经被占了，换一个。',
  'account-disabled': '这个账号被停用了。',
  'too-many-accounts': '这个后端的账号名额满了。',
  'invalid-request': '提交的内容后端不认，检查一下有没有奇怪的字符。',
  'server-error': '后端出错了，过一会儿再试。',
};

function renderExistingSession(): void {
  const session = readSession();
  const valid = session !== null && !isExpired(session);
  sessionStrip.hidden = !valid;
  if (session !== null && valid) sessionUser.textContent = session.account.username;
}

/** Only same-origin absolute paths are allowed as a redirect target. */
function nextPath(): string {
  const raw = new URLSearchParams(globalThis.location.search).get('next');
  if (raw === null) return '/';
  if (!raw.startsWith('/') || raw.startsWith('//')) return '/';
  return raw;
}

function must<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (element === null) throw new Error(`missing element #${id}`);
  return element as T;
}
