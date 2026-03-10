import { EventEmitter } from 'events';
import { spawn, IPty } from 'node-pty';
import log from 'electron-log';
import { PanelId } from '../shared/types';
import { TERMINAL_MARKER, MARKER_REGEX, TIMEOUTS } from '../shared/constants';

interface TerminalInstance {
  pty: IPty;
  panelId: PanelId;
  buffer: string;
  isCapturing: boolean;
  captureResolve?: (result: { output: string; exitCode: number }) => void;
  captureTimeout?: ReturnType<typeof setTimeout>;
}

const ANSI_REGEX = /\x1b\[[0-9;]*[A-Za-z]/g;

export class TerminalManager extends EventEmitter {
  private terminals: Map<PanelId, TerminalInstance> = new Map();

  // ── 1. createTerminal ───────────────────────────────────────────
  createTerminal(
    panelId: PanelId,
    cwd: string,
    env?: Record<string, string>,
  ): void {
    if (this.terminals.has(panelId)) {
      this.destroy(panelId);
    }

    const shell = process.env.SHELL || '/bin/bash';
    const cleanEnv = { ...process.env, ...env };
    // Entferne CLAUDECODE damit Claude Code in Maker-Terminals gestartet werden kann
    delete cleanEnv.CLAUDECODE;
    const pty = spawn(shell, [], {
      name: 'xterm-256color',
      cols: 120,
      rows: 30,
      cwd,
      env: cleanEnv as Record<string, string>,
    });

    const instance: TerminalInstance = {
      pty,
      panelId,
      buffer: '',
      isCapturing: false,
    };

    pty.onData((data: string) => {
      this.emit('terminal-output', { panelId, data });

      if (instance.isCapturing) {
        instance.buffer += data;

        const clean = this.stripAnsi(instance.buffer);
        const match = MARKER_REGEX.exec(clean);
        if (match) {
          const exitCode = parseInt(match[1], 10);
          log.info(`[MARKER] ${instance.panelId}: exit ${exitCode}`);
          // Output is everything between the command echo and the marker
          const markerIdx = clean.indexOf(match[0]);
          const output = clean.substring(0, markerIdx).trim();

          instance.isCapturing = false;
          if (instance.captureTimeout) {
            clearTimeout(instance.captureTimeout);
            instance.captureTimeout = undefined;
          }
          if (instance.captureResolve) {
            instance.captureResolve({ output, exitCode });
            instance.captureResolve = undefined;
          }
          this.emit('panel-idle', panelId);
        }
      }
    });

    pty.onExit(({ exitCode, signal }) => {
      this.emit('terminal-exit', { panelId, exitCode, signal });
      this.terminals.delete(panelId);
    });

    this.terminals.set(panelId, instance);
  }

  // ── 2. executeCommand ───────────────────────────────────────────
  async executeCommand(
    panelId: PanelId,
    command: string,
  ): Promise<{ output: string; exitCode: number }> {
    const instance = this.terminals.get(panelId);
    if (!instance) {
      throw new Error(`No terminal for panel: ${panelId}`);
    }

    this.emit('panel-working', panelId);
    log.info(`[TERMINAL] ${panelId}: ${command.substring(0, 80)}`);

    const timeout = panelId === 'maker' ? TIMEOUTS.AI_PROVIDER : TIMEOUTS.COMMAND;

    return new Promise<{ output: string; exitCode: number }>((resolve, reject) => {
      instance.buffer = '';
      instance.isCapturing = true;
      instance.captureResolve = resolve;

      instance.captureTimeout = setTimeout(() => {
        instance.isCapturing = false;
        instance.captureResolve = undefined;
        instance.captureTimeout = undefined;
        this.emit('panel-idle', panelId);
        reject(new Error(`Command timed out after ${timeout}ms on panel ${panelId}`));
      }, timeout);

      // Marker auf eigener Zeile: \n trennt den Befehl vom echo.
      // Kritisch fuer Heredoc-Befehle: EOF muss allein auf der Zeile stehen,
      // "; echo ..." wuerde den Heredoc-Terminator brechen.
      const markerCmd = `${command}\necho "${TERMINAL_MARKER}$?___"`;
      instance.pty.write(markerCmd + '\r');
    });
  }

  // ── 3. writeRaw ─────────────────────────────────────────────────
  writeRaw(panelId: PanelId, data: string): void {
    const instance = this.terminals.get(panelId);
    if (!instance) {
      throw new Error(`No terminal for panel: ${panelId}`);
    }
    instance.pty.write(data);
  }

  // ── 4. clearBuffer ──────────────────────────────────────────────
  clearBuffer(panelId: PanelId): void {
    const instance = this.terminals.get(panelId);
    if (instance) {
      instance.buffer = '';
    }
    // Immer emittieren — auch fuer Panels ohne Terminal (z.B. 'ai')
    this.emit('terminal-clear', panelId);
  }

  // ── 5. resize ───────────────────────────────────────────────────
  resize(panelId: PanelId, cols: number, rows: number): void {
    const instance = this.terminals.get(panelId);
    if (!instance) {
      return;
    }
    instance.pty.resize(cols, rows);
  }

  // ── 6. killProcess ─────────────────────────────────────────────
  killProcess(panelId: PanelId): void {
    const instance = this.terminals.get(panelId);
    if (!instance) {
      return;
    }

    // Cancel any pending capture
    if (instance.captureTimeout) {
      clearTimeout(instance.captureTimeout);
      instance.captureTimeout = undefined;
    }
    if (instance.captureResolve) {
      instance.captureResolve = undefined;
    }
    instance.isCapturing = false;
    instance.buffer = '';

    // SIGINT the running process
    instance.pty.kill('SIGINT');

    // Save cwd info before destroying
    const cwd = (instance.pty as IPty & { _cwd?: string })._cwd || process.cwd();
    this.terminals.delete(panelId);

    // Restart terminal in same cwd
    this.createTerminal(panelId, cwd);
    this.emit('panel-idle', panelId);
  }

  // ── 6b. registerSupervisorKillListener ────────────────────────
  registerSupervisorKillListener(supervisor: import('events').EventEmitter): void {
    supervisor.on('kill-panel', (panelId: PanelId) => {
      this.killProcess(panelId);
    });
  }

  // ── 7. destroy / destroyAll ─────────────────────────────────────
  destroy(panelId: PanelId): void {
    const instance = this.terminals.get(panelId);
    if (!instance) {
      return;
    }
    if (instance.captureTimeout) {
      clearTimeout(instance.captureTimeout);
    }
    instance.pty.kill();
    this.terminals.delete(panelId);
  }

  destroyAll(): void {
    const panelIds = Array.from(this.terminals.keys());
    for (const panelId of panelIds) {
      this.destroy(panelId);
    }
    this.removeAllListeners();
  }

  // ── 7. stripAnsi ────────────────────────────────────────────────
  private stripAnsi(text: string): string {
    return text.replace(ANSI_REGEX, '');
  }
}
