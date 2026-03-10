import { BrowserWindow, ipcMain } from 'electron';
import log from 'electron-log';
import { IPC_CHANNELS } from '../shared/constants';

export class IPCBridge {
  private mainWindow: BrowserWindow;

  constructor(mainWindow: BrowserWindow) {
    this.mainWindow = mainWindow;
  }

  setupChannels(): void {
    for (const [key, channel] of Object.entries(IPC_CHANNELS)) {
      ipcMain.on(channel, (_event, ...data: unknown[]) => {
        log.info(`[IPC] ${channel}:`, ...data);
      });
    }
  }

  sendToRenderer(channel: string, ...args: unknown[]): void {
    this.mainWindow.webContents.send(channel, ...args);
  }

  onFromRenderer(channel: string, callback: (...args: unknown[]) => void): void {
    ipcMain.on(channel, (_event, ...args: unknown[]) => {
      callback(...args);
    });
  }

  removeAllListeners(): void {
    for (const channel of Object.values(IPC_CHANNELS)) {
      ipcMain.removeAllListeners(channel);
    }
  }
}
