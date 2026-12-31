/**
 * Minimal DOM builder. Avoids framework dependencies and keeps user-provided
 * strings out of innerHTML by assigning them through textContent.
 */
export function el(tag, props = null, ...children) {
  const node = document.createElement(tag);
  if (props) {
    for (const [key, value] of Object.entries(props)) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'class') {
        node.className = Array.isArray(value) ? value.filter(Boolean).join(' ') : value;
      } else if (key === 'dataset') {
        for (const [dataKey, dataValue] of Object.entries(value)) {
          if (dataValue !== null && dataValue !== undefined) node.dataset[dataKey] = String(dataValue);
        }
      } else if (key === 'style' && typeof value === 'object') {
        Object.assign(node.style, value);
      } else if (key === 'text') {
        node.textContent = String(value);
      } else if (key === 'html') {
        // Only for static, trusted markup authored inside STRATUM.
        node.innerHTML = value;
      } else if (key.startsWith('on') && typeof value === 'function') {
        node.addEventListener(key.slice(2).toLowerCase(), value);
      } else if (key === 'value') {
        node.value = value;
      } else if (['checked', 'disabled', 'selected', 'readOnly', 'required', 'hidden', 'autofocus', 'draggable'].includes(key)) {
        node[key] = Boolean(value);
      } else if (key === 'tabindex') {
        node.setAttribute('tabindex', String(value));
      } else if (value === true) {
        node.setAttribute(key, '');
      } else {
        node.setAttribute(key, String(value));
      }
    }
  }
  appendChildren(node, children);
  return node;
}

export function appendChildren(node, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    if (child instanceof Node) node.appendChild(child);
    else node.appendChild(document.createTextNode(String(child)));
  }
  return node;
}

export function icon(name, { size = 'md', filled = false, className = '', title = '' } = {}) {
  const node = el('span', {
    class: ['icon', `icon--${size}`, filled ? 'icon--filled' : '', className].filter(Boolean).join(' '),
    'aria-hidden': title ? null : 'true',
    'aria-label': title || null,
    role: title ? 'img' : null,
  });
  node.textContent = name;
  return node;
}

export function clear(node) {
  if (!node) return node;
  while (node.firstChild) node.removeChild(node.firstChild);
  return node;
}

export function replace(node, ...children) {
  clear(node);
  appendChildren(node, children);
  return node;
}

export function $(selector, root = document) {
  return root.querySelector(selector);
}

export function $$(selector, root = document) {
  return [...root.querySelectorAll(selector)];
}

/** Creates a button element with an icon and label. */
export function iconButton(iconName, { label, tooltip, className = '', onClick, dataset, size = 'md', disabled = false, ...rest } = {}) {
  const button = el('button', {
    type: 'button',
    class: ['icon-btn', className].filter(Boolean).join(' '),
    'aria-label': label ?? tooltip ?? iconName,
    'data-tooltip': tooltip ?? null,
    disabled,
    dataset,
    onClick,
    ...rest,
  }, icon(iconName, { size }));
  return button;
}

/** Lays out a small empty-state block for panels and sidebars. */
export function emptyState({ iconName, title, text, actions = [], className = '' }) {
  return el('div', { class: ['panel-empty', className].filter(Boolean).join(' ') },
    el('div', { class: 'panel-empty__icon' }, icon(iconName, { size: 'lg' })),
    title ? el('div', { class: 'panel-empty__title', text: title }) : null,
    text ? el('div', { class: 'panel-empty__text', text }) : null,
    actions.length ? el('div', { class: 'editor-empty__actions' }, actions) : null,
  );
}
