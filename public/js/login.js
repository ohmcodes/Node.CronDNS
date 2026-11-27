// Login: username/password → TOTP (or recovery code) → dashboard.
import { get, post, errorMessage } from './api.js';
import { $, busy } from './util.js';

const NR = { noRedirect: true };
const credForm = $('#form-cred');
const mfaForm = $('#form-mfa');
const code = $('#code');
const toggle = $('#toggle-recovery');
let recoveryMode = false;

function setMode(recovery) {
  recoveryMode = recovery;
  code.value = '';
  code.removeAttribute('aria-invalid');
  $('#err-mfa').textContent = '';
  if (recovery) {
    $('#code-label').textContent = 'Recovery code';
    code.setAttribute('inputmode', 'text');
    code.setAttribute('autocomplete', 'off');
    code.setAttribute('maxlength', '9');
    code.placeholder = 'xxxx-xxxx';
    code.classList.remove('code-input');
    code.classList.add('mono');
    $('#mfa-hint').textContent = 'Each recovery code can be used once.';
    toggle.textContent = 'Use authenticator code instead';
  } else {
    $('#code-label').textContent = 'Authenticator code';
    code.setAttribute('inputmode', 'numeric');
    code.setAttribute('autocomplete', 'one-time-code');
    code.setAttribute('maxlength', '6');
    code.placeholder = '000000';
    code.classList.add('code-input');
    code.classList.remove('mono');
    $('#mfa-hint').textContent = 'Enter the 6-digit code from your authenticator app.';
    toggle.textContent = 'Use a recovery code';
  }
  code.focus();
}

toggle.addEventListener('click', () => setMode(!recoveryMode));
code.addEventListener('input', () => {
  if (!recoveryMode) {
    code.value = code.value.replace(/\D/g, '').slice(0, 6);
    if (code.value.length === 6) mfaForm.requestSubmit();
  }
});

credForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#err-cred').textContent = '';
  const username = $('#username').value.trim();
  const password = $('#password').value;
  if (!username || !password) { $('#err-cred').textContent = 'Enter your username and password.'; return; }
  const restore = busy(e.submitter || $('#form-cred button[type="submit"]'), 'Signing in…');
  try {
    const r = await post('/api/auth/login', { username, password }, NR);
    if (r && r.mfaRequired === false) { location.assign('/'); return; }
    credForm.classList.add('hidden');
    mfaForm.classList.remove('hidden');
    setMode(false);
  } catch (err) {
    if (err.status === 409 && err.code === 'SETUP_REQUIRED') { location.assign('/setup'); return; }
    $('#err-cred').textContent = errorMessage(err);
    $('#password').select();
  } finally {
    restore();
  }
});

mfaForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const value = code.value.trim();
  const valid = recoveryMode ? /^[A-Za-z0-9]{4}-?[A-Za-z0-9]{4}$/.test(value) : /^\d{6}$/.test(value);
  if (!valid) {
    $('#err-mfa').textContent = recoveryMode ? 'Recovery codes look like xxxx-xxxx.' : 'Enter all 6 digits.';
    code.setAttribute('aria-invalid', 'true');
    return;
  }
  const btn = $('#form-mfa button[type="submit"]');
  const restore = busy(btn, 'Verifying…');
  try {
    await post('/api/auth/mfa', { code: value }, NR);
    location.assign('/');
  } catch (err) {
    restore();
    $('#err-mfa').textContent = errorMessage(err);
    code.setAttribute('aria-invalid', 'true');
    code.select();
    // Session lost (e.g. the MFA step expired): back to the password step.
    if (err.status === 401 && err.code === 'AUTH') {
      mfaForm.classList.add('hidden');
      credForm.classList.remove('hidden');
      $('#err-cred').textContent = 'Your sign-in expired. Please enter your password again.';
    }
  }
});

$('#back').addEventListener('click', () => {
  mfaForm.classList.add('hidden');
  credForm.classList.remove('hidden');
  $('#password').value = '';
  $('#password').focus();
});

(async function main() {
  try {
    const s = await get('/api/setup/status', undefined, NR);
    if (s.needsSetup) { location.replace('/setup'); return; }
  } catch { /* server will tell us on submit */ }
  try {
    await get('/api/auth/me', undefined, NR);
    location.replace('/'); // already logged in
  } catch { /* not logged in — expected */ }
})();
