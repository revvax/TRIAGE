// Supervisor UI: Rule indicators, panel status, data flow arrows, RvL traffic light

import * as ipc from './ipc-client';
import { IPC_CHANNELS } from '../shared/constants';
import type { PanelId, PanelStatus, RuleStatus, SupervisorState } from '../shared/types';

// ── Step circled numbers ──
const STEP_CIRCLES = ['⓪', '①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩'];

const PANEL_LABELS: Record<PanelId, string> = {
  ai: 'AI',
  maker: 'Maker',
  checker: 'Checker',
};

// ── DOM refs ──
let dotAck: HTMLElement;
let dotClr: HTMLElement;
let dotRvl: HTMLElement;
let loopCounter: HTMLElement;
let repoStatus: HTMLElement;
let svgOverlay: SVGSVGElement;
let rvlOverlay: HTMLElement;
let rvlMessage: HTMLElement;
let stopBtn: HTMLButtonElement;
let stopBtnText: HTMLElement;

// ── SVG arrow elements ──
let arrowAiToMaker: SVGPathElement;
let arrowMakerToChecker: SVGPathElement;
let arrowCheckerToAi: SVGPathElement;
let gateAiToMaker: SVGCircleElement;
let gateMakerToChecker: SVGCircleElement;
let gateCheckerToAi: SVGCircleElement;

// ── State ──
let state: SupervisorState = {
  rules: { ack: 'OK', clr: 'OK', rvl: 'OK' },
  panelStatus: { ai: 'IDLE', maker: 'IDLE', checker: 'IDLE' },
  queues: { ai: 0, maker: 0, checker: 0 },
  currentLoop: 0,
  currentStep: 0,
  maxLoops: 50,
};

// Loop state tracking for stop button (not part of SupervisorState)
let loopState: string = 'IDLE';

// ══════════════════════════════════════════════════════════════════
// INIT
// ══════════════════════════════════════════════════════════════════

export function initSupervisorUI(): void {
  cacheDOMRefs();
  injectPanelStatusDots();
  createSVGOverlay();
  createRvLOverlay();
  bindIPC();

  // Initial render
  renderRuleIndicators();
  renderLoopCounter();
  renderAllPanelStatus();
  renderArrows();
  deriveStopButtonState();

  window.addEventListener('resize', () => recalcArrowPositions());
}

function cacheDOMRefs(): void {
  dotAck = document.querySelector('.dot-ack')!;
  dotClr = document.querySelector('.dot-clr')!;
  dotRvl = document.querySelector('.dot-rvl')!;
  loopCounter = document.getElementById('loop-counter')!;
  repoStatus = document.getElementById('repo-status')!;

  // Stop button
  stopBtn = document.getElementById('stop-btn') as HTMLButtonElement;
  stopBtnText = stopBtn.querySelector('.stop-button-text')!;
  stopBtn.addEventListener('click', () => {
    if (stopBtn.classList.contains('stop-button--working')) {
      // Flash effect then go idle
      stopBtn.classList.add('stop-button--flash');
      setTimeout(() => stopBtn.classList.remove('stop-button--flash'), 300);
      ipc.send(IPC_CHANNELS.LOOP_STOP);
    }
  });
}

// ══════════════════════════════════════════════════════════════════
// 1. SUPERVISOR BAR — Rule Indicator Dots
// ══════════════════════════════════════════════════════════════════

function renderRuleIndicators(): void {
  applyDotStatus(dotAck, state.rules.ack);
  applyDotStatus(dotClr, state.rules.clr);
  applyDotStatus(dotRvl, state.rules.rvl);
}

function applyDotStatus(dot: HTMLElement, status: RuleStatus): void {
  dot.classList.remove('dot--ok', 'dot--fail', 'dot--pending');
  dot.classList.add(`dot--${status.toLowerCase()}`);
}

// ══════════════════════════════════════════════════════════════════
// 2. SUPERVISOR BAR — Loop Counter
// ══════════════════════════════════════════════════════════════════

function renderLoopCounter(): void {
  if (state.currentLoop === 0) {
    loopCounter.textContent = 'LOOP: 0';
  } else {
    const stepChar = STEP_CIRCLES[state.currentStep] ?? `(${state.currentStep})`;
    loopCounter.textContent = `Loop ${state.currentLoop} · SCHRITT ${stepChar}`;
  }
}

