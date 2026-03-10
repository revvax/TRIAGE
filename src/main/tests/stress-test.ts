import { createHash } from 'crypto';
import { SupervisorService } from '../supervisor';
import { TerminalManager } from '../terminal-manager';
import { MessageBus } from '../message-bus';
import { AuditTrail } from '../audit-trail';
import { BusMessage, PanelId, MessageType } from '../../shared/types';

// ── Helpers ─────────────────────────────────────────────────────────

let msgCounter = 0;

function createMsg(
  source: PanelId,
  target: PanelId,
  payload: string,
  type: MessageType = 'prompt',
): BusMessage {
  const id = `stress-${++msgCounter}-${Date.now()}`;
  return {
    id,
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
}

function defer(fn: () => void): void {
  setImmediate(fn);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Auto-respond to CLR (clear-panel + force-clear-panel) */
function autoClr(sv: SupervisorService): () => void {
  const handler = (panel: PanelId) => defer(() => sv.emit('clr-confirmed', panel));
  sv.on('clear-panel', handler);
  sv.on('force-clear-panel', handler);
  return () => {
    sv.removeListener('clear-panel', handler);
    sv.removeListener('force-clear-panel', handler);
  };
}

/** Auto-respond to ACK on deliver */
function autoAck(sv: SupervisorService): () => void {
  const handler = (msg: BusMessage) => {
    defer(() => sv.emit(`ack:${msg.id}`, msg.payloadHash));
  };
  sv.on('deliver', handler);
  return () => sv.removeListener('deliver', handler);
}

interface TestResult {
  name: string;
  pass: boolean;
  details: string;
}

// ═══════════════════════════════════════════════════════════════════
// TEST 1: ACK-FAIL
// Sende Message, unterdrücke ACK → 3 Retries + FAIL
// Erwartung: ruleStatus.ack=FAIL, RETRY×3 + FAIL in eventLog
// ═══════════════════════════════════════════════════════════════════
async function testAckFail(): Promise<TestResult> {
  const sv = new SupervisorService();
  const removeClr = autoClr(sv);
  // Kein ACK-Handler → alle Versuche laufen in Timeout

  const msg = createMsg('ai', 'maker', 'stress-ack-fail-payload');
  const result = await sv.routeMessage(msg);

  removeClr();

  const state = sv.getState();
  const events = sv.getEventLog();
  const retries = events.filter((e) => e.rule === 'ACK' && e.event === 'RETRY');
  const fails = events.filter((e) => e.rule === 'ACK' && e.event === 'FAIL');

  const pass =
    state.rules.ack === 'FAIL' &&
    retries.length === 3 &&
    fails.length >= 1 &&
    !result.success &&
    result.reason === 'ack-failed';

  sv.destroy();

  return {
    name: 'ACK-FAIL',
    pass,
    details: `ack=${state.rules.ack} retries=${retries.length}/3 fails=${fails.length}`,
  };
}

// ═══════════════════════════════════════════════════════════════════
// TEST 2: CLR-FAIL
// Blockiere erstes clear-panel, erlaube force-clear → 1× RETRY
// Erwartung: Timeout → Force-Clear → OK
// ═══════════════════════════════════════════════════════════════════
async function testClrFail(): Promise<TestResult> {
  const sv = new SupervisorService();

  // Nur auf force-clear-panel antworten, NICHT auf clear-panel
  const forceHandler = (panel: PanelId) => {
    defer(() => sv.emit('clr-confirmed', panel));
  };
  sv.on('force-clear-panel', forceHandler);

  const removeAck = autoAck(sv);

  const msg = createMsg('ai', 'checker', 'stress-clr-fail-payload');
  const result = await sv.routeMessage(msg);

  sv.removeListener('force-clear-panel', forceHandler);
  removeAck();

  const events = sv.getEventLog();
  const clrRetries = events.filter((e) => e.rule === 'CLR' && e.event === 'RETRY');
  const ackOk = events.filter((e) => e.rule === 'ACK' && e.event === 'OK');

  const pass = clrRetries.length === 1 && result.success === true && ackOk.length >= 1;

  sv.destroy();

  return {
    name: 'CLR-FAIL',
    pass,
    details: `clr_retries=${clrRetries.length}/1 success=${result.success} ack=${ackOk.length}`,
  };
}

// ═══════════════════════════════════════════════════════════════════
// TEST 3: RvL-BLOCKADE
// Checker WORKING(5s), 2 Messages → beide in Queue, Absender WAITING
// Nach IDLE: FIFO-Abarbeitung, Reihenfolge korrekt
// ═══════════════════════════════════════════════════════════════════
async function testRvlBlockade(): Promise<TestResult> {
  const sv = new SupervisorService();
  sv.setPanelStatus('checker', 'WORKING');

  const msg1 = createMsg('ai', 'checker', 'stress-rvl-first');
  const msg2 = createMsg('maker', 'checker', 'stress-rvl-second');

  // Beide Messages senden → werden gequeued (RvL)
  const res1 = await sv.routeMessage(msg1);
  const res2 = await sv.routeMessage(msg2);

  // Queue-State prüfen
  const stateQ = sv.getState();
  const bothQueued = res1.reason === 'queued-rvl' && res2.reason === 'queued-rvl';
  const sendersWaiting =
    stateQ.panelStatus.ai === 'WAITING' && stateQ.panelStatus.maker === 'WAITING';

  // Delivery-Handler für Queue-Drain
  const deliveryOrder: string[] = [];
  const removeClr = autoClr(sv);
  const deliverHandler = (delivered: BusMessage) => {
    deliveryOrder.push(delivered.id);
    defer(() => {
      sv.emit(`ack:${delivered.id}`, delivered.payloadHash);
      setTimeout(() => sv.setPanelStatus(delivered.target, 'IDLE'), 50);
    });
  };
  sv.on('deliver', deliverHandler);

  // Checker freigeben → Queue-Processing startet
  sv.setPanelStatus('checker', 'IDLE');
  await sleep(1500);

  removeClr();
  sv.removeListener('deliver', deliverHandler);

  const events = sv.getEventLog();
  const queueEvents = events.filter((e) => e.rule === 'RvL' && e.event === 'QUEUE');
  const fifo =
    deliveryOrder.length >= 2 &&
    deliveryOrder[0] === msg1.id &&
    deliveryOrder[1] === msg2.id;

  const pass = bothQueued && sendersWaiting && queueEvents.length === 2 && fifo;

  sv.destroy();

  return {
    name: 'RvL-BLOCKADE',
    pass,
    details: `queued=${queueEvents.length}/2 waiting=${sendersWaiting} fifo=${fifo} delivered=${deliveryOrder.length}`,
  };
}

// ═══════════════════════════════════════════════════════════════════
// TEST 4: DOPPEL-BLOCKADE
// Checker WORKING → AI + Maker senden gleichzeitig → 2× QUEUE
// ═══════════════════════════════════════════════════════════════════
async function testDoppelBlockade(): Promise<TestResult> {
  const sv = new SupervisorService();
  sv.setPanelStatus('checker', 'WORKING');

  const msgAi = createMsg('ai', 'checker', 'stress-doppel-ai');
  const msgMk = createMsg('maker', 'checker', 'stress-doppel-maker');

  // Gleichzeitig senden
  const [resAi, resMk] = await Promise.all([
    sv.routeMessage(msgAi),
    sv.routeMessage(msgMk),
  ]);

  const state = sv.getState();
  const events = sv.getEventLog();
  const queueEvents = events.filter((e) => e.rule === 'RvL' && e.event === 'QUEUE');

  const pass =
    resAi.reason === 'queued-rvl' &&
    resMk.reason === 'queued-rvl' &&
    queueEvents.length === 2 &&
    state.queues.checker === 2;

  // Queue drainieren für Cleanup
  const removeClr = autoClr(sv);
  const drainHandler = (msg: BusMessage) => {
    defer(() => {
      sv.emit(`ack:${msg.id}`, msg.payloadHash);
      setTimeout(() => sv.setPanelStatus(msg.target, 'IDLE'), 50);
    });
  };
  sv.on('deliver', drainHandler);
  sv.setPanelStatus('checker', 'IDLE');
  await sleep(1500);
  sv.removeListener('deliver', drainHandler);
  removeClr();
  sv.destroy();

  return {
    name: 'DOPPEL-BLOCKADE',
    pass,
    details: `queue_events=${queueEvents.length}/2 ai=${resAi.reason} maker=${resMk.reason} size=${state.queues.checker}`,
  };
}

// ═══════════════════════════════════════════════════════════════════
// Export
// ═══════════════════════════════════════════════════════════════════
export async function runStressTest(
  _supervisor: SupervisorService,
  _terminalManager: TerminalManager,
  _messageBus: MessageBus,
  auditTrail: AuditTrail,
): Promise<{ success: boolean; report: string; results: TestResult[] }> {
  msgCounter = 0;
  const results: TestResult[] = [];

  // Jeder Test nutzt einen isolierten Supervisor für saubere Ergebnisse
  results.push(await testAckFail());
  results.push(await testClrFail());
  results.push(await testRvlBlockade());
  results.push(await testDoppelBlockade());

  // Ergebnisse in Audit-Trail loggen
  for (const r of results) {
    auditTrail.logSupervisorEvent({
      loop_number: 0,
      step_number: 0,
      rule: 'ACK',
      event: r.pass ? 'OK' : 'FAIL',
      source_panel: 'ai',
      target_panel: 'checker',
      details: `STRESS ${r.name}: ${r.pass ? 'PASSED' : 'FAILED'} – ${r.details}`,
    });
  }

  const success = results.every((r) => r.pass);
  const report = formatReport(results);

  return { success, report, results };
}

function formatReport(results: TestResult[]): string {
  const label = (ok: boolean) => (ok ? 'PASS' : 'FAIL');
  const allPassed = results.every((r) => r.pass);

  const lines = [
    '## Stress Test Results',
    ...results.map((r, i) => `TEST ${i + 1} (${r.name}): ${label(r.pass)}`),
    `Supervisor events: [${results.length}]`,
    '',
    allPassed ? '**ALL STRESS TESTS PASSED**' : '**STRESS TESTS FAILED**',
  ];

  return lines.join('\n');
}
