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
// STARTUP DIALOG
// ══════════════════════════════════════════════════════════════════

type ProviderType = 'anthropic' | 'openai' | 'custom';

function initStartupDialog(): void {
  const overlay = document.getElementById('startup-overlay') as HTMLElement;
  const repoPathInput = document.getElementById('startup-repo-path') as HTMLInputElement;
  const connectBtn = document.getElementById('startup-connect-btn') as HTMLButtonElement;
  const btnText = document.getElementById('connect-btn-text') as HTMLElement;
  const spinner = document.getElementById('connect-spinner') as HTMLElement;
  const errorRepoPath = document.getElementById('error-repo-path') as HTMLElement;

  // Provider-specific inputs
  const apiKeyInput = document.getElementById('startup-api-key') as HTMLInputElement;
  const openaiKeyInput = document.getElementById('startup-openai-key') as HTMLInputElement;
  const customEndpointInput = document.getElementById('startup-custom-endpoint') as HTMLInputElement;
  const customKeyInput = document.getElementById('startup-custom-key') as HTMLInputElement;
  const customModelInput = document.getElementById('startup-custom-model') as HTMLInputElement;

  // Error elements
  const errorApiKey = document.getElementById('error-api-key') as HTMLElement;
  const errorOpenaiKey = document.getElementById('error-openai-key') as HTMLElement;
  const errorCustomEndpoint = document.getElementById('error-custom-endpoint') as HTMLElement;
  const errorCustomKey = document.getElementById('error-custom-key') as HTMLElement;

  if (!overlay || !repoPathInput || !connectBtn) return;

  let selectedProvider: ProviderType = 'anthropic';

  // ── Provider Tile Selection ──
  const tiles = document.querySelectorAll<HTMLElement>('.provider-tile');
  const forms = document.querySelectorAll<HTMLElement>('.provider-form');

  tiles.forEach((tile) => {
    tile.addEventListener('click', () => {
      const provider = tile.dataset.provider as ProviderType;
      if (!provider) return;

      selectedProvider = provider;

      // Update tile active states
      tiles.forEach((t) => t.classList.remove('provider-tile--active'));
      tile.classList.add('provider-tile--active');

      // Show/hide provider forms
      forms.forEach((f) => {
        if (f.dataset.providerForm === provider) {
          f.classList.remove('hidden');
        } else {
          f.classList.add('hidden');
        }
      });

      // Clear all errors
      clearAllErrors();
    });
  });

  // Status-Indicator for API-Key validation
  const keyStatus = document.createElement('span');
  keyStatus.className = 'key-status';
  apiKeyInput.parentElement!.appendChild(keyStatus);

  // Request stored config from main process
  ipc.send(IPC_CHANNELS.AUTH_LOAD_KEY);
  ipc.on(IPC_CHANNELS.AUTH_KEY_LOADED, (...args: unknown[]) => {
    const d = args[0] as {
      key?: string;
      repoPath?: string;
      provider?: ProviderType;
      endpoint?: string;
      model?: string;
      keyValid?: boolean;
      keyError?: string;
    };

    // Restore provider selection
    if (d?.provider) {
      selectedProvider = d.provider;
      tiles.forEach((t) => {
        if (t.dataset.provider === d.provider) {
          t.classList.add('provider-tile--active');
        } else {
          t.classList.remove('provider-tile--active');
        }
      });
      forms.forEach((f) => {
        if (f.dataset.providerForm === d.provider) {
          f.classList.remove('hidden');
        } else {
          f.classList.add('hidden');
        }
      });
    }

    // Fill in stored values
    if (d?.key) {
      if (d.provider === 'openai' && !openaiKeyInput.value) {
        openaiKeyInput.value = d.key;
      } else if (d.provider === 'custom' && !customKeyInput.value) {
        customKeyInput.value = d.key;
      } else if (!apiKeyInput.value) {
        apiKeyInput.value = d.key;
      }
      keyStatus.textContent = 'Pruefe...';
      keyStatus.className = 'key-status key-status--pending';
    }
    if (d?.repoPath && !repoPathInput.value) {
      repoPathInput.value = d.repoPath;
    }
    if (d?.endpoint && !customEndpointInput.value) {
      customEndpointInput.value = d.endpoint;
    }
    if (d?.model && !customModelInput.value) {
      customModelInput.value = d.model;
    }

    // Validation result (arrives async)
    if (d?.keyValid === true) {
      keyStatus.textContent = 'Gueltig';
      keyStatus.className = 'key-status key-status--valid';
    } else if (d?.keyValid === false) {
      keyStatus.textContent = d.keyError === 'network' ? 'Keine Verbindung' : 'Ungueltig';
      keyStatus.className = 'key-status key-status--invalid';
    }
  });

  // Clear field errors on input
  const allInputs = [apiKeyInput, openaiKeyInput, customEndpointInput, customKeyInput, customModelInput, repoPathInput];
  allInputs.forEach((input) => {
    if (input) {
      input.addEventListener('input', () => {
        clearAllErrors();
      });
    }
  });

  function clearAllErrors(): void {
    const errorEls = [errorApiKey, errorOpenaiKey, errorCustomEndpoint, errorCustomKey, errorRepoPath];
    errorEls.forEach((el) => { if (el) el.classList.add('hidden'); });
    allInputs.forEach((input) => { if (input) input.classList.remove('input-error'); });
  }

  function showFieldError(el: HTMLElement, input: HTMLInputElement, msg: string): void {
    el.textContent = msg;
    el.classList.remove('hidden');
    input.classList.add('input-error');
  }

  function resetButton(): void {
    btnText.textContent = 'VERBINDEN';
    connectBtn.disabled = false;
    spinner.classList.add('hidden');
  }

  function getProviderData(): { apiKey: string; endpoint?: string; model?: string; errorEl?: HTMLElement; errorInput?: HTMLInputElement } | null {
    switch (selectedProvider) {
      case 'anthropic': {
        const key = apiKeyInput.value.trim();
        if (!key) {
          showFieldError(errorApiKey, apiKeyInput, 'API Key fehlt');
          return null;
        }
        return { apiKey: key };
      }
      case 'openai': {
        const key = openaiKeyInput.value.trim();
        if (!key) {
          showFieldError(errorOpenaiKey, openaiKeyInput, 'API Key fehlt');
          return null;
        }
        return { apiKey: key };
      }
      case 'custom': {
        const endpoint = customEndpointInput.value.trim();
        const key = customKeyInput.value.trim();
        const model = customModelInput.value.trim();
        if (!endpoint) {
          showFieldError(errorCustomEndpoint, customEndpointInput, 'Endpoint URL fehlt');
          return null;
        }
        if (!key) {
          showFieldError(errorCustomKey, customKeyInput, 'API Key fehlt');
          return null;
        }
        return { apiKey: key, endpoint, model: model || undefined };
      }
    }
  }

  connectBtn.addEventListener('click', () => {
    clearAllErrors();

    const repoPath = repoPathInput.value.trim();
    let hasError = false;

    const providerData = getProviderData();
    if (!providerData) hasError = true;

    if (!repoPath) {
      showFieldError(errorRepoPath, repoPathInput, 'Repo-Pfad fehlt');
      hasError = true;
    }
    if (hasError) return;

    // Loading state
    btnText.textContent = 'PR\u00DCFE...';
    connectBtn.disabled = true;
    spinner.classList.remove('hidden');

    // Send connect request with provider config
    ipc.send(IPC_CHANNELS.REPO_CONNECT, {
      provider: selectedProvider,
      apiKey: providerData!.apiKey,
      endpoint: providerData!.endpoint,
      model: providerData!.model,
      path: repoPath,
    });
  });

  // Get the active error element for the current provider
  function getActiveKeyError(): { el: HTMLElement; input: HTMLInputElement } {
    switch (selectedProvider) {
      case 'openai': return { el: errorOpenaiKey, input: openaiKeyInput };
      case 'custom': return { el: errorCustomKey, input: customKeyInput };
      default: return { el: errorApiKey, input: apiKeyInput };
    }
  }

  // Listen for connect result
  ipc.on(IPC_CHANNELS.CONNECT_RESULT, (...args: unknown[]) => {
    const result = args[0] as {
      success: boolean;
      error?: string;
      repoInfo?: { name: string; branch: string };
    };

    if (!result.success) {
      resetButton();
      const { el, input } = getActiveKeyError();

      switch (result.error) {
        case 'path_not_found':
          showFieldError(errorRepoPath, repoPathInput, 'Ordner existiert nicht');
          break;
        case 'no_git':
          showFieldError(errorRepoPath, repoPathInput, 'Kein Git-Repository gefunden');
          break;
        case 'invalid_api_key':
          showFieldError(el, input, 'API Key ung\u00FCltig');
          break;
        case 'network_error':
          showFieldError(el, input, 'Keine Verbindung zum API-Endpoint');
          break;
        default:
          if (result.error && (result.error.includes('API') || result.error.includes('Key') || result.error.includes('Endpoint'))) {
            showFieldError(el, input, result.error);
          } else {
            showFieldError(errorRepoPath, repoPathInput, result.error || 'Unbekannter Fehler');
          }
      }
      return;
    }

    // Success
    const repoName = result.repoInfo?.name || 'Repo';

    // Update supervisor bar
    const repoStatusEl = document.getElementById('repo-status');
    if (repoStatusEl) {
      const branch = result.repoInfo?.branch;
      repoStatusEl.textContent = `REPO: ${repoName}${branch ? ` [${branch}]` : ''}`;
    }

    // Fade out dialog
    overlay.classList.add('startup-fade-out');
    overlay.addEventListener('animationend', () => {
      overlay.classList.add('hidden');
    }, { once: true });

    // Show success toast
    showSuccessToast(`Verbunden mit ${repoName}`);
  });
}

