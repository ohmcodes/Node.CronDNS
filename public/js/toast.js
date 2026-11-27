// Toast notifications in an aria-live region.
import { el, icons } from './util.js';

let region = null;

function ensureRegion() {
  if (region && document.body.contains(region)) return region;
  region = el('div', { class: 'toasts', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'false' });
  document.body.append(region);
  return region;
}

/**
 * toast('Saved', { type: 'ok' | 'error' | 'warn' | 'info', timeout: ms })
 * Errors stay longer by default. Returns a dismiss function.
 */
export function toast(message, { type = 'info', timeout } = {}) {
  const r = ensureRegion();
  const ms = timeout ?? (type === 'error' ? 9000 : 4500);
  const close = el('button', { class: 'close', type: 'button', 'aria-label': 'Dismiss notification', html: icons.close });
  close.querySelector('svg').setAttribute('width', '14');
  close.querySelector('svg').setAttribute('height', '14');
  const node = el('div', { class: `toast ${type}`, role: type === 'error' ? 'alert' : undefined },
    el('div', { class: 'msg', text: message }),
    close);

  let timer;
  const dismiss = () => {
    clearTimeout(timer);
    node.classList.add('leaving');
    setTimeout(() => node.remove(), 260);
  };
  close.addEventListener('click', dismiss);
  node.addEventListener('mouseenter', () => clearTimeout(timer));
  node.addEventListener('mouseleave', () => { if (ms > 0) timer = setTimeout(dismiss, 2000); });

  r.append(node);
  if (ms > 0) timer = setTimeout(dismiss, ms);
  return dismiss;
}

export const toastOk = (m) => toast(m, { type: 'ok' });
export const toastError = (m) => toast(m, { type: 'error' });
export const toastWarn = (m) => toast(m, { type: 'warn' });
