// The only bridge between the page and the operating system. The page
// runs sandboxed, without Node; it can call exactly these functions, each
// of which is checked again in the main process.
const { contextBridge, ipcRenderer } = require('electron');

const call = (channel, ...args) => ipcRenderer.invoke(`cortex:${channel}`, ...args);
const COMMANDS = ['new-chat', 'settings', 'shortcuts', 'diagnostics'];

contextBridge.exposeInMainWorld('cortexDesktop', {
  isDesktop: true,
  platform: process.platform,
  version: () => call('version'),
  chooseFiles: (options) => call('chooseFiles', options),
  chooseFolder: (options) => call('chooseFolder', options),
  exportArtifact: (artifactId, suggestedName) => call('exportArtifact', artifactId, suggestedName),
  showLogFolder: () => call('showLogFolder'),
  getSettings: () => call('getSettings'),
  updateSettings: (patch) => call('updateSettings', patch),
  notify: (title, body) => call('notify', title, body),
  secrets: {
    status: () => call('secrets.status'),
    set: (name, value) => call('secrets.set', name, value),
    remove: (name) => call('secrets.remove', name),
  },
  services: () => call('services'),
  restartBackend: () => call('restartBackend'),
  onCommand: (listener) => {
    const handler = (_event, command) => {
      if (COMMANDS.includes(command)) listener(command);
    };
    ipcRenderer.on('cortex:command', handler);
    return () => ipcRenderer.removeListener('cortex:command', handler);
  },
});
