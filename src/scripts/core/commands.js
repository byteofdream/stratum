/**
 * Command registry. Every user-facing action (menus, palette, buttons,
 * shortcuts) resolves through a command so it has one implementation and one
 * metadata record (title, category, icon, shortcut hint, availability).
 */
import { bus } from './events.js';
import { logger } from './logger.js';

const commands = new Map();

export function registerCommand(definition) {
  if (!definition?.id || typeof definition.handler !== 'function') {
    throw new TypeError('A command needs an id and a handler function.');
  }
  if (commands.has(definition.id)) {
    logger.warn(`Command "${definition.id}" was registered twice; replacing the previous handler.`);
  }
  const normalized = {
    category: 'STRATUM',
    title: definition.id,
    description: '',
    icon: 'bolt',
    keybinding: null,
    when: null,
    showInPalette: true,
    ...definition,
  };
  commands.set(normalized.id, normalized);
  return () => commands.delete(normalized.id);
}

export function registerCommands(definitions) {
  return definitions.map(registerCommand);
}

export function getCommand(id) {
  return commands.get(id) ?? null;
}

export function getCommands() {
  return [...commands.values()];
}

export function isCommandEnabled(command) {
  if (!command) return false;
  if (typeof command.when === 'function') {
    try {
      return Boolean(command.when());
    } catch {
      return false;
    }
  }
  return command.when !== false;
}

export async function executeCommand(id, args) {
  const command = commands.get(id);
  if (!command) {
    logger.warn(`Unknown command: ${id}`);
    return false;
  }
  if (!isCommandEnabled(command)) return false;
  try {
    await command.handler(args);
    return true;
  } catch (error) {
    logger.error(`Command failed: ${command.title}`, error);
    bus.emit('command:error', { command, error });
    return false;
  }
}
