// Reconnecting WebSocket client with simple pub/sub by message type.
// Server messages are { type, data }. Types: hello, ip, metrics, jobs, event.

const handlers = new Map();      // type -> Set<fn>
const statusHandlers = new Set(); // fn(state) where state = connecting|open|closed
let socket = null;
let attempt = 0;
let reconnectTimer = null;
let state = 'closed';
let started = false;

const MAX_DELAY = 30000;

function setState(next) {
  state = next;
  statusHandlers.forEach((fn) => { try { fn(next); } catch (e) { console.error(e); } });
}

function url() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${location.host}/ws`;
}

function scheduleReconnect() {
  clearTimeout(reconnectTimer);
  const base = Math.min(MAX_DELAY, 1000 * 2 ** attempt);
  const delay = base / 2 + Math.random() * (base / 2); // jitter
  attempt += 1;
  reconnectTimer = setTimeout(open, delay);
}

function open() {
  clearTimeout(reconnectTimer);
  setState('connecting');
  try {
    socket = new WebSocket(url());
  } catch (err) {
    console.warn('[ws] failed to construct', err);
    setState('closed');
    scheduleReconnect();
    return;
  }

  socket.addEventListener('open', () => {
    attempt = 0;
    setState('open');
  });

  socket.addEventListener('message', (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    if (!msg || typeof msg.type !== 'string') return;
    dispatch(msg);
  });

  socket.addEventListener('close', (ev) => {
    socket = null;
    setState('closed');
    if (ev.code === 4401) {
      // Session expired / not logged in.
      location.assign('/login');
      return;
    }
    scheduleReconnect();
  });

  socket.addEventListener('error', () => {
    // 'close' follows; nothing else to do.
  });
}

function dispatch(msg) {
  const set = handlers.get(msg.type);
  if (set) set.forEach((fn) => { try { fn(msg.data); } catch (e) { console.error('[ws] handler', e); } });
  const any = handlers.get('*');
  if (any) any.forEach((fn) => { try { fn(msg); } catch (e) { console.error(e); } });
}

/**
 * Deliver a message as if it came over the socket. Used by the REST polling
 * fallback (layout.js) when the WebSocket can't connect.
 */
export function emitLocal(type, data) {
  dispatch({ type, data });
}

/** True when some page code listens for this message type. */
export function hasHandlers(type) {
  return (handlers.get(type)?.size || 0) > 0;
}

/** Start the connection (idempotent). */
export function connect() {
  if (started) return;
  started = true;
  open();
  // Reconnect quickly when the tab becomes visible / network returns.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !socket) { attempt = 0; open(); }
  });
  window.addEventListener('online', () => { if (!socket) { attempt = 0; open(); } });
}

/** Subscribe to a message type. Returns an unsubscribe function. */
export function on(type, fn) {
  if (!handlers.has(type)) handlers.set(type, new Set());
  handlers.get(type).add(fn);
  return () => handlers.get(type).delete(fn);
}

export function onStatus(fn) {
  statusHandlers.add(fn);
  fn(state);
  return () => statusHandlers.delete(fn);
}

export function getState() { return state; }
