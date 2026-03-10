import { EventEmitter } from 'events';
import { createHash } from 'crypto';
import log from 'electron-log';
import {
  BusMessage,
  PanelId,
  PanelStatus,
  SupervisorState,
  SupervisorEvent,
  VerificationReport,
} from '../shared/types';
import { TIMEOUTS, LIMITS } from '../shared/constants';

const ALL_PANELS: PanelId[] = ['ai', 'maker', 'checker'];

export class SupervisorService extends EventEmitter {
  private panelStatus: Map<PanelId, PanelStatus> = new Map();
  private queues: Map<PanelId, BusMessage[]> = new Map();
  private frozenQueues: boolean = false;
  private ruleStatus: { ack: 'OK' | 'FAIL'; clr: 'OK' | 'FAIL'; rvl: 'OK' | 'FAIL' } = {
    ack: 'OK',
    clr: 'OK',
    rvl: 'OK',
  };
  private currentLoop: number = 0;
  private currentStep: number = 0;
  private maxLoops: number = LIMITS.MAX_LOOPS;
  private eventLog: SupervisorEvent[] = [];
  private rvlWarningTimers: Map<PanelId, ReturnType<typeof setTimeout>> = new Map();

  constructor() {
    super();
    for (const panel of ALL_PANELS) {
      this.panelStatus.set(panel, 'IDLE');
      this.queues.set(panel, []);
    }
    this.registerTerminalListener();
  }

  // ── 1. routeMessage ──────────────────────────────────────────────
  async routeMessage(msg: BusMessage): Promise<{ success: boolean; reason?: string }> {
    log.info(`[SUPERVISOR] Route: ${msg.source} → ${msg.target} (${msg.type})`);

    // R6: Frozen queues — only correction messages may pass
    if (this.frozenQueues && msg.type !== 'correction') {
      log.info(`[R6-FREEZE] Queued ${msg.id} — queues frozen`);
      const queue = this.queues.get(msg.target) || [];
      queue.push(msg);
      this.queues.set(msg.target, queue);
      return { success: false, reason: 'R6: Queues eingefroren, FAIL wird behandelt' };
    }

    // RvL check
    const rvlResult = this.checkRvL(msg);
    log.info(`[R3-RvL] ${msg.source} → ${msg.target}: ${rvlResult.proceed ? 'PROCEED' : 'QUEUED'}`);
    if (!rvlResult.proceed) {
      this.logEvent({
        loop_number: this.currentLoop,
        step_number: this.currentStep,
        rule: 'RvL',
        event: 'QUEUE',
        source_panel: msg.source,
        target_panel: msg.target,
        details: `Message ${msg.id} queued – target ${msg.target} is WORKING`,
        timestamp: new Date().toISOString(),
      });
      return { success: true, reason: 'queued-rvl' };
    }

    // CLR (skip for continuation messages)
    if (msg.type !== 'continuation') {
      const clrOk = await this.executeClr(msg.target);
      log.info(`[R2-CLR] ${msg.target}: ${clrOk ? 'OK' : 'FAIL'}`);
      if (!clrOk) {
        this.ruleStatus.clr = 'FAIL';
        this.emit('rule-status-change', { rule: 'clr', status: 'FAIL' });
        this.logEvent({
          loop_number: this.currentLoop,
          step_number: this.currentStep,
          rule: 'CLR',
          event: 'FAIL',
          source_panel: msg.source,
          target_panel: msg.target,
          details: `CLR failed for panel ${msg.target} – message ${msg.id} not delivered`,
          timestamp: new Date().toISOString(),
        });
        return { success: false, reason: 'clr-failed' };
      }
      this.ruleStatus.clr = 'OK';
    }

    // R4: Clear AI conversation context before delivering to AI panel
    if (msg.target === 'ai') {
      const r4Ok = await this.executeR4Clear();
      if (!r4Ok) {
        this.logEvent({
          loop_number: this.currentLoop,
          step_number: this.currentStep,
          rule: 'R4',
          event: 'FAIL',
          source_panel: msg.source,
          target_panel: msg.target,
          details: `R4 clear failed for AI panel – message ${msg.id} not delivered`,
          timestamp: new Date().toISOString(),
        });
        return { success: false, reason: 'r4-clear-failed' };
      }
    }

    // Deliver
    this.emit('deliver', msg);
    this.setPanelStatus(msg.target, 'WORKING');
    this.startRvlWarning(msg.target);

    // ACK
    const ackOk = await this.waitForAck(msg);
    log.info(`[R1-ACK] ${msg.id.substring(0, 8)}: ${ackOk ? 'OK' : 'FAIL'}`);
    if (!ackOk) {
      this.ruleStatus.ack = 'FAIL';
      this.emit('rule-status-change', { rule: 'ack', status: 'FAIL' });
      this.logEvent({
        loop_number: this.currentLoop,
        step_number: this.currentStep,
        rule: 'ACK',
        event: 'FAIL',
        source_panel: msg.source,
        target_panel: msg.target,
        details: `ACK failed for message ${msg.id} after ${LIMITS.MAX_ACK_RETRIES} retries`,
        timestamp: new Date().toISOString(),
      });
      this.emit('escalation', {
        message: msg,
        reason: 'ack-timeout',
        retries: LIMITS.MAX_ACK_RETRIES,
      });
      return { success: false, reason: 'ack-failed' };
    }

    this.ruleStatus.ack = 'OK';
    msg.supervisorMeta.ackReceived = true;

    this.logEvent({
      loop_number: this.currentLoop,
      step_number: this.currentStep,
      rule: 'ACK',
      event: 'OK',
      source_panel: msg.source,
      target_panel: msg.target,
      details: `Message ${msg.id} delivered and acknowledged`,
      timestamp: new Date().toISOString(),
    });

    return { success: true };
  }

