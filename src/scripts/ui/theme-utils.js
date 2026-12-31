/**
 * Helpers for reading the active theme's CSS custom properties. Monaco and
 * xterm.js need concrete color strings, so their themes are derived from the
 * same tokens that style the rest of the interface. That keeps every theme
 * (including ones changed at runtime) in sync without reloading.
 */

/** Runs `fn` while the root element uses `themeId` and restores the previous theme. */
export function withTheme(themeId, fn) {
  const root = document.documentElement;
  const previous = root.dataset.theme;
  root.dataset.theme = themeId;
  try {
    return fn(getComputedStyle(root));
  } finally {
    root.dataset.theme = previous ?? 'dark';
  }
}

/** Reads a CSS custom property from a computed style object. */
export function cssVar(style, name, fallback = '') {
  const value = style.getPropertyValue(name).trim();
  return value || fallback;
}

/** Converts a `#rrggbb` or `rgb()/rgba()` CSS color to `#rrggbb` for xterm.js. */
export function toHexColor(value, fallback = '#000000') {
  if (!value) return fallback;
  const trimmed = String(value).trim();
  if (/^#[0-9a-f]{6}$/i.test(trimmed)) return trimmed;
  if (/^#[0-9a-f]{3}$/i.test(trimmed)) {
    return `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`;
  }
  const match = trimmed.match(/rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i);
  if (match) {
    const hex = (part) => Math.max(0, Math.min(255, Math.round(Number(part)))).toString(16).padStart(2, '0');
    return `#${hex(match[1])}${hex(match[2])}${hex(match[3])}`;
  }
  return fallback;
}
