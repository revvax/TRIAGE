import { LoopController } from '../loop-controller';
import { MessageBus } from '../message-bus';
import { SupervisorService } from '../supervisor';
import { AuditTrail } from '../audit-trail';

const SMOKE_IDEA =
  'Erstelle eine Datei hello.ts mit einer Funktion greet(name: string): string die Hello {name} zurückgibt.';

const TIMEOUT_MS = 120_000;

export async function runSmokeTest(
  loopController: LoopController,
  messageBus: MessageBus,
  supervisor: SupervisorService,
  auditTrail: AuditTrail,
): Promise<{ success: boolean; report: string }> {
  void messageBus;

  const startTime = Date.now();

  // ── 1. Start loop and wait for completion or timeout ─────────────────
  const completed = await new Promise<boolean>((resolve) => {
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        cleanup();
        resolve(false);
      }
    }, TIMEOUT_MS);

    const onComplete = () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        cleanup();
        resolve(true);
      }
    };

    const onError = () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        cleanup();
        resolve(false);
      }
    };

    const onAborted = () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        cleanup();
        resolve(false);
      }
    };

    const cleanup = () => {
      loopController.removeListener('loop-complete', onComplete);
      loopController.removeListener('error', onError);
      loopController.removeListener('loop-aborted', onAborted);
    };

    loopController.on('loop-complete', onComplete);
    loopController.on('error', onError);
    loopController.on('loop-aborted', onAborted);

    loopController.startLoop(SMOKE_IDEA);
  });

  const durationMs = Date.now() - startTime;

  // ── 2. Gather state ──────────────────────────────────────────────────
  const loopState = loopController.getState();
  const supervisorState = supervisor.getState();
  const loopSteps = auditTrail.getLoopSteps();
  const supervisorEvents = auditTrail.getSupervisorEvents();

  // ── 3. Evaluate criteria ─────────────────────────────────────────────
  const loopCompleted = completed && loopState.state === 'COMPLETE';

  const rules = supervisorState.rules;
  const allRulesOk =
    rules.ack === 'OK' && rules.clr === 'OK' && rules.rvl === 'OK';

  const hasPassEntry = loopSteps.some(
    (s) => (s as Record<string, unknown>).verification_status === 'PASS',
  );

  const failEvents = supervisorEvents.filter(
    (e) => (e as Record<string, unknown>).event === 'FAIL',
  );
  const failCount = failEvents.length;

  const success = loopCompleted && allRulesOk && hasPassEntry && failCount === 0;

  // ── 4. Format report ─────────────────────────────────────────────────
  const durationSec = (durationMs / 1000).toFixed(1);
  const report = [
    '## Smoke Test Results',
    `Loop completed: ${loopCompleted ? 'ja' : 'nein'}`,
    `Supervisor rules: ACK=${rules.ack}, CLR=${rules.clr}, RvL=${rules.rvl}`,
    `Audit trail PASS: ${hasPassEntry ? 'ja' : 'nein'}`,
    `Supervisor FAILs: ${failCount}`,
    `Duration: ${durationSec}s`,
  ].join('\n');

  return { success, report };
}