function showSuccessToast(message: string): void {
  const toast = document.createElement('div');
  toast.className = 'connect-success-toast';
  toast.textContent = message;
  document.body.appendChild(toast);
  toast.addEventListener('animationend', () => toast.remove());
}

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

  // panel:clear → ContextManager.clear() + confirmClear()
  ipc.on(IPC_CHANNELS.PANEL_CLEAR, (...args: unknown[]) => {
    const d = args[0] as { panelId: PanelId };
    if (!d?.panelId) return;
    clearAIContext();
    confirmClear(d.panelId);
  });

  // auth:health → Status-Dots
  ipc.on('auth:health', (...args: unknown[]) => {
    const d = args[0] as { ai: boolean; repo: boolean };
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

function updateHealthDots(health: { ai: boolean; repo: boolean }): void {
  const aiDot = document.querySelector('.health-dot-ai') as HTMLElement | null;
  const repoDot = document.querySelector('.health-dot-repo') as HTMLElement | null;

  if (aiDot) {
    aiDot.classList.toggle('health-dot--ok', health.ai);
    aiDot.classList.toggle('health-dot--fail', !health.ai);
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
  // 1. Startup Dialog (shown first, modal over panels)
  initStartupDialog();

  // 2. Supervisor UI → #supervisor-bar
  initSupervisorUI();

  // 3. AI Panel → #panel-ai .panel-content
  aiPanel = new AIPanel('panel-ai');

  // 4. Terminal UI → maker + checker
  terminalUI = new TerminalUI();

  const makerContent = document.querySelector('#panel-maker .panel-content') as HTMLElement;
  const checkerContent = document.querySelector('#panel-checker .panel-content') as HTMLElement;
  if (makerContent) makerContent.id = 'maker-terminal';
  if (checkerContent) checkerContent.id = 'checker-terminal';

  terminalUI.createTerminal('maker-terminal', 'maker');
  terminalUI.createTerminal('checker-terminal', 'checker');

  // 5. Context Manager + ACK Responder
  new AckResponder();

  // 6. IPC listeners not handled by components
  registerIPCListeners();

  // Queue bar updates
  ipc.on(IPC_CHANNELS.LOOP_QUEUE_UPDATE, (...args: unknown[]) => {
    const d = args[0] as { currentStep: number; totalSteps: number };
    if (d) {
      if (d.totalSteps <= 0) {
        aiPanel.hideQueueBar();
      } else {
        aiPanel.updateQueueBar(d.currentStep, d.totalSteps);
      }
    }
  });

  // 7. Panel divider resize + terminal fit
  initDividerResize();
});
