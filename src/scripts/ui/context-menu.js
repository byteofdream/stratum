/**
 * Global context menu. A single floating menu is reused for tabs, the explorer
 * and the editor. Supports separators, labels, disabled and danger items,
 * check marks and full keyboard navigation.
 */
import { el, icon } from './dom.js';

let closeCurrent = null;

export function closeContextMenu() {
  if (closeCurrent) closeCurrent();
}

/**
 * @param {Array<object>} items
 * @param {{x:number, y:number, onClose?:Function, ariaLabel?:string}} options
 */
export function showContextMenu(items, { x, y, onClose, ariaLabel = 'Context menu' } = {}) {
  closeContextMenu();
  const root = document.getElementById('context-menu-root');
  if (!root) return null;

  const menu = el('div', {
    class: 'context-menu',
    role: 'menu',
    'aria-label': ariaLabel,
    tabindex: '-1',
  });

  const buttons = [];
  for (const item of items) {
    if (!item) continue;
    if (item.type === 'separator') {
      menu.appendChild(el('div', { class: 'menu-separator', role: 'separator' }));
      continue;
    }
    if (item.type === 'label') {
      menu.appendChild(el('div', { class: 'menu-label', text: item.label }));
      continue;
    }
    const button = el('button', {
      type: 'button',
      class: ['menu-item', item.danger ? 'menu-item--danger' : '', item.checked ? 'is-checked' : ''].filter(Boolean).join(' '),
      role: item.checked !== undefined ? 'menuitemcheckbox' : 'menuitem',
      'aria-checked': item.checked !== undefined ? String(Boolean(item.checked)) : null,
      disabled: Boolean(item.disabled),
      tabindex: '-1',
    },
    item.icon ? icon(item.icon, { size: 'sm', className: 'menu-item__icon' }) : null,
    el('span', { class: 'menu-item__label', text: item.label }),
    item.shortcut ? el('span', { class: 'menu-item__shortcut', text: item.shortcut }) : null,
    );
    button.addEventListener('click', () => {
      if (item.disabled) return;
      close();
      try {
        item.onClick?.();
      } catch (error) {
        console.error('[context-menu] action failed', error);
      }
    });
    buttons.push(button);
    menu.appendChild(button);
  }

  if (buttons.length === 0) return null;

  root.appendChild(menu);

  // Position within the viewport after measuring the real menu size.
  const rect = menu.getBoundingClientRect();
  const margin = 8;
  const left = Math.max(margin, Math.min(x, window.innerWidth - rect.width - margin));
  const top = Math.max(margin, Math.min(y, window.innerHeight - rect.height - margin));
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;

  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    menu.remove();
    document.removeEventListener('pointerdown', onPointerDown, true);
    document.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('resize', close);
    window.removeEventListener('blur', close);
    document.removeEventListener('wheel', onScroll, true);
    if (closeCurrent === close) closeCurrent = null;
    try {
      onClose?.();
    } catch {
      // Ignore user cleanup errors.
    }
  }

  function onPointerDown(event) {
    if (!menu.contains(event.target)) close();
  }

  function focusItem(index) {
    const enabled = buttons.filter((button) => !button.disabled);
    if (enabled.length === 0) return;
    const next = ((index % enabled.length) + enabled.length) % enabled.length;
    enabled[next].focus({ preventScroll: true });
  }

  function onKeyDown(event) {
    const enabled = buttons.filter((button) => !button.disabled);
    const current = enabled.indexOf(document.activeElement);
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      focusItem(current + 1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      focusItem(current <= 0 ? enabled.length - 1 : current - 1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      focusItem(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      focusItem(enabled.length - 1);
    } else if (event.key === 'Enter' || event.key === ' ') {
      if (document.activeElement instanceof HTMLButtonElement && menu.contains(document.activeElement)) {
        event.preventDefault();
        document.activeElement.click();
      }
    }
  }

  function onScroll(event) {
    if (!menu.contains(event.target)) close();
  }

  closeCurrent = close;
  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('resize', close);
  window.addEventListener('blur', close);
  document.addEventListener('wheel', onScroll, true);
  menu.focus({ preventScroll: true });
  return menu;
}
