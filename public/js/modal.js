// Modal dialogs built on <dialog> (native focus trap, Esc to close).
import { el, icons } from './util.js';

/**
 * openModal({ title, body: Node|Node[], actions: [{ label, value, variant, autofocus, type }], wide, onClose })
 * Returns { dialog, body, foot, close(value), result: Promise<value> }.
 * An action with `value` closes the modal with that value; an action with `onClick`
 * runs the handler instead (return false or nothing to keep it open; call close yourself).
 */
export function openModal({ title, body, actions = [], wide = false, dismissible = true } = {}) {
  const titleId = `m-${Math.random().toString(36).slice(2, 9)}`;
  const dialog = el('dialog', { class: `modal${wide ? ' wide' : ''}`, 'aria-labelledby': titleId });
  const closeBtn = el('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'Close dialog', html: icons.close });
  const head = el('div', { class: 'modal-head' }, el('h2', { id: titleId, text: title || '' }), dismissible ? closeBtn : null);
  const bodyEl = el('div', { class: 'modal-body' });
  if (body) bodyEl.append(...(Array.isArray(body) ? body : [body]));
  const foot = el('div', { class: 'modal-foot' });

  let resolveFn;
  const result = new Promise((res) => { resolveFn = res; });
  let settled = false;

  const close = (value = null) => {
    if (settled) return;
    settled = true;
    resolveFn(value);
    if (dialog.open) dialog.close();
    setTimeout(() => dialog.remove(), 50);
  };

  for (const a of actions) {
    const b = el('button', {
      type: 'button',
      class: `btn ${a.variant ? `btn-${a.variant}` : ''}`.trim(),
      text: a.label,
    });
    if (a.autofocus) b.setAttribute('autofocus', '');
    if (a.id) b.id = a.id;
    b.addEventListener('click', async () => {
      if (a.onClick) {
        await a.onClick({ close, button: b, dialog });
      } else {
        close(a.value === undefined ? null : a.value);
      }
    });
    a.button = b;
    foot.append(b);
  }

  closeBtn.addEventListener('click', () => close(null));
  dialog.addEventListener('cancel', (ev) => {
    if (!dismissible) { ev.preventDefault(); return; }
    ev.preventDefault();
    close(null);
  });
  // Click on the backdrop closes it.
  dialog.addEventListener('mousedown', (ev) => {
    if (dismissible && ev.target === dialog) {
      const r = dialog.getBoundingClientRect();
      const inside = ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom;
      if (!inside) close(null);
    }
  });

  dialog.append(head, bodyEl);
  if (actions.length) dialog.append(foot);
  document.body.append(dialog);
  dialog.showModal();

  return { dialog, body: bodyEl, foot, close, result };
}

/**
 * A "2FA code" input for step-up confirmation of destructive actions
 * (job delete, Namecheap apply/restore). The server expects it as body.totp.
 * Returns { node, input, value(), clear(), focus() }.
 */
export function totpField({ hint = 'Enter the current code from your authenticator app (or a recovery code).' } = {}) {
  const id = `totp-${Math.random().toString(36).slice(2, 9)}`;
  const input = el('input', {
    id,
    class: 'input mono totp-input',
    type: 'text',
    inputmode: 'numeric',
    autocomplete: 'one-time-code',
    maxlength: '9',
    placeholder: '000000',
    spellcheck: 'false',
    'aria-describedby': `${id}-hint`,
  });
  const node = el('div', { class: 'field totp-field' },
    el('label', { class: 'label', for: id, text: '2FA code' }),
    input,
    el('small', { id: `${id}-hint`, class: 'dim', text: hint }));
  return {
    node,
    input,
    value: () => input.value.trim(),
    clear: () => { input.value = ''; },
    focus: () => setTimeout(() => input.focus(), 0),
  };
}

/** True when an API error means the step-up 2FA code was missing or wrong. */
export function isStepUpError(err) {
  return !!err && (err.code === 'STEP_UP_FAILED' || err.code === 'STEP_UP_REQUIRED');
}

/**
 * confirmModal({ title, message, confirmLabel, danger, checkbox: { label, checked } })
 * Resolves { confirmed: true, checked } or null when cancelled.
 */
export async function confirmModal({ title = 'Are you sure?', message = '', confirmLabel = 'Confirm', danger = false, checkbox = null, extra = null } = {}) {
  const parts = [];
  if (message) parts.push(el('p', { class: 'dim', text: message }));
  if (extra) parts.push(extra);
  let cb = null;
  if (checkbox) {
    cb = el('input', { type: 'checkbox' });
    cb.checked = !!checkbox.checked;
    parts.push(el('label', { class: 'check' }, cb, el('span', { text: checkbox.label })));
  }
  const m = openModal({
    title,
    body: parts,
    actions: [
      { label: 'Cancel', value: false },
      { label: confirmLabel, value: true, variant: danger ? 'danger' : 'primary', autofocus: true },
    ],
  });
  const ok = await m.result;
  if (!ok) return null;
  return { confirmed: true, checked: cb ? cb.checked : false };
}
