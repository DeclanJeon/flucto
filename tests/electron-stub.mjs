import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-electron-tests-'));
process.once('exit', () => fs.rmSync(root, { recursive: true, force: true }));

export const app = {
  isPackaged: false,
  getVersion() { return '1.0.0'; },
  getAppPath() {
    return process.cwd();
  },
  getPath(name) {
    return path.join(root, name);
  },
};

export const clipboard = {
  writeText() {},
};

/** Every channel the loaded main modules registered, so a test can invoke a handler the way Electron would. */
export const registeredIpcHandlers = new Map();

export const ipcMain = {
  handle(channel, listener) { registeredIpcHandlers.set(channel, listener); },
  on() {},
  removeHandler(channel) { registeredIpcHandlers.delete(channel); },
};

export const dialog = {
  showErrorBox() {},
  showMessageBox: async () => ({ response: 0 }),
  // A test that drives a picker replaces this with its own answer.
  showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
};

export const safeStorage = {
  isEncryptionAvailable: () => false,
  encryptString: (value) => Buffer.from(value, 'utf8'),
  decryptString: (buffer) => Buffer.from(buffer).toString('utf8'),
};

export const shell = {
  openExternal: async () => {},
  openPath: async () => '',
};

export const protocol = {
  registerSchemesAsPrivileged() {},
  handle() {},
};

export const net = {
  fetch: async () => new Response(null, { status: 404 }),
};

export class BrowserWindow {
  static getAllWindows() { return []; }
}
export class Notification {}

export default { app, clipboard, ipcMain, dialog, safeStorage, shell, protocol, net, BrowserWindow, Notification };
