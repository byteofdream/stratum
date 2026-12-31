/**
 * Cross-platform path helpers for display purposes only. All authoritative
 * path validation happens in Rust; these helpers join and compare paths that
 * came from the backend or from native dialogs.
 */
export const isWindows =
  /Windows/i.test(navigator.userAgent) || /^[A-Za-z]:[\\/]/.test(navigator.platform ?? '');

export function basename(path) {
  if (!path) return '';
  const trimmed = String(path).replace(/[\\/]+$/, '');
  if (!trimmed) return String(path);
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || trimmed;
}

export function dirname(path) {
  if (!path) return '';
  const normalized = String(path).replace(/[\\/]+$/, '');
  const index = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'));
  if (index < 0) return '';
  if (index === 0) return normalized[0];
  const parent = normalized.slice(0, index);
  if (/^[A-Za-z]:$/.test(parent)) return `${parent}\\`;
  return parent || normalized[0];
}

export function joinPath(base, name) {
  if (!base) return name;
  const separator = base.includes('\\') && !base.includes('/') ? '\\' : '/';
  return `${String(base).replace(/[\\/]+$/, '')}${separator}${name}`;
}

export function extensionOf(name) {
  const base = basename(name);
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return '';
  return base.slice(dot + 1).toLowerCase();
}

function comparable(path, caseInsensitive) {
  const value = String(path).replace(/\\/g, '/').replace(/\/+$/, '');
  return caseInsensitive ? value.toLowerCase() : value;
}

export function samePath(a, b, caseInsensitive = isWindows) {
  if (!a || !b) return false;
  return comparable(a, caseInsensitive) === comparable(b, caseInsensitive);
}

export function isPathInside(parent, child, caseInsensitive = isWindows) {
  if (!parent || !child) return false;
  const p = comparable(parent, caseInsensitive);
  const c = comparable(child, caseInsensitive);
  return c === p || c.startsWith(`${p}/`);
}

export function relativeTo(root, path, caseInsensitive = isWindows) {
  if (!root || !path) return path || '';
  const p = comparable(root, caseInsensitive);
  const c = comparable(path, caseInsensitive);
  if (c === p) return '';
  if (!c.startsWith(`${p}/`)) return String(path).replace(/\\/g, '/');
  return String(path)
    .replace(/\\/g, '/')
    .slice(p.length + 1);
}

export function normalizeSlashes(path) {
  return String(path ?? '').replace(/\\/g, '/');
}
