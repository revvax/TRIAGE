import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { IPC_CHANNELS } from '../shared/constants';
import type { PanelId } from '../shared/types';
import * as ipc from './ipc-client';

interface TerminalEntry {
  terminal: Terminal;
  fitAddon: FitAddon;
  panelId: PanelId;
  resizeObserver: ResizeObserver;
}

async function computeSHA256(text: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(text);
  const hashBuffer = await window.crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}

const THEME = {
  background: '#1a1714',
  foreground: '#f5f0eb',
  cursor: '#c4956a',
  cursorAccent: '#1a1714',
  selectionBackground: '#c4956a44',
  black: '#2d2820',
  red: '#e07a5f',
  green: '#7a9e7e',
  yellow: '#e8c46a',
  blue: '#8e7cc3',
  magenta: '#c4956a',
  cyan: '#7ecfc0',
  white: '#f5f0eb',
  brightBlack: '#8a8078',
  brightRed: '#e07a5f',
  brightGreen: '#7a9e7e',
  brightYellow: '#e8c46a',
  brightBlue: '#8e7cc3',
  brightMagenta: '#c4956a',
  brightCyan: '#7ecfc0',
  brightWhite: '#f5f0eb',
};

export class TerminalUI {
  private terminals: Map<string, TerminalEntry> = new Map();

  constructor() {
    this.registerGlobalListeners();
  }

  // ── 1. createTerminal ───────────────────────────────────────────
  createTerminal(containerId: string, panelId: PanelId): Terminal {
    // Destroy existing terminal for this panel if any
    if (this.terminals.has(panelId)) {
      this.destroyTerminal(panelId);
    }

    const container = document.getElementById(containerId);
    if (!container) {
      throw new Error(`Container not found: ${containerId}`);
    }

    const terminal = new Terminal({
      fontFamily: "'JetBrains Mono', 'Fira Code', 'Cascadia Code', monospace",
      fontSize: 13,
      theme: THEME,
      cursorBlink: true,
      allowTransparency: true,
      scrollback: 5000,
    });

    const fitAddon = new FitAddon();
    const webLinksAddon = new WebLinksAddon();

    terminal.loadAddon(fitAddon);
    terminal.loadAddon(webLinksAddon);
    terminal.open(container);
    fitAddon.fit();

    // Keyboard input → IPC
    terminal.onData((data: string) => {
      ipc.send(IPC_CHANNELS.TERMINAL_INPUT, { panelId, data });
    });

    // Resize observer to auto-fit terminal
    const resizeObserver = new ResizeObserver(() => {
      try {
        fitAddon.fit();
        ipc.send(IPC_CHANNELS.TERMINAL_RESIZE, {
          panelId,
          cols: terminal.cols,
          rows: terminal.rows,
        });
      } catch {
        // Container may not be visible yet
      }
    });
    resizeObserver.observe(container);

    this.terminals.set(panelId, { terminal, fitAddon, panelId, resizeObserver });
    return terminal;
  }

  // ── 2. IPC listeners (global, shared across all terminals) ────
  private registerGlobalListeners(): void {
    // terminal:output → write data to the correct terminal
    ipc.on(IPC_CHANNELS.TERMINAL_OUTPUT, (...args: unknown[]) => {
      const msg = args[0] as { panelId: string; data: string; messageId?: string; payloadHash?: string };
      if (!msg) return;

      const entry = this.terminals.get(msg.panelId);
      if (entry) {
        entry.terminal.write(msg.data);
      }

      // 3. ACK integration: compute hash and send ACK
      if (msg.messageId) {
        this.sendAck(msg.messageId, msg.data);
      }
    });

    // panel:clear → clear the terminal and send CLR-confirmed
    ipc.on(IPC_CHANNELS.PANEL_CLEAR, (...args: unknown[]) => {
      const msg = args[0] as { panelId: PanelId };
      if (!msg) return;

      const entry = this.terminals.get(msg.panelId);
      if (entry) {
        entry.terminal.clear();
      }

      // 4. CLR integration: send confirmation
      ipc.send(IPC_CHANNELS.SUPERVISOR_CLR_CONFIRMED, { panelId: msg.panelId });
    });
  }

  // ── 3. ACK: hash + send ack ───────────────────────────────────
  private async sendAck(messageId: string, data: string): Promise<void> {
    const hash = await computeSHA256(data);
    ipc.send(IPC_CHANNELS.SUPERVISOR_ACK, { messageId, hash });
  }

  // ── 5. getTerminal ────────────────────────────────────────────
  getTerminal(panelId: string): Terminal | undefined {
    return this.terminals.get(panelId)?.terminal;
  }

  // ── 6. fit (manual trigger) ───────────────────────────────────
  fitAll(): void {
    for (const entry of this.terminals.values()) {
      try {
        entry.fitAddon.fit();
      } catch {
        // ignore
      }
    }
  }

  // ── 7. destroyTerminal ────────────────────────────────────────
  destroyTerminal(panelId: string): void {
    const entry = this.terminals.get(panelId);
    if (!entry) return;

    entry.resizeObserver.disconnect();
    entry.terminal.dispose();
    this.terminals.delete(panelId);
  }

  // ── 8. destroyAll ─────────────────────────────────────────────
  destroyAll(): void {
    for (const panelId of this.terminals.keys()) {
      this.destroyTerminal(panelId);
    }
  }
}