// ══════════════════════════════════════════════════════════════════
// 2b. STOP BUTTON — State management
// ══════════════════════════════════════════════════════════════════

// Heartbeat watchdog — detects stale/hung main process
const HEARTBEAT_TIMEOUT = 8000; // 8s (heartbeat every 3s, so 2 missed = stale)
let heartbeatWatchdog: ReturnType<typeof setTimeout> | null = null;
let isStale = false;

function setStopButtonState(mode: 'idle' | 'working' | 'paused' | 'stale'): void {
  stopBtn.classList.remove(
    'stop-button--idle', 'stop-button--working',
    'stop-button--paused', 'stop-button--stale',
  );
  stopBtn.classList.add(`stop-button--${mode}`);

  if (mode === 'idle') {
    stopBtn.disabled = true;
    stopBtnText.textContent = 'STOP';
  } else if (mode === 'working') {
    stopBtn.disabled = false;
    stopBtnText.textContent = 'STOP';
  } else if (mode === 'paused') {
    stopBtn.disabled = true;
    stopBtnText.textContent = 'PAUSED';
  } else if (mode === 'stale') {
    stopBtn.disabled = false;
    stopBtnText.textContent = 'STALE';
  }
}

function deriveStopButtonState(): void {
  const activeStates = ['PLANNING', 'EXECUTING', 'CHECKING', 'ANALYZING'];
  const isLoopActive = state.currentLoop > 0 && activeStates.includes(loopState);

  if (isStale && isLoopActive) {
    setStopButtonState('stale');
  } else if (isLoopActive) {
    setStopButtonState('working');
  } else if (loopState === 'PAUSED') {
    setStopButtonState('paused');
  } else {
    setStopButtonState('idle');
    resetHeartbeatWatchdog();
  }
}

function resetHeartbeatWatchdog(): void {
  isStale = false;
  if (heartbeatWatchdog) clearTimeout(heartbeatWatchdog);
  heartbeatWatchdog = null;
}

function startHeartbeatWatchdog(): void {
  isStale = false;
  if (heartbeatWatchdog) clearTimeout(heartbeatWatchdog);
  heartbeatWatchdog = setTimeout(() => {
    isStale = true;
    deriveStopButtonState();
  }, HEARTBEAT_TIMEOUT);
}

function onHeartbeat(heartbeatLoopState: string): void {
  loopState = heartbeatLoopState;
  isStale = false;

  const activeStates = ['PLANNING', 'EXECUTING', 'CHECKING', 'ANALYZING'];
  if (activeStates.includes(loopState)) {
    // Restart watchdog — expect next heartbeat within timeout
    startHeartbeatWatchdog();
    deriveStopButtonState();
  } else {
    resetHeartbeatWatchdog();
    deriveStopButtonState();
  }
}

// ══════════════════════════════════════════════════════════════════
// 3. PANEL STATUS — Dots + Queue Badges + Wait Labels
// ══════════════════════════════════════════════════════════════════

function injectPanelStatusDots(): void {
  const panels: PanelId[] = ['ai', 'maker', 'checker'];

  panels.forEach((id) => {
    const header = document.querySelector(`#panel-${id} .panel-header`);
    if (!header) return;

    // Status dot (prepend)
    const dot = document.createElement('span');
    dot.className = 'panel-status-dot panel-status-dot--idle';
    dot.dataset.panel = id;
    header.insertBefore(dot, header.firstChild);

    // Queue badge (append)
    const badge = document.createElement('span');
    badge.className = 'panel-queue-badge hidden';
    badge.dataset.panel = id;
    header.appendChild(badge);

    // Wait label (append)
    const lbl = document.createElement('span');
    lbl.className = 'panel-wait-label hidden';
    lbl.dataset.panel = id;
    header.appendChild(lbl);
  });
}

