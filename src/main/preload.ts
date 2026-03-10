import { contextBridge, ipcRenderer } from 'electron';
import { IPC_CHANNELS } from '../shared/constants';

type IpcChannel = typeof IPC_CHANNELS[keyof typeof IPC_CHANNELS];

const validChannels = new Set<IpcChannel>(Object.values(IPC_CHANNELS));

function isValidChannel(channel: string): channel is IpcChannel {
  return (validChannels as Set<string>).has(channel);
}

contextBridge.exposeInMainWorld('triageIPC', {
  send(channel: string, ...args: unknown[]): void {
    if (isValidChannel(channel)) {
      ipcRenderer.send(channel, ...args);
    }
  },

  on(channel: string, callback: (...args: unknown[]) => void): void {
    if (isValidChannel(channel)) {
      ipcRenderer.on(channel, (_event, ...args) => callback(...args));
    }
  },

  once(channel: string, callback: (...args: unknown[]) => void): void {
    if (isValidChannel(channel)) {
      ipcRenderer.once(channel, (_event, ...args) => callback(...args));
    }
  },

  removeListener(channel: string, callback: (...args: unknown[]) => void): void {
    if (isValidChannel(channel)) {
      ipcRenderer.removeListener(channel, callback);
    }
  },
});
