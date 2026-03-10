interface TriageIPC {
  send(channel: string, ...args: unknown[]): void;
  on(channel: string, callback: (...args: unknown[]) => void): void;
  once(channel: string, callback: (...args: unknown[]) => void): void;
  removeListener(channel: string, callback: (...args: unknown[]) => void): void;
}

declare global {
  interface Window {
    triageIPC: TriageIPC;
  }
}

export function send(channel: string, ...args: unknown[]): void {
  window.triageIPC.send(channel, ...args);
}

export function on(channel: string, callback: (...args: unknown[]) => void): void {
  window.triageIPC.on(channel, callback);
}

export function once(channel: string, callback: (...args: unknown[]) => void): void {
  window.triageIPC.once(channel, callback);
}

export function removeListener(channel: string, callback: (...args: unknown[]) => void): void {
  window.triageIPC.removeListener(channel, callback);
}
