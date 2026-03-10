// Renderer process entry point
import { TerminalUI } from './terminal-ui';
import { AIPanel } from './ai-panel';
import { initSupervisorUI } from './supervisor-ui';
import { clearAIContext, confirmClear } from './context-manager';
import { AckResponder } from './ack-responder';
import { IPC_CHANNELS } from '../shared/constants';
import type { PanelId } from '../shared/types';
import * as ipc from './ipc-client';

// ── Module-level references ──
let terminalUI: TerminalUI;
let aiPanel: AIPanel;

// ══════════════════════════════════════════════════════════════════
// PANEL DIVIDER DRAG-RESIZE
// ══════════════════════════════════════════════════════════════════

function initDividerResize(): void {
  const dividers = document.querySelectorAll<HTMLElement>('.panel-divider');

  dividers.forEach((divider) => {
    let startX: number;
    let leftPanel: HTMLElement;
    let rightPanel: HTMLElement;
    let leftWidth: number;
    let rightWidth: number;

    const onMouseMove = (e: MouseEvent): void => {
      const dx = e.clientX - startX;
      const newLeftWidth = leftWidth + dx;
      const newRightWidth = rightWidth - dx;

      if (newLeftWidth < 200 || newRightWidth < 200) return;

      leftPanel.style.flex = 'none';
      rightPanel.style.flex = 'none';
      leftPanel.style.width = `${newLeftWidth}px`;
      rightPanel.style.width = `${newRightWidth}px`;
    };

    const onMouseUp = (): void => {
      divider.classList.remove('active');
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);

      // Re-fit terminals after resize
      terminalUI.fitAll();
    };

    divider.addEventListener('mousedown', (e: MouseEvent) => {
      e.preventDefault();
      startX = e.clientX;
      leftPanel = divider.previousElementSibling as HTMLElement;
      rightPanel = divider.nextElementSibling as HTMLElement;
      leftWidth = leftPanel.getBoundingClientRect().width;
      rightWidth = rightPanel.getBoundingClientRect().width;

      divider.classList.add('active');
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
      document.addEventListener('mousemove', onMouseMove);
      document.addEventListener('mouseup', onMouseUp);
    });
  });
}

// ══════════════════════════════════════════════════════════════════
// IPC LISTENERS (not handled by component classes)
// ══════════════════════════════════════════════════════════════════

function registerIPCListeners(): void {
  // supervisor:escalation → Error-Dialog
  ipc.on('supervisor:escalation', (...args: unknown[]) => {
    const d = args[0] as { message: string };
    if (d?.message) showErrorDialog(d.message);
  });

  // panel:clear-context → ContextManager.clear() + confirmClear()
  ipc.on('panel:clear-context', (...args: unknown[]) => {
    const d = args[0] as { panelId: PanelId };
    if (!d?.panelId) return;
    clearAIContext();
    confirmClear(d.panelId);
  });

  // loop:plan-ready → AIPanel.showPlan()
  ipc.on('loop:plan-ready', (...args: unknown[]) => {
    const d = args[0] as { plan: string };
    if (!d?.plan) return;
    aiPanel.addMessage({
      role: 'assistant',
      content: d.plan,
      type: 'ai_analysis',
      timestamp: Date.now(),
    });
  });

  // auth:health → Status-Dots
  ipc.on('auth:health', (...args: unknown[]) => {
    const d = args[0] as { claude: boolean; repo: boolean };
    if (d) updateHealthDots(d);
  });
}

// ══════════════════════════════════════════════════════════════════
// ERROR DIALOG
// ══════════════════════════════════════════════════════════════════

function showErrorDialog(message: string): void {
  const existing = document.getElementById('error-dialog-overlay');
  if (existing) existing.remove();

  const overlay = document.createElement('div');
  overlay.id = 'error-dialog-overlay';
  overlay.className = 'error-overlay';

  const dialog = document.createElement('div');
  dialog.className = 'error-dialog';

  const title = document.createElement('span');
  title.className = 'error-dialog-title';
  title.textContent = 'ESCALATION';

  const body = document.createElement('p');
  body.className = 'error-dialog-message';
  body.textContent = message;

  const btn = document.createElement('button');
  btn.className = 'error-dialog-close';
  btn.textContent = 'OK';
  btn.addEventListener('click', () => overlay.remove());

  dialog.appendChild(title);
  dialog.appendChild(body);
  dialog.appendChild(btn);
  overlay.appendChild(dialog);
  document.body.appendChild(overlay);
}

// ══════════════════════════════════════════════════════════════════
// HEALTH STATUS DOTS
// ══════════════════════════════════════════════════════════════════

function updateHealthDots(health: { claude: boolean; repo: boolean }): void {
  const claudeDot = document.querySelector('.health-dot-claude') as HTMLElement | null;
  const repoDot = document.querySelector('.health-dot-repo') as HTMLElement | null;

  if (claudeDot) {
    claudeDot.classList.toggle('health-dot--ok', health.claude);
    claudeDot.classList.toggle('health-dot--fail', !health.claude);
  }
  if (repoDot) {
    repoDot.classList.toggle('health-dot--ok', health.repo);
    repoDot.classList.toggle('health-dot--fail', !health.repo);
  }
}

// ══════════════════════════════════════════════════════════════════
// BOOTSTRAP
// ══════════════════════════════════════════════════════════════════

document.addEventListener('DOMContentLoaded', () => {
  // 1. Supervisor UI → #supervisor-bar
  initSupervisorUI();

  // 2. AI Panel → #panel-ai .panel-content
  aiPanel = new AIPanel('panel-ai');

  // 3. Terminal UI → maker + checker
  terminalUI = new TerminalUI();

  const makerContent = document.querySelector('#panel-maker .panel-content') as HTMLElement;
  const checkerContent = document.querySelector('#panel-checker .panel-content') as HTMLElement;
  if (makerContent) makerContent.id = 'maker-terminal';
  if (checkerContent) checkerContent.id = 'checker-terminal';

  terminalUI.createTerminal('maker-terminal', 'maker');
  terminalUI.createTerminal('checker-terminal', 'checker');

  // 4. Context Manager + ACK Responder
  new AckResponder();

  // 5. IPC listeners not handled by components
  registerIPCListeners();

  // 6. Panel divider resize + terminal fit
  initDividerResize();
});
