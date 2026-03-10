import { EventEmitter } from 'events';
import log from 'electron-log';
import {
  LoopState,
  MakerOutput,
  CheckerOutput,
  VerificationReport,
} from '../shared/types';
import { LIMITS, TIMEOUTS } from '../shared/constants';
import { MessageBus } from './message-bus';
import { ConversationManager } from './conversation-manager';
import { SupervisorService } from './supervisor';
import { CheckerCommandFactory } from './checker-command-factory';

// ── Types ───────────────────────────────────────────────────────────────

export interface LoopStep {
  title: string;
  makerPrompt: string;
  expectedOutcome: string;
}

interface LoopInfo {
  id: number;
  idea: string;
  startedAt: number;
}

interface LoopControllerState {
  state: LoopState;
  loop: LoopInfo | null;
  step: number;
  totalSteps: number;
  retries: number;
}

// ── LoopController ──────────────────────────────────────────────────────

export class LoopController extends EventEmitter {
  private state: LoopState = 'IDLE';
  private bus: MessageBus;
  private conversation: ConversationManager;
  private supervisor: SupervisorService;

  private currentLoop: LoopInfo | null = null;
  private currentStepIndex: number = 0;
  private steps: LoopStep[] = [];
  private retryCount: number = 0;

  // Checker tracking
  private pendingCheckerCommands: number = 0;
  private checkerResults: CheckerOutput[] = [];
  private currentMakerOutput: MakerOutput | null = null;

  // Checking phase watchdog — prevents infinite hang if checker results are lost
  private checkingWatchdog?: ReturnType<typeof setTimeout>;

  // Pause support
  private savedState: LoopState | null = null;

  // R6: FAIL-Stopp retry tracking
  private r6RetryCount: number = 0;

  // R5: Split depth tracking per original step index
  private splitDepth: Map<number, number> = new Map();

  private loopCounter: number = 0;

  // Problem 4: Prompt queue with CHECKER APPROVE
  private waitingForApprove: boolean = false;

  constructor(
    bus: MessageBus,
    conversation: ConversationManager,
    supervisor: SupervisorService,
  ) {
    super();
    this.bus = bus;
    this.conversation = conversation;
    this.supervisor = supervisor;

    this.setupListeners();
  }

  // ── ① startLoop ────────────────────────────────────────────────────