  // ── 2. checkRvL ──────────────────────────────────────────────────
  checkRvL(msg: BusMessage): { proceed: boolean } {
    const targetStatus = this.panelStatus.get(msg.target);
    if (targetStatus === 'WORKING') {
      const queue = this.queues.get(msg.target)!;
      msg.supervisorMeta.queuePosition = queue.length;
      msg.supervisorMeta.rvlWaited = true;
      queue.push(msg);

      this.setPanelStatus(msg.source, 'WAITING');
      this.emit('rvl-wait', {
        source: msg.source,
        target: msg.target,
        messageId: msg.id,
        queuePosition: queue.length - 1,
      });
      return { proceed: false };
    }
    return { proceed: true };
  }

  // ── 3. executeClr ────────────────────────────────────────────────
  async executeClr(target: PanelId): Promise<boolean> {
    // First attempt
    this.emit('clear-panel', target);
    const firstOk = await this.waitForClrConfirmed(target);
    if (firstOk) {
      return true;
    }

    // Force-clear retry
    this.logEvent({
      loop_number: this.currentLoop,
      step_number: this.currentStep,
      rule: 'CLR',
      event: 'RETRY',
      source_panel: target,
      target_panel: target,
      details: `CLR timeout for ${target}, attempting force-clear`,
      timestamp: new Date().toISOString(),
    });

    this.emit('force-clear-panel', target);
    const secondOk = await this.waitForClrConfirmed(target);
    return secondOk;
  }

  private waitForClrConfirmed(target: PanelId): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const timeout = setTimeout(() => {
        this.removeListener('clr-confirmed', handler);
        resolve(false);
      }, TIMEOUTS.CLR);

      const handler = (panel: PanelId) => {
        if (panel === target) {
          clearTimeout(timeout);
          this.removeListener('clr-confirmed', handler);
          resolve(true);
        }
      };

