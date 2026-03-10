import { EventEmitter } from 'events';
import { createHash } from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import { BusMessage, PanelId, MessageType, MakerOutput, CheckerOutput } from '../shared/types';
import { SupervisorService } from './supervisor';
import { TerminalManager } from './terminal-manager';
import { OutputParser } from './output-parser';

export class MessageBus extends EventEmitter {
  private supervisor: SupervisorService;
  private terminalManager: TerminalManager;
  private messageLog: BusMessage[] = [];

  constructor(supervisor: SupervisorService, terminalManager: TerminalManager) {
    super();
    this.supervisor = supervisor;
    this.terminalManager = terminalManager;

    this.setupSupervisorListeners();
    this.setupTerminalListeners();
  }

  // ── 1. send ─────────────────────────────────────────────────────────
  async send(
    source: PanelId,
    target: PanelId,
    payload: string,
    type: MessageType,
  ): Promise<{ success: boolean; reason?: string }> {
    const msg: BusMessage = {
      id: uuidv4(),
      source,
      target,
      payload,
      payloadHash: createHash('sha256').update(payload).digest('hex'),
      type,
      timestamp: Date.now(),
      supervisorMeta: {
        ackReceived: false,
        clrConfirmed: false,
        rvlWaited: false,
        retryCount: 0,
      },
    };

    this.messageLog.push(msg);

    // KERNREGEL: Jede Message geht durch den Supervisor
    const result = await this.supervisor.routeMessage(msg);
    return result;
  }

  // ── 2. setupSupervisorListeners ─────────────────────────────────────
  private setupSupervisorListeners(): void {
    this.supervisor.on('deliver', (msg: BusMessage) => {
      this.deliverToTarget(msg);
    });

    this.supervisor.on('clear-panel', (panelId: PanelId) => {
      this.terminalManager.clearBuffer(panelId);
    });

    this.supervisor.on('force-clear-panel', (panelId: PanelId) => {
      this.terminalManager.clearBuffer(panelId);
    });
  }

  // ── 3. setupTerminalListeners ───────────────────────────────────────
  private setupTerminalListeners(): void {
    this.terminalManager.on('panel-idle', (panelId: PanelId) => {
      this.supervisor.setPanelStatus(panelId, 'IDLE');
    });

    this.terminalManager.on('panel-working', (panelId: PanelId) => {
      this.supervisor.setPanelStatus(panelId, 'WORKING');
    });
  }

  // ── 4. deliverToTarget ──────────────────────────────────────────────
  private async deliverToTarget(msg: BusMessage): Promise<void> {
    if (msg.target === 'maker' || msg.target === 'checker') {
      try {
        const { output, exitCode } = await this.terminalManager.executeCommand(
          msg.target,
          msg.payload,
        );

        const parsed: MakerOutput | CheckerOutput =
          msg.target === 'maker'
            ? OutputParser.parseMakerOutput(output, exitCode)
            : OutputParser.parseCheckerOutput(msg.payload, output, exitCode);

        this.emit('command-result', {
          messageId: msg.id,
          target: msg.target,
          parsed,
          exitCode,
        });
      } catch (err) {
        this.emit('command-result', {
          messageId: msg.id,
          target: msg.target,
          parsed: null,
          exitCode: -1,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    } else if (msg.target === 'ai') {
      this.emit('ai-receive', msg);
    }
  }

  // ── 5. getMessageLog ────────────────────────────────────────────────
  getMessageLog(): BusMessage[] {
    return [...this.messageLog];
  }
}