function renderPanelStatus(id: PanelId, waitingOn?: PanelId): void {
  const status = state.panelStatus[id];
  const dot = document.querySelector(`.panel-status-dot[data-panel="${id}"]`) as HTMLElement | null;
  if (dot) {
    dot.classList.remove('panel-status-dot--idle', 'panel-status-dot--working', 'panel-status-dot--waiting');
    dot.classList.add(`panel-status-dot--${status.toLowerCase()}`);
  }

  const lbl = document.querySelector(`.panel-wait-label[data-panel="${id}"]`) as HTMLElement | null;
  if (lbl) {
    if (status === 'WAITING' && waitingOn) {
      lbl.textContent = `⏳ Wartet auf ${PANEL_LABELS[waitingOn]}…`;
      lbl.classList.remove('hidden');
    } else {
      lbl.classList.add('hidden');
    }
  }

  // Queue badge
  const badge = document.querySelector(`.panel-queue-badge[data-panel="${id}"]`) as HTMLElement | null;
  if (badge) {
    const q = state.queues[id];
    if (q > 0) {
      badge.textContent = `(${q})`;
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
  }
}

function renderAllPanelStatus(): void {
  (['ai', 'maker', 'checker'] as PanelId[]).forEach((id) => renderPanelStatus(id));
}

// ══════════════════════════════════════════════════════════════════
// 4. DATAFLOW ARROWS — SVG Overlay
// ══════════════════════════════════════════════════════════════════

const ARROW_COLORS: Record<string, string> = {
  'ai-maker': '#8e7cc3',     // Violett
  'maker-checker': '#c4956a', // Kupfer
  'checker-ai': '#7a9e7e',   // Grün
  inactive: '#3a332a',
};

function createSVGOverlay(): void {
  svgOverlay = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svgOverlay.id = 'dataflow-overlay';

  // ── Defs: arrow markers ──
  const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');

  const markers = [
    { id: 'ah-ai-maker', color: ARROW_COLORS['ai-maker'] },
    { id: 'ah-maker-checker', color: ARROW_COLORS['maker-checker'] },
    { id: 'ah-checker-ai', color: ARROW_COLORS['checker-ai'] },
    { id: 'ah-inactive', color: ARROW_COLORS.inactive },
  ];

  markers.forEach(({ id, color }) => {
    const m = document.createElementNS('http://www.w3.org/2000/svg', 'marker');
    m.setAttribute('id', id);
    m.setAttribute('viewBox', '0 0 10 7');
    m.setAttribute('refX', '10');
    m.setAttribute('refY', '3.5');
    m.setAttribute('markerWidth', '8');
    m.setAttribute('markerHeight', '6');
    m.setAttribute('orient', 'auto');
    const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
    poly.setAttribute('points', '0 0, 10 3.5, 0 7');
    poly.setAttribute('fill', color);
    m.appendChild(poly);
    defs.appendChild(m);
  });

  svgOverlay.appendChild(defs);

  // ── Paths ──
  arrowAiToMaker = mkPath('path-ai-maker');
  arrowMakerToChecker = mkPath('path-maker-checker');
  arrowCheckerToAi = mkPath('path-checker-ai');
  svgOverlay.appendChild(arrowAiToMaker);
  svgOverlay.appendChild(arrowMakerToChecker);
  svgOverlay.appendChild(arrowCheckerToAi);

  // ── Gate icons (circle on each arrow) ──
  gateAiToMaker = mkGate('gate-ai-maker');
  gateMakerToChecker = mkGate('gate-maker-checker');
  gateCheckerToAi = mkGate('gate-checker-ai');
  svgOverlay.appendChild(gateAiToMaker);
  svgOverlay.appendChild(gateMakerToChecker);
  svgOverlay.appendChild(gateCheckerToAi);

  document.body.appendChild(svgOverlay);
  requestAnimationFrame(() => recalcArrowPositions());
}

function mkPath(id: string): SVGPathElement {
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('id', id);
  p.setAttribute('fill', 'none');
  p.setAttribute('stroke', ARROW_COLORS.inactive);
  p.setAttribute('stroke-width', '2');
  p.setAttribute('stroke-dasharray', '6 3');
  p.setAttribute('opacity', '0.6');
  return p;
}

function mkGate(id: string): SVGCircleElement {
  const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
  c.setAttribute('id', id);
  c.setAttribute('r', '5');
  c.setAttribute('fill', '#7a9e7e');
  c.setAttribute('stroke', '#1a1714');
  c.setAttribute('stroke-width', '2');
  return c;
}

function recalcArrowPositions(): void {
  const ai = document.getElementById('panel-ai');
  const mk = document.getElementById('panel-maker');
  const ck = document.getElementById('panel-checker');
  if (!ai || !mk || !ck) return;

  const aR = ai.getBoundingClientRect();
  const mR = mk.getBoundingClientRect();
  const cR = ck.getBoundingClientRect();
  const y = 48 + 16; // midpoint of header zone

  // AI → Maker (top arc between dividers)
  const a1 = aR.right, a2 = mR.left, aMid = (a1 + a2) / 2;
  arrowAiToMaker.setAttribute('d', `M${a1} ${y} C${aMid} ${y - 12},${aMid} ${y - 12},${a2} ${y}`);
  gateAiToMaker.setAttribute('cx', `${aMid}`);
  gateAiToMaker.setAttribute('cy', `${y - 10}`);

  // Maker → Checker (top arc)
  const b1 = mR.right, b2 = cR.left, bMid = (b1 + b2) / 2;
  arrowMakerToChecker.setAttribute('d', `M${b1} ${y} C${bMid} ${y - 12},${bMid} ${y - 12},${b2} ${y}`);
  gateMakerToChecker.setAttribute('cx', `${bMid}`);
  gateMakerToChecker.setAttribute('cy', `${y - 10}`);

  // Checker → AI (bottom return arc)
  const cx1 = cR.left + cR.width / 2;
  const cx2 = aR.left + aR.width / 2;
  const botY = Math.max(aR.bottom, cR.bottom) + 20;
  arrowCheckerToAi.setAttribute('d', `M${cx1} ${cR.bottom} C${cx1} ${botY},${cx2} ${botY},${cx2} ${aR.bottom}`);
  const gMid = (cx1 + cx2) / 2;
  gateCheckerToAi.setAttribute('cx', `${gMid}`);
  gateCheckerToAi.setAttribute('cy', `${botY}`);
}

interface ArrowCfg {
  path: SVGPathElement;
  gate: SVGCircleElement;
  color: string;
  marker: string;
}

function arrowCfgs(): ArrowCfg[] {
  return [
    { path: arrowAiToMaker, gate: gateAiToMaker, color: ARROW_COLORS['ai-maker'], marker: 'ah-ai-maker' },
    { path: arrowMakerToChecker, gate: gateMakerToChecker, color: ARROW_COLORS['maker-checker'], marker: 'ah-maker-checker' },
    { path: arrowCheckerToAi, gate: gateCheckerToAi, color: ARROW_COLORS['checker-ai'], marker: 'ah-checker-ai' },
  ];
}

function renderArrows(): void {
  const cfgs = arrowCfgs();
  const ps = state.panelStatus;

  // Arrow active when its target panel is WORKING
  setArrow(cfgs[0], ps.maker === 'WORKING');
  setArrow(cfgs[1], ps.checker === 'WORKING');
  setArrow(cfgs[2], ps.ai === 'WORKING');

  // Gates: green = open, red = RvL blocked
  const open = state.rules.rvl !== 'FAIL';
  [cfgs[0].gate, cfgs[1].gate, cfgs[2].gate].forEach((g) =>
    g.setAttribute('fill', open ? '#7a9e7e' : '#e07a5f')
  );
}

function setArrow(cfg: ArrowCfg, active: boolean): void {
  if (active) {
    cfg.path.setAttribute('stroke', cfg.color);
    cfg.path.setAttribute('opacity', '1');
    cfg.path.setAttribute('marker-end', `url(#${cfg.marker})`);
    cfg.path.classList.add('arrow--active');
  } else {
    cfg.path.setAttribute('stroke', ARROW_COLORS.inactive);
    cfg.path.setAttribute('opacity', '0.6');
    cfg.path.setAttribute('marker-end', 'url(#ah-inactive)');
    cfg.path.classList.remove('arrow--active');
  }
}

// ══════════════════════════════════════════════════════════════════
// 5. RVL-AMPEL (Traffic Light Overlay)
// ══════════════════════════════════════════════════════════════════

function createRvLOverlay(): void {
  rvlOverlay = document.createElement('div');
  rvlOverlay.id = 'rvl-overlay';
  rvlOverlay.classList.add('hidden');
  rvlOverlay.innerHTML = `
    <div class="rvl-ampel">
      <div class="rvl-ampel-light"></div>
      <span class="rvl-ampel-label" id="rvl-ampel-msg">Rechts vor Links — wartet auf …</span>
    </div>`;
  document.body.appendChild(rvlOverlay);
  rvlMessage = document.getElementById('rvl-ampel-msg')!;
}

function showRvLAmpel(source: PanelId, target: PanelId): void {
  rvlMessage.textContent = `Rechts vor Links — wartet auf ${PANEL_LABELS[target]}`;
  rvlOverlay.classList.remove('hidden');
  renderPanelStatus(source, target);
}

function hideRvLAmpel(): void {
  rvlOverlay.classList.add('hidden');
}

// ══════════════════════════════════════════════════════════════════
// 6. IPC BINDINGS
// ══════════════════════════════════════════════════════════════════

function bindIPC(): void {
  // supervisor:rule-update → Dots
  ipc.on(IPC_CHANNELS.SUPERVISOR_RULE_UPDATE, (...args: unknown[]) => {
    const d = args[0] as { rule: 'ack' | 'clr' | 'rvl'; status: RuleStatus };
    state.rules[d.rule] = d.status;
    renderRuleIndicators();
    renderArrows();
  });

  // supervisor:status → Full state sync
  ipc.on(IPC_CHANNELS.SUPERVISOR_STATUS, (...args: unknown[]) => {
    const s = args[0] as SupervisorState;
    state = s;
    renderRuleIndicators();
    renderLoopCounter();
    renderAllPanelStatus();
    renderArrows();
    deriveStopButtonState();
  });

  // panel:status-update → Single panel change
  ipc.on(IPC_CHANNELS.PANEL_STATUS_UPDATE, (...args: unknown[]) => {
    const d = args[0] as { panel: PanelId; status: PanelStatus; waitingOn?: PanelId };
    state.panelStatus[d.panel] = d.status;
    renderPanelStatus(d.panel, d.waitingOn);
    renderArrows();
    deriveStopButtonState();
  });

  // supervisor:rvl → RvL wait / resume → Ampel
  ipc.on(IPC_CHANNELS.SUPERVISOR_RVL, (...args: unknown[]) => {
    const d = args[0] as {
      type: 'wait' | 'resume';
      source?: PanelId;
      target?: PanelId;
      queueSize?: number;
    };
    if (d.type === 'wait' && d.source && d.target) {
      if (d.queueSize != null) state.queues[d.target] = d.queueSize;
      showRvLAmpel(d.source, d.target);
    } else if (d.type === 'resume') {
      hideRvLAmpel();
    }
  });

  // loop:step → Loop counter + loop state
  ipc.on(IPC_CHANNELS.LOOP_STEP, (...args: unknown[]) => {
    const d = args[0] as { loop: number; step: number; maxLoops?: number; loopState?: string };
    state.currentLoop = d.loop;
    state.currentStep = d.step;
    if (d.maxLoops != null) state.maxLoops = d.maxLoops;
    if (d.loopState != null) loopState = d.loopState;
    renderLoopCounter();
    // Start watchdog when loop becomes active
    const activeStates = ['PLANNING', 'EXECUTING', 'CHECKING', 'ANALYZING'];
    if (activeStates.includes(loopState)) {
      startHeartbeatWatchdog();
    }
    deriveStopButtonState();
  });

  // loop:heartbeat → Prove main process is alive
  ipc.on(IPC_CHANNELS.LOOP_HEARTBEAT, (...args: unknown[]) => {
    const d = args[0] as { loopState: string; loop: number; step: number };
    onHeartbeat(d.loopState);
  });

  // loop:complete → Reset stop button
  ipc.on(IPC_CHANNELS.LOOP_COMPLETE, () => {
    loopState = 'COMPLETE';
    resetHeartbeatWatchdog();
    deriveStopButtonState();
  });

  // loop:abort → Reset stop button
  ipc.on(IPC_CHANNELS.LOOP_ABORT, () => {
    loopState = 'IDLE';
    resetHeartbeatWatchdog();
    deriveStopButtonState();
  });

  // repo:status → Repo label
  ipc.on(IPC_CHANNELS.REPO_STATUS, (...args: unknown[]) => {
    const d = args[0] as { path?: string; branch?: string; connected: boolean };
    if (d.connected && d.path) {
      const name = d.path.split('/').pop() || d.path;
      repoStatus.textContent = `REPO: ${name}${d.branch ? ` [${d.branch}]` : ''}`;
    } else {
      repoStatus.textContent = 'REPO: –';
    }
  });
}
