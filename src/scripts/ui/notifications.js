/**
 * Snackbar notifications. Notifications queue up, auto-dismiss and optionally
 * expose one action button. Errors stay a little longer and use role="alert".
 */
import { el, icon } from './dom.js';

const MAX_QUEUE = 6;
const queue = [];
let current = null;
let root = null;

function ensureRoot() {
  if (!root) root = document.getElementById('snackbar-root');
  return root;
}

function iconFor(type) {
  switch (type) {
    case 'success': return 'check_circle';
    case 'error': return 'error';
    case 'warning': return 'warning';
    default: return 'info';
  }
}

function showNext() {
  if (current || queue.length === 0) return;
  const container = ensureRoot();
  if (!container) return;
  const item = queue.shift();

  const snackbar = el('div', {
    class: `snackbar snackbar--${item.type}`,
    role: item.type === 'error' ? 'alert' : 'status',
  });
  let dismissTimer = null;
  let closed = false;

  const dismiss = () => {
    if (closed) return;
    closed = true;
    if (dismissTimer) clearTimeout(dismissTimer);
    snackbar.classList.add('is-leaving');
    setTimeout(() => {
      snackbar.remove();
      current = null;
      showNext();
    }, 170);
  };

  const content = el('div', { class: 'snackbar__content' },
    item.title ? el('div', { class: 'snackbar__title', text: item.title }) : null,
    el('div', { class: 'snackbar__message', text: item.message }),
  );

  snackbar.append(
    icon(iconFor(item.type), { size: 'md', className: 'snackbar__icon' }),
    content,
  );

  if (item.action?.label && typeof item.action.onClick === 'function') {
    snackbar.appendChild(el('button', {
      type: 'button',
      class: 'snackbar__action',
      text: item.action.label,
      onClick: () => {
        try {
          item.action.onClick();
        } finally {
          dismiss();
        }
      },
    }));
  }

  snackbar.appendChild(el('button', {
    type: 'button',
    class: 'icon-btn icon-btn--sm snackbar__close',
    'aria-label': 'Dismiss notification',
    onClick: dismiss,
  }, icon('close', { size: 'sm' })));

  container.appendChild(snackbar);
  current = snackbar;

  const duration = item.duration ?? (item.type === 'error' ? 6500 : 4200);
  if (duration > 0) {
    dismissTimer = setTimeout(dismiss, duration);
    snackbar.addEventListener('mouseenter', () => clearTimeout(dismissTimer));
    snackbar.addEventListener('mouseleave', () => {
      if (!closed) dismissTimer = setTimeout(dismiss, 1600);
    });
  }
}

/**
 * @param {string} message
 * @param {{type?: 'info'|'success'|'warning'|'error', title?: string, duration?: number, action?: {label: string, onClick: Function}}} options
 */
export function notify(message, options = {}) {
  if (queue.length >= MAX_QUEUE) queue.shift();
  queue.push({
    message: String(message ?? ''),
    type: options.type ?? 'info',
    title: options.title ?? '',
    duration: options.duration,
    action: options.action ?? null,
  });
  showNext();
}

notify.success = (message, options = {}) => notify(message, { ...options, type: 'success' });
notify.error = (message, options = {}) => notify(message, { ...options, type: 'error' });
notify.warning = (message, options = {}) => notify(message, { ...options, type: 'warning' });
notify.info = (message, options = {}) => notify(message, { ...options, type: 'info' });