  async startLoop(idea: string): Promise<void> {
    log.info('[TRIAGE] Step 2: Starting loop with idea:', idea);
    if (this.state !== 'IDLE') {
      this.emit('error', { type: 'invalid-state', details: `Cannot start loop in state ${this.state}` });
      return;
    }

    this.loopCounter++;
    this.currentLoop = {
      id: this.loopCounter,
      idea,
      startedAt: Date.now(),
    };
    this.currentStepIndex = 0;
    this.retryCount = 0;
    this.r6RetryCount = 0;
    this.steps = [];
    this.splitDepth.clear();

    this.setState('PLANNING');
    this.supervisor.setLoop(this.loopCounter, 0);

    try {
      const planSteps = await this.conversation.processUserIdea(idea);
      this.steps = planSteps.map((s) => ({
        title: s.title,
        makerPrompt: s.makerPrompt,
        expectedOutcome: s.expectedOutcome,
      }));

      if (this.steps.length === 0) {
        this.setState('ERROR');
        this.emit('error', { type: 'empty-plan', details: 'AI returned no steps' });
        return;
      }

      this.emit('plan-ready', {
        loop: this.currentLoop,
        steps: this.steps,
      });

      this.executeStep().catch((err) => {
        log.error('[LOOP] Initial executeStep error:', err);
        this.handleFailure('initial-step-error', String(err));
      });
    } catch (err) {
      this.setState('ERROR');
      this.emit('error', {
        type: 'planning-failed',
        details: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // ── R5: Context-Overflow-Splitting ─────────────────────────────────

  estimateTokens(text: string): number {
    return Math.ceil(text.length / 4);
  }

  checkContextOverflow(prompt: string): boolean {
    return this.estimateTokens(prompt) > LIMITS.TOKEN_LIMIT;
  }

  private async handleContextOverflow(originalPrompt: string, stepIndex: number): Promise<void> {
    const originalTitle = this.steps[stepIndex].title;
    const originalExpectedOutcome = this.steps[stepIndex].expectedOutcome;
    const depth = this.splitDepth.get(stepIndex) ?? 0;

    // Max split depth reached → escalate to user
    if (depth >= LIMITS.MAX_SPLIT_DEPTH) {
      this.setState('PAUSED');
      this.emit('split-escalation', {
        loop: this.currentLoop,
        stepIndex,
        depth,
        reason: `Max split depth (${LIMITS.MAX_SPLIT_DEPTH}) reached for step "${originalTitle}"`,
      });
      return;
    }

    // a) Pause
    this.setState('PAUSED');

    // b) Supervisor logs R5 SPLIT event
    this.supervisor.logEvent({
      loop_number: this.loopCounter,
      step_number: stepIndex + 1,
      rule: 'R5',
      event: 'SPLIT',
      source_panel: 'ai',
      target_panel: 'ai',
      details: `Context overflow for step "${originalTitle}" (${this.estimateTokens(originalPrompt)} tokens > ${LIMITS.TOKEN_LIMIT}). Splitting (depth ${depth + 1}).`,
      timestamp: new Date().toISOString(),
    });

    // c) R4 /clear, then ask AI to split the prompt
    await this.supervisor.executeR4Clear();

    let splitResult: { prompt1: string; prompt2: string };
    try {
      splitResult = await this.conversation.requestPromptSplit(originalPrompt);
    } catch (err) {
      this.handleFailure(
        'split-failed',
        `R5 split request failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return;
    }

    // e) Replace current step with two new steps
    const newDepth = depth + 1;
    this.steps.splice(stepIndex, 1,
      { title: `Split 1/2: ${originalTitle}`, makerPrompt: splitResult.prompt1, expectedOutcome: originalExpectedOutcome },
      { title: `Split 2/2: ${originalTitle}`, makerPrompt: splitResult.prompt2, expectedOutcome: originalExpectedOutcome },
    );

    // Track split depth for both new steps
    this.splitDepth.set(stepIndex, newDepth);
    this.splitDepth.set(stepIndex + 1, newDepth);

    this.emit('step-split', {
      loop: this.currentLoop,
      originalStepIndex: stepIndex,
      originalTitle,
      depth: newDepth,
      newSteps: [this.steps[stepIndex].title, this.steps[stepIndex + 1].title],
    });

    // f) Resume execution
    this.setState('EXECUTING');
    this.executeStep().catch((err) => {
      log.error('[LOOP] Split executeStep error:', err);
      this.handleFailure('split-step-error', String(err));
    });
  }

  // ── ② executeStep ──────────────────────────────────────────────────

  private async executeStep(): Promise<void> {
    if (this.currentStepIndex >= this.steps.length) {
      this.setState('COMPLETE');
      this.emit('loop-complete', {
        loop: this.currentLoop,
        totalSteps: this.steps.length,
      });
      return;
    }

    const step = this.steps[this.currentStepIndex];
    log.info(`[TRIAGE] Step 4: Executing step ${this.currentStepIndex + 1}/${this.steps.length}: ${step.title}`);
    this.setState('EXECUTING');
    this.supervisor.setLoop(this.loopCounter, this.currentStepIndex + 1);

    // R5: Check for context overflow before sending to maker
    if (this.checkContextOverflow(step.makerPrompt)) {
      await this.handleContextOverflow(step.makerPrompt, this.currentStepIndex);
      return;
    }

    this.emit('step-start', {
      loop: this.currentLoop,
      stepIndex: this.currentStepIndex,
      step,
    });

    log.info('[TRIAGE] Step 5: Sending to Maker:', step.makerPrompt.substring(0, 100));
    const result = await this.bus.send('ai', 'maker', step.makerPrompt, 'prompt');
    if (!result.success) {
      log.info('[TRIAGE] Step 5 FAILED:', result.reason);
      this.handleFailure('send-failed', `Maker send failed: ${result.reason}`);
    }
    // Result arrives via 'command-result' event → onMakerResult
  }

  // ── ③ onMakerResult ────────────────────────────────────────────────

  private async onMakerResult(makerOutput: MakerOutput): Promise<void> {
    if (this.state !== 'EXECUTING') return;
    log.info(`[TRIAGE] Step 8: Maker output received (exit ${makerOutput.exitCode}):`, makerOutput.summary.substring(0, 100));

    this.currentMakerOutput = makerOutput;
    this.setState('CHECKING');
    this.startCheckingWatchdog();

    // Generate checker commands from maker output
    const commands = CheckerCommandFactory.generateChecks(makerOutput);
    const { valid, rejected } = CheckerCommandFactory.validateAll(commands);

    if (rejected.length > 0) {
      this.emit('checker-rejected', { rejected });
    }

    if (valid.length === 0) {
      // No valid checks — skip to analysis with empty report
      this.onAllCheckersDone();
      return;
    }

    // Track pending checker commands
    this.pendingCheckerCommands = valid.length;
    this.checkerResults = [];

    // Send each valid command to checker panel
    for (const cmd of valid) {
      const result = await this.bus.send('ai', 'checker', cmd, 'verification');
      if (!result.success) {
        this.pendingCheckerCommands--;
        this.checkerResults.push({
          command: cmd,
          stdout: `Send failed: ${result.reason}`,
          exitCode: -1,
          pass: false,
        });
      }
    }

    // If all sends failed immediately, proceed
    if (this.pendingCheckerCommands === 0) {
      this.onAllCheckersDone();
    }
    // Otherwise wait for 'command-result' events → onCheckerResult
  }

  // ── ④ onCheckerResult ──────────────────────────────────────────────

  private async onCheckerResult(result: CheckerOutput): Promise<void> {
    if (this.state !== 'CHECKING') return;
    log.info(`[TRIAGE] Step 11: Checker result: ${result.pass ? 'PASS' : 'FAIL'} — ${result.command}`);

    this.checkerResults.push(result);
    this.pendingCheckerCommands--;

    if (this.pendingCheckerCommands <= 0) {
      this.onAllCheckersDone().catch((err) => {
        log.error('[LOOP] onAllCheckersDone error:', err);
        this.handleFailure('checker-done-error', String(err));
      });
    }
  }

  private clearCheckingWatchdog(): void {
    if (this.checkingWatchdog) {
      clearTimeout(this.checkingWatchdog);
      this.checkingWatchdog = undefined;
    }
  }

  private startCheckingWatchdog(): void {
    this.clearCheckingWatchdog();
    // Watchdog: if CHECKING state lasts longer than checker command timeout + buffer,
    // force completion to prevent infinite hangs
    const watchdogTimeout = TIMEOUTS.COMMAND + 30000; // 2.5 min
    this.checkingWatchdog = setTimeout(() => {
      if (this.state === 'CHECKING' && this.pendingCheckerCommands > 0) {
        log.error(`[LOOP] Checking watchdog fired! ${this.pendingCheckerCommands} checker commands still pending after ${watchdogTimeout}ms`);
        this.emit('checking-timeout', {
          loop: this.currentLoop,
          stepIndex: this.currentStepIndex,
          pendingCommands: this.pendingCheckerCommands,
        });
        // Force all pending to fail
        this.pendingCheckerCommands = 0;
        this.onAllCheckersDone().catch((err) => {
          log.error('[LOOP] Watchdog onAllCheckersDone error:', err);
          this.handleFailure('watchdog-error', String(err));
        });
      }
    }, watchdogTimeout);
  }

  private async onAllCheckersDone(): Promise<void> {
    this.clearCheckingWatchdog();
    const report = this.generateReport();
    log.info(`[TRIAGE] Step 12: All checkers done, report: ${report.status} — ${report.summary}`);

    // R6: Intercept FAIL/PARTIAL before sending to AI
    if (report.status === 'FAIL' || report.status === 'PARTIAL') {
      await this.handleCheckerFail(report);
      return;
    }

    // R6: If we had a FAIL-Stopp active and now PASS, deactivate R6
    if (this.r6RetryCount > 0) {
      this.supervisor.deactivateR6();
      this.r6RetryCount = 0;
    }

    // CHECKER APPROVE: PASS means this step is done. No AI analysis needed.
    this.emit('checker-approve', {
      loop: this.currentLoop,
      stepIndex: this.currentStepIndex,
      totalSteps: this.steps.length,
      report,
    });

    // Check: Is this the last step?
    if (this.currentStepIndex >= this.steps.length - 1) {
      // All steps PASS → LOOP COMPLETE
      this.setState('COMPLETE');
      this.emit('loop-complete', {
        loop: this.currentLoop,
        totalSteps: this.steps.length,
        message: 'CHECKER APPROVE — Alle Schritte erfolgreich',
      });
      return; // STOP. Nothing more to send.
    }

    // More steps remaining → advance to next step after delay
    this.currentStepIndex++;
    this.retryCount = 0;
    this.waitingForApprove = false;

    this.emit('step-approved', {
      loop: this.currentLoop,
      completedStep: this.currentStepIndex - 1,
      nextStep: this.currentStepIndex,
      totalSteps: this.steps.length,
    });

    // Short pause between steps for readability
    await new Promise<void>((resolve) => setTimeout(resolve, TIMEOUTS.STEP_DELAY));

    log.info(`[LOOP] Queue advancing: starting step ${this.currentStepIndex + 1}/${this.steps.length}`);
    this.executeStep().catch((err) => {
      log.error('[LOOP] executeStep error after step advance:', err);
      this.handleFailure('step-advance-error', String(err));
    });
  }

  // ── R6: handleCheckerFail ─────────────────────────────────────────

  private async handleCheckerFail(report: VerificationReport): Promise<void> {
    this.supervisor.activateR6(report);
    this.r6RetryCount++;

    if (this.r6RetryCount > LIMITS.MAX_RETRIES_PER_STEP) {
      this.setState('PAUSED');
      this.supervisor.deactivateR6();
      this.emit('r6-escalation', {
        loop: this.currentLoop,
        stepIndex: this.currentStepIndex,
        retries: this.r6RetryCount,
        report,
        reason: `R6: Max retries (${LIMITS.MAX_RETRIES_PER_STEP}) exceeded. User intervention required.`,
      });
      return;
    }

    // Build correction prompt with FAIL details
    const failedChecks = report.checks
      .filter((c) => !c.pass)
      .map((c) => `  - ${c.command}: expected ${String(c.expected)}, got ${String(c.actual)}`)
      .join('\n');

    const correctionPrompt =
      `Checker hat FAIL gemeldet. Diskrepanzen:\n${report.discrepancies.join('\n')}\n\n` +
      `Fehlgeschlagene Checks:\n${failedChecks}\n\n` +
      `Generiere einen korrigierten Prompt der NUR die fehlgeschlagenen Punkte behebt.`;

    this.emit('r6-correction', {
      loop: this.currentLoop,
      stepIndex: this.currentStepIndex,
      retryCount: this.r6RetryCount,
      correctionPrompt,
    });

    // Send correction through bus — type 'correction' bypasses R6 freeze
    this.setState('EXECUTING');
    const result = await this.bus.send('ai', 'maker', correctionPrompt, 'correction');
    if (!result.success) {
      this.handleFailure('r6-correction-send-failed', `R6 correction send failed: ${result.reason}`);
      return;
    }
    // Maker result arrives via 'command-result' → onMakerResult → checker runs again
    // On next checker pass: deactivateR6 is called below in onAllCheckersDone (report.status === 'PASS')
  }

  // ── ⑤ onAnalysisResult — REMOVED ────────────────────────────────
  // CHECKER PASS now directly advances steps without AI re-analysis.
  // AI analysis is no longer called after checker reports.

  // ── handleFailure ──────────────────────────────────────────────────

  private handleFailure(type: string, details: string): void {
    this.retryCount++;

    this.emit('step-failure', {
      loop: this.currentLoop,
      stepIndex: this.currentStepIndex,
      type,
      details,
      retryCount: this.retryCount,
    });

    if (this.retryCount > LIMITS.MAX_RETRIES_PER_STEP) {
      this.setState('ERROR');
      this.emit('max-retries-exceeded', {
        loop: this.currentLoop,
        stepIndex: this.currentStepIndex,
        retries: this.retryCount,
      });
      return;
    }

    // Retry after STEP_DELAY
    setTimeout(() => {
      if (this.state === 'ERROR' || this.state === 'PAUSED') return;
      this.executeStep().catch((err) => {
        log.error('[LOOP] executeStep retry error:', err);
      });
    }, TIMEOUTS.STEP_DELAY);
  }

  // ── Manual Control: pause / resume / abort ─────────────────────────

  pause(): void {
    if (this.state === 'IDLE' || this.state === 'COMPLETE' || this.state === 'ERROR' || this.state === 'PAUSED') {
      return;
    }
    this.savedState = this.state;
    this.setState('PAUSED');
    this.emit('paused', {
      loop: this.currentLoop,
      stepIndex: this.currentStepIndex,
      previousState: this.savedState,
    });
  }

  resume(): void {
    if (this.state !== 'PAUSED' || !this.savedState) return;

    const resumeTo = this.savedState;
    this.savedState = null;
    this.setState(resumeTo);

    this.emit('resumed', {
      loop: this.currentLoop,
      stepIndex: this.currentStepIndex,
      resumedTo: resumeTo,
    });

    // If we were executing, re-trigger the current step
    if (resumeTo === 'EXECUTING') {
      this.executeStep().catch((err) => {
        log.error('[LOOP] Resume executeStep error:', err);
        this.handleFailure('resume-step-error', String(err));
      });
    }
  }

  abort(): void {
    if (this.state === 'IDLE' || this.state === 'COMPLETE') return;

    const prevState = this.state;
    this.clearCheckingWatchdog();
    this.setState('IDLE');
    this.savedState = null;
    this.steps = [];
    this.pendingCheckerCommands = 0;
    this.checkerResults = [];
    this.currentMakerOutput = null;
    this.waitingForApprove = false;

    this.emit('aborted', {
      loop: this.currentLoop,
      stepIndex: this.currentStepIndex,
      previousState: prevState,
    });

    this.currentLoop = null;
  }

  // ── destroy — Listener-Cleanup bei Neustart ─────────────────────

  destroy(): void {
    this.clearCheckingWatchdog();
    this.supervisor.removeAllListeners('r4-clear-ai');
    this.bus.removeAllListeners('command-result');
    this.removeAllListeners();
  }

  // ── getState ───────────────────────────────────────────────────────

  getState(): LoopControllerState {
    return {
      state: this.state,
      loop: this.currentLoop,
      step: this.currentStepIndex,
      totalSteps: this.steps.length,
      retries: this.retryCount,
    };
  }

  // ── setupListeners ─────────────────────────────────────────────────

  private setupListeners(): void {
    // R4: Supervisor fordert AI-Kontext-Clearing an → ausfuehren + bestaetigen
    this.supervisor.on('r4-clear-ai', () => {
      log.info('[TRIAGE] R4: Clearing AI conversation context');
      this.conversation.resetConversation();
      this.supervisor.emit('r4-cleared:ai');
    });

    this.bus.on('command-result', (event: {
      messageId: string;
      target: string;
      parsed: MakerOutput | CheckerOutput | null;
      exitCode: number;
      error?: string;
    }) => {
      // FIX: Handle null parsed results instead of silently dropping them.
      // A null parsed result means the command timed out or the terminal crashed.
      // Dropping it causes pendingCheckerCommands to never reach 0 → infinite hang.
      if (event.target === 'maker' && this.state === 'EXECUTING') {
        if (!event.parsed) {
          log.error(`[LOOP] Maker command failed (parsed=null, exit=${event.exitCode}, error=${event.error})`);
          const fallback: MakerOutput = {
            files_created: [],
            files_changed: [],
            commands_run: [],
            errors: [event.error || `Command failed with exit ${event.exitCode}`],
            summary: event.error || 'Maker command failed or timed out',
            exitCode: event.exitCode,
            rawOutput: '',
          };
          this.onMakerResult(fallback).catch((err) => {
            log.error('[LOOP] onMakerResult error:', err);
            this.handleFailure('maker-result-error', String(err));
          });
          return;
        }
        this.onMakerResult(event.parsed as MakerOutput).catch((err) => {
          log.error('[LOOP] onMakerResult error:', err);
          this.handleFailure('maker-result-error', String(err));
        });
      } else if (event.target === 'checker' && this.state === 'CHECKING') {
        if (!event.parsed) {
          log.error(`[LOOP] Checker command failed (parsed=null, exit=${event.exitCode}, error=${event.error})`);
          const fallback: CheckerOutput = {
            command: 'unknown',
            stdout: event.error || `Command failed with exit ${event.exitCode}`,
            exitCode: event.exitCode,
            pass: false,
          };
          this.onCheckerResult(fallback).catch((err) => {
            log.error('[LOOP] onCheckerResult error:', err);
          });
          return;
        }
        this.onCheckerResult(event.parsed as CheckerOutput).catch((err) => {
          log.error('[LOOP] onCheckerResult error:', err);
        });
      }
    });
  }

  // ── Report Generator ───────────────────────────────────────────────

  private generateReport(): VerificationReport {
    const checks = this.checkerResults.map((r) => ({
      name: r.command.split(/\s+/)[0],
      command: r.command,
      expected: 'exit 0',
      actual: `exit ${r.exitCode}`,
      pass: r.pass,
    }));

    const passCount = checks.filter((c) => c.pass).length;
    const failCount = checks.length - passCount;
    const allPass = failCount === 0;

    const discrepancies = checks
      .filter((c) => !c.pass)
      .map((c) => `${c.command} → exit ${c.actual}`);

    return {
      loopStep: this.currentStepIndex + 1,
      status: allPass ? 'PASS' : failCount === checks.length ? 'FAIL' : 'PARTIAL',
      checks,
      summary: `${passCount}/${checks.length} checks passed`,
      discrepancies,
      supervisorNotes: '',
    };
  }

  // ── Private helpers ────────────────────────────────────────────────

  private setState(newState: LoopState): void {
    const prev = this.state;
    this.state = newState;
    log.info(`[LOOP] ${prev} → ${newState}`);
    this.emit('state-change', { from: prev, to: newState });
  }
}
