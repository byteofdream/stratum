/**
 * Modal dialog system with focus trap, Escape/overlay dismissal, async action
 * buttons with inline validation errors, and a promise-based result.
 */
import { el, icon } from './dom.js';
import { errorMessage } from './format.js';

let active = null;
let dialogCounter = 0;

export function isDialogOpen() {
  return active !== null;
}

function getFocusable(root) {
  return [...root.querySelectorAll(
    'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
  )].filter((node) => node.getClientRects().length > 0);
}

/**
 * Opens a dialog.
 *
 * @param {object} options
 * @param {string} options.title
 * @param {string} [options.subtitle]
 * @param {string} [options.iconName]
 * @param {'default'|'danger'} [options.tone]
 * @param {'sm'|'lg'|'settings'|''} [options.size]
 * @param {Node|string|Function} [options.body]
 * @param {Array<{label:string, variant?:string, icon?:string, value?:any, autofocus?:boolean, onClick?:Function}>} [options.actions]
 * @param {boolean} [options.dismissible=true]
 * @param {boolean} [options.flush=false]
 * @param {string} [options.footerClass]
 * @returns {Promise<any>} action value, or null when dismissed
 */
export function openDialog(options) {
  if (active) active.close(null, true);

  return new Promise((resolve) => {
    const {
      title = '',
      subtitle = '',
      iconName = '',
      tone = 'default',
      size = '',
      body = null,
      actions = [],
      dismissible = true,
      flush = false,
      footerClass = '',
      className = '',
    } = options;

    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const titleId = `dialog-title-${++dialogCounter}`;
    const overlay = el('div', { class: 'dialog-overlay' });
    const dialog = el('div', {
      class: ['dialog', size ? `dialog--${size}` : '', className].filter(Boolean).join(' '),
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': titleId,
      tabindex: '-1',
    });

    let closed = false;
    let busy = false;
    let footerButtons = [];

    const header = el('div', { class: 'dialog__header' },
      iconName ? el('div', { class: `dialog__badge${tone === 'danger' ? ' dialog__badge--danger' : ''}` }, icon(iconName, { size: 'lg' })) : null,
      el('div', { class: 'dialog__heading' },
        el('h2', { class: 'dialog__title', id: titleId, text: title }),
        subtitle ? el('div', { class: 'dialog__subtitle', text: subtitle }) : null,
      ),
      dismissible
        ? el('button', {
            type: 'button',
            class: 'icon-btn dialog__close',
            'aria-label': 'Close dialog',
            'data-tooltip': 'Close',
            onClick: () => close(null),
          }, icon('close'))
        : null,
    );

    const errorBox = el('div', { class: 'dialog__error', hidden: true },
      icon('error', { size: 'sm' }),
      el('span'),
    );

    const setError = (message) => {
      const text = errorBox.querySelector('span');
      if (!message) {
        errorBox.hidden = true;
        text.textContent = '';
        return;
      }
      text.textContent = String(message);
      errorBox.hidden = false;
    };

    const bodyWrap = el('div', { class: `dialog__body${flush ? ' dialog__body--flush' : ''}` });

    const close = (value, immediate = false) => {
      if (closed) return;
      closed = true;
      document.removeEventListener('keydown', onKeyDown, true);
      const finish = () => {
        overlay.remove();
        if (active === instance) active = null;
        if (previousFocus?.isConnected) {
          try {
            previousFocus.focus({ preventScroll: true });
          } catch {
            // The previous element may no longer be focusable.
          }
        }
        resolve(value);
      };
      if (immediate) {
        finish();
      } else {
        overlay.classList.add('is-closing');
        setTimeout(finish, 130);
      }
    };

    const api = {
      dialog,
      close,
      setError,
      get body() { return bodyWrap; },
      get footer() { return footer; },
    };

    let bodyContent = null;
    if (typeof body === 'function') bodyContent = body(api);
    else if (typeof body === 'string') bodyContent = el('div', { class: 'dialog__message', text: body });
    else bodyContent = body;

    if (!flush) bodyWrap.appendChild(errorBox);
    if (bodyContent) bodyWrap.appendChild(bodyContent);

    const footer = el('div', { class: ['dialog__footer', footerClass].filter(Boolean).join(' ') });

    const handleAction = async (action, button) => {
      if (busy || closed) return;
      if (typeof action.onClick !== 'function') {
        close(action.value !== undefined ? action.value : action.label);
        return;
      }
      busy = true;
      setError('');
      footerButtons.forEach((item) => { item.disabled = true; });
      button.classList.add('is-busy');
      try {
        const result = await action.onClick(api);
        if (result === false) return;
        close(result !== undefined ? result : (action.value !== undefined ? action.value : action.label));
      } catch (error) {
        setError(errorMessage(error));
      } finally {
        busy = false;
        if (!closed) {
          footerButtons.forEach((item) => { item.disabled = false; });
          button.classList.remove('is-busy');
        }
      }
    };

    footerButtons = actions.map((action) => {
      const variant = action.variant ?? 'text';
      const button = el('button', {
        type: 'button',
        class: ['btn', `btn--${variant}`, action.className ?? ''].filter(Boolean).join(' '),
        autofocus: Boolean(action.autofocus),
        dataset: { dialogAction: String(action.value ?? action.label) },
      });
      if (action.icon) button.appendChild(icon(action.icon, { size: 'sm' }));
      button.appendChild(document.createTextNode(action.label));
      button.addEventListener('click', () => handleAction(action, button));
      footer.appendChild(button);
      return button;
    });

    dialog.append(header, bodyWrap, footer);
    overlay.appendChild(dialog);
    document.getElementById('overlay-root').appendChild(overlay);

    const instance = { overlay, dialog, close };
    active = instance;

    // Focus preference: explicit autofocus → first editable field → footer.
    const explicit = dialog.querySelector('[autofocus]');
    const firstField = bodyWrap.querySelector('input:not([type="hidden"]):not([disabled]), textarea:not([disabled]), select:not([disabled])');
    const target = explicit || firstField || footerButtons[0] || dialog;
    requestAnimationFrame(() => {
      if (closed) return;
      try {
        target.focus({ preventScroll: true });
        if (target instanceof HTMLInputElement && target.type !== 'checkbox' && target.type !== 'radio') target.select();
      } catch {
        dialog.focus();
      }
    });

    overlay.addEventListener('mousedown', (event) => {
      if (event.target === overlay && dismissible) close(null);
    });

    function onKeyDown(event) {
      if (active !== instance || closed) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (dismissible && !busy) close(null);
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = getFocusable(dialog);
      if (focusable.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const focused = document.activeElement;
      if (event.shiftKey) {
        if (focused === first || !dialog.contains(focused)) {
          event.preventDefault();
          last.focus();
        }
      } else if (focused === last || !dialog.contains(focused)) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener('keydown', onKeyDown, true);
  });
}

/**
 * Confirmation dialog. Resolves `true` only when the confirm action is chosen.
 */
export function confirmDialog({
  title,
  subtitle = '',
  message = '',
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'danger',
  iconName,
  details = null,
}) {
  const messageNode = el('div', { class: 'dialog__message' }, message, details);
  return openDialog({
    title,
    subtitle,
    iconName: iconName ?? (tone === 'danger' ? 'warning' : 'help'),
    tone,
    size: 'sm',
    body: messageNode,
    actions: [
      {
        label: cancelLabel,
        variant: 'text',
        value: false,
        autofocus: tone === 'danger',
      },
      {
        label: confirmLabel,
        variant: tone === 'danger' ? 'danger' : 'filled',
        value: true,
        autofocus: tone !== 'danger',
      },
    ],
  }).then((value) => value === true);
}

/** Simple informational dialog with a single OK button. */
export function alertDialog({ title, message, iconName = 'info', confirmLabel = 'OK' }) {
  return openDialog({
    title,
    iconName,
    size: 'sm',
    body: typeof message === 'string' ? message : el('div', { class: 'dialog__message' }, message),
    actions: [{ label: confirmLabel, variant: 'filled', value: true, autofocus: true }],
  });
}
