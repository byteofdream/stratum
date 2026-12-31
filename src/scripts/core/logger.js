/**
 * Application logger. Entries are kept in a bounded in-memory ring buffer and
 * mirrored to the browser console. The Output panel renders the same entries.
 */
import { bus } from './events.js';

const MAX_ENTRIES = 600;
const entries = [];

function write(level, message, detail) {
  const entry = {
    id: entries.length + 1,
    time: Date.now(),
    level,
    message: String(message ?? ''),
    detail: detail === undefined ? undefined : safeDetail(detail),
  };
  entries.push(entry);
  if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES);

  const stamp = new Date(entry.time).toLocaleTimeString([], { hour12: false });
  const consoleMethod = level === 'error' ? 'error' : level === 'warn' ? 'warn' : 'log';
  console[consoleMethod](`[${stamp}] [${level.toUpperCase()}] ${entry.message}`, entry.detail ?? '');
  bus.emit('log:entry', entry);
  return entry;
}

function safeDetail(detail) {
  if (detail instanceof Error) return detail.message;
  if (typeof detail === 'string') return detail;
  try {
    return JSON.stringify(detail);
  } catch {
    return String(detail);
  }
}

export const logger = {
  debug: (message, detail) => write('debug', message, detail),
  info: (message, detail) => write('info', message, detail),
  success: (message, detail) => write('success', message, detail),
  warn: (message, detail) => write('warn', message, detail),
  error: (message, detail) => write('error', message, detail),
  entries: () => entries.slice(),
  clear() {
    entries.length = 0;
    bus.emit('log:cleared');
  },
};