      this.on('clr-confirmed', handler);
    });
  }

  // ── 3b. executeR4Clear ──────────────────────────────────────────
  async executeR4Clear(): Promise<boolean> {
    // First attempt
    this.emit('r4-clear-ai');
    const firstOk = await this.waitForR4Cleared();
    if (firstOk) {
      this.logEvent({
        loop_number: this.currentLoop,
        step_number: this.currentStep,
        rule: 'R4',
        event: 'OK',
        source_panel: 'ai',
        target_panel: 'ai',
        details: 'R4 conversation context cleared for AI panel',
        timestamp: new Date().toISOString(),
      });
      return true;
    }

    // Timeout – force-clear and retry once
    this.logEvent({
      loop_number: this.currentLoop,
      step_number: this.currentStep,
      rule: 'R4',
      event: 'RETRY',
      source_panel: 'ai',
      target_panel: 'ai',
      details: 'R4 clear timeout, attempting force-clear retry',
      timestamp: new Date().toISOString(),
    });

    this.emit('r4-clear-ai', { force: true });
    const secondOk = await this.waitForR4Cleared();
    if (secondOk) {
      this.logEvent({
        loop_number: this.currentLoop,
        step_number: this.currentStep,
        rule: 'R4',
        event: 'OK',
        source_panel: 'ai',
        target_panel: 'ai',
        details: 'R4 conversation context cleared for AI panel (force-retry)',
        timestamp: new Date().toISOString(),
      });
    }
    return secondOk;
  }

  private waitForR4Cleared(): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const timeout = setTimeout(() => {
        this.removeListener('r4-cleared:ai', handler);
        resolve(false);
      }, TIMEOUTS.R4_CLEAR);

      const handler = () => {
        clearTimeout(timeout);
        this.removeListener('r4-cleared:ai', handler);
        resolve(true);
      };

      this.on('r4-cleared:ai', handler);
    });
  }

  // ── 4. waitForAck ────────────────────────────────────────────────
  async waitForAck(msg: BusMessage): Promise<boolean> {
    for (let attempt = 0; attempt <= LIMITS.MAX_ACK_RETRIES; attempt++) {
      const acked = await this.waitForSingleAck(msg);
      if (acked) {
        return true;
      }

      if (attempt < LIMITS.MAX_ACK_RETRIES) {
        const backoff = LIMITS.BACKOFF_BASE * Math.pow(2, attempt); // 1s, 2s, 4s
        msg.supervisorMeta.retryCount = attempt + 1;

        this.logEvent({
          loop_number: this.currentLoop,
          step_number: this.currentStep,
          rule: 'ACK',
          event: 'RETRY',
          source_panel: msg.source,
          target_panel: msg.target,
          details: `ACK retry ${attempt + 1}/${LIMITS.MAX_ACK_RETRIES} for message ${msg.id}, backoff ${backoff}ms`,
          timestamp: new Date().toISOString(),
        });

        await this.sleep(backoff);
        this.emit('deliver', msg); // re-deliver
      }
    }
    return false;
  }

  private waitForSingleAck(msg: BusMessage): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const timeout = setTimeout(() => {
        this.removeListener(ackEvent, handler);
        resolve(false);
      }, TIMEOUTS.ACK);

      const ackEvent = `ack:${msg.id}`;
      const handler = (hash: string) => {
        clearTimeout(timeout);
        this.removeListener(ackEvent, handler);
        if (hash === msg.payloadHash) {
          resolve(true);
        } else {
          this.logEvent({
            loop_number: this.currentLoop,
            step_number: this.currentStep,
            rule: 'ACK',
            event: 'FAIL',
            source_panel: msg.source,
            target_panel: msg.target,
            details: `ACK hash mismatch for message ${msg.id}: expected ${msg.payloadHash}, got ${hash}`,
            timestamp: new Date().toISOString(),
          });
          resolve(false);
        }
      };

      this.on(ackEvent, handler);
    });
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // ── 5. setPanelStatus ────────────────────────────────────────────
  setPanelStatus(panel: PanelId, status: PanelStatus): void {
    const prev = this.panelStatus.get(panel);
    this.panelStatus.set(panel, status);
    this.emit('status-update', { panel, status, previous: prev });

    if (status === 'IDLE') {
      // Clear RvL warning timer
      const timer = this.rvlWarningTimers.get(panel);
      if (timer) {
        clearTimeout(timer);
        this.rvlWarningTimers.delete(panel);
      }
      this.processQueue(panel);
    }
  }

  // ── 6. processQueue ──────────────────────────────────────────────
  private async processQueue(panel: PanelId): Promise<void> {
    const queue = this.queues.get(panel)!;
    if (queue.length === 0) {
      return;
    }

    const nextMsg = queue.shift()!;
    this.ruleStatus.rvl = 'OK';
    this.emit('rvl-resume', {
      panel,
      messageId: nextMsg.id,
      remainingInQueue: queue.length,
    });

    this.logEvent({
      loop_number: this.currentLoop,
      step_number: this.currentStep,
      rule: 'RvL',
      event: 'OK',
      source_panel: nextMsg.source,
      target_panel: nextMsg.target,
      details: `Dequeued message ${nextMsg.id} for panel ${panel}, ${queue.length} remaining`,
      timestamp: new Date().toISOString(),
    });

    // Set the source panel back from WAITING
    const sourceStatus = this.panelStatus.get(nextMsg.source);
    if (sourceStatus === 'WAITING') {
      this.setPanelStatus(nextMsg.source, 'IDLE');
    }

    await this.routeMessage(nextMsg);
  }

  // ── 7. computeHash (static) ──────────────────────────────────────
  static computeHash(payload: string): string {
    return createHash('sha256').update(payload).digest('hex');
  }

  // ── 8. logEvent ──────────────────────────────────────────────────
  logEvent(event: SupervisorEvent): void {
    this.eventLog.push(event);
    this.emit('supervisor-event', event);
  }

  // ── 9. getState ──────────────────────────────────────────────────
  getState(): SupervisorState {
    const panelStatusObj: Record<PanelId, PanelStatus> = {
      ai: this.panelStatus.get('ai')!,
      maker: this.panelStatus.get('maker')!,
      checker: this.panelStatus.get('checker')!,
    };

    const queuesObj: Record<PanelId, number> = {
      ai: this.queues.get('ai')!.length,
      maker: this.queues.get('maker')!.length,
      checker: this.queues.get('checker')!.length,
    };

    return {
      rules: { ...this.ruleStatus },
      panelStatus: panelStatusObj,
      queues: queuesObj,
      currentLoop: this.currentLoop,
      currentStep: this.currentStep,
      maxLoops: this.maxLoops,
    };
  }

  // ── 10. setLoop ──────────────────────────────────────────────────
  setLoop(loop: number, step: number): void {
    this.currentLoop = loop;
    this.currentStep = step;
    this.emit('loop-update', { loop, step });
  }

  // ── 11. startRvlWarning ──────────────────────────────────────────
  startRvlWarning(panel: PanelId): void {
    // Clear any existing timer for this panel
    const existing = this.rvlWarningTimers.get(panel);
    if (existing) {
      clearTimeout(existing);
    }

    const timer = setTimeout(() => {
      const status = this.panelStatus.get(panel);
      if (status === 'WORKING') {
        this.ruleStatus.rvl = 'FAIL';
        this.emit('rvl-timeout-warning', {
          panel,
          elapsed: TIMEOUTS.RVL_WARNING,
        });

        this.logEvent({
          loop_number: this.currentLoop,
          step_number: this.currentStep,
          rule: 'RvL',
          event: 'TIMEOUT',
          source_panel: panel,
          target_panel: panel,
          details: `Panel ${panel} has been WORKING for over ${TIMEOUTS.RVL_WARNING}ms`,
          timestamp: new Date().toISOString(),
        });
      }
      this.rvlWarningTimers.delete(panel);
    }, TIMEOUTS.RVL_WARNING);

    this.rvlWarningTimers.set(panel, timer);
  }

  // ── 12. onTerminalOutput (R5 context-overflow detection) ────────
  onTerminalOutput(panelId: PanelId, output: string): void {
    const keywords = ['Compact', 'Context window', 'compressed'];
    const detected = keywords.some((kw) => output.includes(kw));
    if (detected) {
      this.logEvent({
        loop_number: this.currentLoop,
        step_number: this.currentStep,
        rule: 'R5',
        event: 'SPLIT',
        source_panel: panelId,
        target_panel: panelId,
        details: `Context overflow detected in panel ${panelId}: output contains context-window indicator`,
        timestamp: new Date().toISOString(),
      });
      this.emit('context-overflow', panelId);
    }
  }

  // ── 13. registerTerminalListener ──────────────────────────────
  registerTerminalListener(): void {
    this.on('terminal-output', (event: { panelId: PanelId; output: string }) => {
      this.onTerminalOutput(event.panelId, event.output);
    });
  }

  // ── R6: activateR6 ──────────────────────────────────────────────
  activateR6(report: VerificationReport): void {
    this.frozenQueues = true;

    this.logEvent({
      loop_number: this.currentLoop,
      step_number: this.currentStep,
      rule: 'R6',
      event: 'FAIL',
      source_panel: 'checker',
      target_panel: 'maker',
      details: `R6 FAIL-Stopp activated: ${report.summary}. Discrepancies: ${report.discrepancies.join('; ')}`,
      timestamp: new Date().toISOString(),
    });

    for (const panel of ALL_PANELS) {
      if (this.panelStatus.get(panel) !== 'WORKING') {
        this.setPanelStatus(panel, 'BLOCKED');
      }
    }

    // Kill maker if currently working
    if (this.panelStatus.get('maker') === 'WORKING') {
      this.emit('kill-panel', 'maker');
    }

    this.emit('r6-activated', report);
    this.emit('correction-needed', report);
  }

  // ── R6: deactivateR6 ─────────────────────────────────────────
  deactivateR6(): void {
    this.frozenQueues = false;

    for (const panel of ALL_PANELS) {
      if (this.panelStatus.get(panel) === 'BLOCKED') {
        this.setPanelStatus(panel, 'IDLE');
      }
    }

    this.logEvent({
      loop_number: this.currentLoop,
      step_number: this.currentStep,
      rule: 'R6',
      event: 'OK',
      source_panel: 'checker',
      target_panel: 'maker',
      details: 'R6 FAIL-Stopp deactivated, queues unfrozen',
      timestamp: new Date().toISOString(),
    });

    this.emit('r6-deactivated');

    for (const panel of ALL_PANELS) {
      this.processQueue(panel);
    }
  }

  // ── Helpers ──────────────────────────────────────────────────────
  getEventLog(): SupervisorEvent[] {
    return [...this.eventLog];
  }

  clearEventLog(): void {
    this.eventLog = [];
  }

  setMaxLoops(max: number): void {
    this.maxLoops = max;
  }

  destroy(): void {
    for (const timer of this.rvlWarningTimers.values()) {
      clearTimeout(timer);
    }
    this.rvlWarningTimers.clear();
    this.removeAllListeners();
  }
}
