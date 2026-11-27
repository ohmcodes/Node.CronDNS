// First-run setup wizard: deploy token → account → 2FA → recovery codes.
import { get, post, errorMessage } from './api.js';
import { $, $$, busy, copyText, downloadText } from './util.js';
import { toast } from './toast.js';

const NR = { noRedirect: true };
const steps = $$('.steps li');
const panes = $$('[data-step]');

function show(step) {
  panes.forEach((p) => p.classList.toggle('hidden', p.dataset.step !== step));
  const order = ['token', 'account', 'totp', 'recovery'];
  const idx = order.indexOf(step);
  steps.forEach((li, i) => {
    li.classList.toggle('done', i < idx);
    li.classList.toggle('current', i === idx);
    if (i === idx) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
  });
  const first = $(`[data-step="${step}"] input:not([type="checkbox"])`) || $(`[data-step="${step}"] h2`);
  if (first) setTimeout(() => first.focus(), 30);
}

function setError(id, msg) {
  const n = document.getElementById(id);
  n.textContent = msg || '';
}

// ---- password strength ----
function strength(pw) {
  if (!pw) return { level: 0, text: '' };
  let score = 0;
  if (pw.length >= 12) score++;
  if (pw.length >= 16) score++;
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((r) => r.test(pw)).length;
  if (classes >= 3) score++;
  if (classes === 4 && pw.length >= 14) score++;
  if (pw.length < 12) score = Math.min(score, 1);
  const level = Math.max(1, Math.min(4, score));
  const text = pw.length < 12
    ? `Too short — ${12 - pw.length} more character${12 - pw.length === 1 ? '' : 's'} needed`
    : ['', 'Weak', 'Fair', 'Good', 'Strong'][level];
  return { level, text };
}

const pw = $('#password');
const pw2 = $('#password2');
const meter = $('#strength');
pw.addEventListener('input', () => {
  const s = strength(pw.value);
  meter.dataset.level = String(s.level);
  $('.fill', meter).style.width = `${s.level * 25}%`;
  $('#strength-text').textContent = s.text;
});

// ---- step 1: token ----
$('#form-token').addEventListener('submit', async (e) => {
  e.preventDefault();
  setError('err-token', '');
  const token = $('#token').value.trim();
  if (!token) { setError('err-token', 'Paste the deploy token.'); return; }
  const restore = busy(e.submitter || $('#form-token button[type="submit"]'), 'Checking…');
  try {
    await post('/api/setup/token', { token }, NR);
    show('account');
  } catch (err) {
    setError('err-token', errorMessage(err));
  } finally {
    restore();
  }
});

// ---- step 2: account ----
$('#form-account').addEventListener('submit', async (e) => {
  e.preventDefault();
  setError('err-account', '');
  const username = $('#username').value.trim();
  if (!username) { setError('err-account', 'Choose a username.'); return; }
  if (pw.value.length < 12) { setError('err-account', 'The password must be at least 12 characters.'); return; }
  if (pw.value !== pw2.value) { setError('err-account', 'The passwords do not match.'); pw2.setAttribute('aria-invalid', 'true'); return; }
  pw2.removeAttribute('aria-invalid');
  const restore = busy(e.submitter || $('#form-account button[type="submit"]'), 'Creating…');
  try {
    const r = await post('/api/setup/account', { username, password: pw.value }, NR);
    const img = $('#qr');
    img.addEventListener('error', () => {
      $('#qr-wrap').classList.add('hidden');
      $('#qr-fallback').classList.remove('hidden');
    }, { once: true });
    img.src = r.qrDataUrl;
    $('#secret').textContent = r.secret;
    $('#otpauth').href = r.otpauthUrl;
    show('totp');
  } catch (err) {
    setError('err-account', errorMessage(err));
  } finally {
    restore();
  }
});

$('#copy-secret').addEventListener('click', async () => {
  const ok = await copyText($('#secret').textContent);
  toast(ok ? 'Secret copied' : 'Copy failed — select the text manually', { type: ok ? 'ok' : 'warn' });
});

// ---- step 3: TOTP ----
const codeInput = $('#code');
codeInput.addEventListener('input', () => { codeInput.value = codeInput.value.replace(/\D/g, '').slice(0, 6); });
$('#form-totp').addEventListener('submit', async (e) => {
  e.preventDefault();
  setError('err-totp', '');
  const code = codeInput.value.trim();
  if (!/^\d{6}$/.test(code)) { setError('err-totp', 'Enter the 6-digit code from your authenticator app.'); return; }
  const restore = busy(e.submitter || $('#form-totp button[type="submit"]'), 'Verifying…');
  try {
    const r = await post('/api/setup/confirm', { code }, NR);
    renderCodes(r.recoveryCodes || []);
    show('recovery');
  } catch (err) {
    setError('err-totp', errorMessage(err));
    codeInput.select();
  } finally {
    restore();
  }
});

// ---- step 4: recovery codes ----
let codes = [];
function renderCodes(list) {
  codes = list;
  const ul = $('#codes');
  ul.textContent = '';
  list.forEach((c) => {
    const li = document.createElement('li');
    li.textContent = c;
    ul.append(li);
  });
}
const codesText = () => `CronDNS recovery codes (${location.host})\nGenerated ${new Date().toISOString()}\nEach code works once.\n\n${codes.join('\n')}\n`;
$('#copy-codes').addEventListener('click', async () => {
  const ok = await copyText(codes.join('\n'));
  toast(ok ? 'Recovery codes copied' : 'Copy failed — select the codes manually', { type: ok ? 'ok' : 'warn' });
});
$('#download-codes').addEventListener('click', () => downloadText('crondns-recovery-codes.txt', codesText()));
$('#saved').addEventListener('change', (e) => { $('#finish').disabled = !e.target.checked; });
$('#finish').addEventListener('click', () => location.assign('/'));

// ---- boot ----
(async function main() {
  try {
    const s = await get('/api/setup/status', undefined, NR);
    if (!s.needsSetup) { location.replace('/login'); return; }
  } catch (err) {
    toast(`Could not reach the server: ${errorMessage(err)}`, { type: 'error' });
  }
  show('token');
})();
