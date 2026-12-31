/**
 * Tiny synchronous event bus shared by frontend modules.
 * Modules subscribe to semantic events instead of importing each other, which
 * keeps the editor, explorer, panels and workspace manager decoupled.
 */
const listeners = new Map();

function addListener(event, handler, once) {
  if (typeof handler !== 'function') throw new TypeError('Event handler must be a function');
  if (!listeners.has(event)) listeners.set(event, new Set());
  const wrapped = once
    ? (payload) => {
        listeners.get(event)?.delete(wrapped);
        handler(payload);
      }
    : handler;
  listeners.get(event).add(wrapped);
  return () => listeners.get(event)?.delete(wrapped);
}

export const bus = {
  on(event, handler) {
    return addListener(event, handler, false);
  },
  once(event, handler) {
    return addListener(event, handler, true);
  },
  off(event, handler) {
    listeners.get(event)?.delete(handler);
  },
  emit(event, payload) {
    const handlers = listeners.get(event);
    if (!handlers || handlers.size === 0) return;
    for (const handler of [...handlers]) {
      try {
        handler(payload);
      } catch (error) {
        console.error(`[events] listener for "${event}" failed`, error);
      }
    }
  },
  clear(event) {
    if (event) listeners.delete(event);
    else listeners.clear();
  },
};
