import { app, BrowserWindow, shell } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import log from 'electron-log';

log.transports.file.level = 'debug';
log.transports.console.level = 'debug';
import Store from 'electron-store';
import { IPCBridge } from './ipc-bridge';
import { SupervisorService } from './supervisor';
import { TerminalManager } from './terminal-manager';
import { MessageBus } from './message-bus';
import { AuthManager } from './auth-manager';
import { RepoManager } from './repo-manager';
import { LoopController } from './loop-controller';
import { ConversationManager } from './conversation-manager';
import { AIProvider } from './ai-provider';
import { AuditTrail } from './audit-trail';
import { PanelId } from '../shared/types';
import { IPC_CHANNELS } from '../shared/constants';

let ipcBridge: IPCBridge;
let supervisor: SupervisorService;
let terminalManager: TerminalManager;
let messageBus: MessageBus;
let authManager: AuthManager;
let auditTrail: AuditTrail | null = null;
let loopController: LoopController | null = null;
let heartbeatInterval: ReturnType<typeof setInterval> | null = null;

app.whenReady().then(() => {
  // ── 1. BrowserWindow ──────────────────────────────────────────
  const mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    title: 'TRIAGE',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  // ── 2. IPCBridge ──────────────────────────────────────────────
  ipcBridge = new IPCBridge(mainWindow);
  ipcBridge.setupChannels();

  // ── 3. AuthManager ────────────────────────────────────────────
  const store = new Store();
  authManager = new AuthManager(store);

  // ── 4. SupervisorService ──────────────────────────────────────
  supervisor = new SupervisorService();

  supervisor.on('status-update', (state) => {
    ipcBridge.sendToRenderer(IPC_CHANNELS.SUPERVISOR_STATUS, state);
  });

  supervisor.on('supervisor-event', (event) => {
    if (auditTrail) {
      auditTrail.logSupervisorEvent(event);
    }
  });

  supervisor.on('escalation', (data) => {
    ipcBridge.sendToRenderer(IPC_CHANNELS.SUPERVISOR_RULE_UPDATE, { type: 'escalation', ...data });
  });

  supervisor.on('rvl-wait', (data) => {
    ipcBridge.sendToRenderer(IPC_CHANNELS.SUPERVISOR_RVL, { type: 'rvl-wait', ...data });
  });

  supervisor.on('rvl-timeout-warning', (data) => {
    ipcBridge.sendToRenderer(IPC_CHANNELS.SUPERVISOR_RVL, { type: 'rvl-timeout-warning', ...data });
  });

  // ── 5. TerminalManager ────────────────────────────────────────
  terminalManager = new TerminalManager();

  terminalManager.on('terminal-output', (d: { panelId: string; data: string }) => {
    ipcBridge.sendToRenderer(IPC_CHANNELS.TERMINAL_OUTPUT, { panelId: d.panelId, data: d.data });
  });

  terminalManager.on('terminal-clear', (panelId: string) => {
    ipcBridge.sendToRenderer(IPC_CHANNELS.PANEL_CLEAR, { panelId });
  });

  // ── 6. MessageBus ─────────────────────────────────────────────
  messageBus = new MessageBus(supervisor, terminalManager);

  // ── 7. IPC-Handler ────────────────────────────────────────────

  // AUTH_LOAD_KEY → send stored config back to renderer, then validate
  ipcBridge.onFromRenderer(IPC_CHANNELS.AUTH_LOAD_KEY, () => {
    const state = authManager.getAuthState();
    const repoPath = authManager.getRepoPath();
    ipcBridge.sendToRenderer(IPC_CHANNELS.AUTH_KEY_LOADED, {
      key: state.apiKey || '',
      repoPath: repoPath || '',
      provider: state.provider || 'anthropic',
      endpoint: state.endpoint || '',
      model: state.model || '',
    });

    // Async: Key im Hintergrund validieren
    if (state.apiKey && state.provider) {
      authManager.validateProviderConfig({
        provider: state.provider,
        apiKey: state.apiKey,
        endpoint: state.endpoint ?? undefined,
        model: state.model ?? undefined,
      }).then((result) => {
        ipcBridge.sendToRenderer(IPC_CHANNELS.AUTH_KEY_LOADED, {
          key: state.apiKey,
          repoPath,
          provider: state.provider,
          endpoint: state.endpoint,
          model: state.model,
          keyValid: result.valid,
          keyError: result.error,
        });
      });
    }
  });

  // TERMINAL_INPUT → writeRaw
  ipcBridge.onFromRenderer(IPC_CHANNELS.TERMINAL_INPUT, (data: unknown) => {
    const d = data as { panelId: PanelId; data: string };
    if (d?.panelId && d?.data) {
      terminalManager.writeRaw(d.panelId, d.data);
    }
  });

  // REPO_CONNECT → Validate path, git, provider config, then connect
  ipcBridge.onFromRenderer(IPC_CHANNELS.REPO_CONNECT, async (data: unknown) => {
    const d = data as {
      provider?: 'anthropic' | 'openai' | 'custom';
      apiKey?: string;
      endpoint?: string;
      model?: string;
      path?: string;
      args?: string;
    };
    const repoPath = d?.path || d?.args || '';
    const provider = d?.provider || 'anthropic';
    const apiKey = d?.apiKey || '';

    // 1. Validate path exists
    if (!repoPath || !fs.existsSync(repoPath)) {
      ipcBridge.sendToRenderer(IPC_CHANNELS.CONNECT_RESULT, {
        success: false,
        error: 'path_not_found',
      });
      return;
    }

    // 2. Validate .git exists
    if (!fs.existsSync(path.join(repoPath, '.git'))) {
      ipcBridge.sendToRenderer(IPC_CHANNELS.CONNECT_RESULT, {
        success: false,
        error: 'no_git',
      });
      return;
    }

    // 3. Validate and store provider config
    if (apiKey) {
      const providerConfig = {
        provider,
        apiKey,
        endpoint: d?.endpoint || undefined,
        model: d?.model || undefined,
      };

      const keyResult = await authManager.validateProviderConfig(providerConfig);
      if (!keyResult.valid) {
        const isNetwork = keyResult.error?.includes('ECONNREFUSED') ||
                          keyResult.error?.includes('ENOTFOUND') ||
                          keyResult.error?.includes('nicht erreichbar');
        ipcBridge.sendToRenderer(IPC_CHANNELS.CONNECT_RESULT, {
          success: false,
          error: isNetwork ? 'network_error' : keyResult.error || 'invalid_api_key',
        });
        return;
      }
      authManager.storeProviderConfig(providerConfig);
    }

    // 4. Connect to repo
    try {
      const repoManager = new RepoManager(repoPath);
      const repoInfo = await repoManager.getRepoInfo();

      terminalManager.createTerminal('maker', repoPath);
      terminalManager.createTerminal('checker', repoPath);

      authManager.storeRepoPath(repoPath);
      auditTrail = new AuditTrail(repoPath);

      ipcBridge.sendToRenderer(IPC_CHANNELS.CONNECT_RESULT, {
        success: true,
        repoInfo,
      });
      ipcBridge.sendToRenderer(IPC_CHANNELS.REPO_STATUS, {
        path: repoPath,
        branch: repoInfo.branch,
        connected: true,
        name: repoInfo.name,
      });
    } catch (err) {
      ipcBridge.sendToRenderer(IPC_CHANNELS.CONNECT_RESULT, {
        success: false,
        error: String(err),
      });
    }
  });

  // SUPERVISOR_ACK → supervisor.emit ack:[id]
  ipcBridge.onFromRenderer(IPC_CHANNELS.SUPERVISOR_ACK, (data: unknown) => {
    const d = data as { messageId: string; hash: string };
    if (d?.messageId) {
      supervisor.emit(`ack:${d.messageId}`, d.hash);
    }
  });

  // CLR_CONFIRMED → supervisor.emit clr-confirmed:[panel]
  ipcBridge.onFromRenderer(IPC_CHANNELS.SUPERVISOR_CLR_CONFIRMED, (data: unknown) => {
    const d = data as { panelId: PanelId };
    if (d?.panelId) {
      supervisor.emit('clr-confirmed', d.panelId);
    }
  });

  // AI_SEND → User-Nachricht aus AI-Panel → Loop starten
  ipcBridge.onFromRenderer(IPC_CHANNELS.AI_SEND, (data: unknown) => {
    const msg = data as { content?: string; type?: string };
    if (!msg?.content) return;
    log.info('[TRIAGE] Step 1: User idea received:', msg.content);

    const authState = authManager.getAuthState();
    if (!authState.apiKey) {
      ipcBridge.sendToRenderer(IPC_CHANNELS.AI_RECEIVE, {
        role: 'system',
        content: 'Kein API Key gesetzt. Bitte neu verbinden.',
        type: 'system',
        timestamp: Date.now(),
      });
      return;
    }

    // Alten LoopController aufraeumen falls vorhanden
    if (loopController) {
      loopController.destroy();
    }
    if (heartbeatInterval) {
      clearInterval(heartbeatInterval);
      heartbeatInterval = null;
    }

    const aiProvider = new AIProvider({
      provider: authState.provider || 'anthropic',
      apiKey: authState.apiKey,
      endpoint: authState.endpoint ?? undefined,
      model: authState.model ?? undefined,
    });
    const conversation = new ConversationManager(aiProvider);
    loopController = new LoopController(messageBus, conversation, supervisor);

    // Heartbeat: alle 3s den aktuellen Loop-State an Renderer senden
    heartbeatInterval = setInterval(() => {
      if (!loopController) return;
      const s = loopController.getState();
      ipcBridge.sendToRenderer(IPC_CHANNELS.LOOP_HEARTBEAT, {
        loopState: s.state,
        loop: s.loop?.id ?? 0,
        step: s.step,
        timestamp: Date.now(),
      });
    }, 3000);

    // state-change → LOOP_STEP + Status-Updates im AI-Panel
    loopController.on('state-change', (change: { from: string; to: string }) => {
      const s = loopController!.getState();
      log.info(`[TRIAGE] State: ${change.from} -> ${change.to}, Step ${s.step + 1}/${s.totalSteps}`);
      ipcBridge.sendToRenderer(IPC_CHANNELS.LOOP_STEP, {
        loop: s.loop?.id ?? 0,
        step: s.step,
        maxLoops: 50,
        loopState: change.to,
      });

      // Stop heartbeat when loop ends
      const terminalStates = ['IDLE', 'COMPLETE', 'ERROR'];
      if (terminalStates.includes(change.to) && heartbeatInterval) {
        clearInterval(heartbeatInterval);
        heartbeatInterval = null;
      }

      const statusMap: Record<string, string> = {
        PLANNING: 'Plane Schritte...',
        EXECUTING: `Sende Schritt ${s.step + 1} an Maker...`,
        CHECKING: 'Checker prueft...',
        ANALYZING: 'Analysiere Ergebnis...',
      };
      const statusMsg = statusMap[change.to];
      if (statusMsg) {
        ipcBridge.sendToRenderer(IPC_CHANNELS.AI_RECEIVE, {
          role: 'system',
          content: statusMsg,
          type: 'system',
          timestamp: Date.now(),
        });
      }
    });

    // plan-ready → AI-Panel als AI_RECEIVE + Queue-Update
    loopController.on('plan-ready', (d: { steps: Array<{ title: string }> }) => {
      log.info('[TRIAGE] Step 3: AI plan ready:', d.steps.length, 'steps');
      const planText = d.steps
        .map((s, i) => `${i + 1}. ${s.title}`)
        .join('\n');
      ipcBridge.sendToRenderer(IPC_CHANNELS.AI_RECEIVE, {
        role: 'assistant',
        content: `**Plan:**\n${planText}`,
        type: 'ai_analysis',
        timestamp: Date.now(),
      });
      // Queue bar update
      ipcBridge.sendToRenderer(IPC_CHANNELS.LOOP_QUEUE_UPDATE, {
        currentStep: 0,
        totalSteps: d.steps.length,
      });
    });

    // checker-approve → Gruene Meldung im AI-Panel + Queue-Update
    loopController.on('checker-approve', (d: { stepIndex: number; totalSteps: number }) => {
      ipcBridge.sendToRenderer(IPC_CHANNELS.AI_RECEIVE, {
        role: 'system',
        content: `CHECKER APPROVE Schritt ${d.stepIndex + 1}/${d.totalSteps} \u2714`,
        type: 'checker_report',
        timestamp: Date.now(),
      });
      // Queue bar: mark current step as done
      ipcBridge.sendToRenderer(IPC_CHANNELS.LOOP_QUEUE_UPDATE, {
        currentStep: d.stepIndex + 1,
        totalSteps: d.totalSteps,
      });
    });

    // step-approved → Info fuer naechsten Schritt
    loopController.on('step-approved', (d: { completedStep: number; nextStep: number; totalSteps: number }) => {
      ipcBridge.sendToRenderer(IPC_CHANNELS.AI_RECEIVE, {
        role: 'system',
        content: `CHECKER APPROVE Schritt ${d.completedStep + 1}/${d.totalSteps} \u2714 \u2014 Starte Schritt ${d.nextStep + 1}...`,
        type: 'system',
        timestamp: Date.now(),
      });
    });

    // loop-complete → Abschluss-Meldung + Queue hide
    loopController.on('loop-complete', (report) => {
      ipcBridge.sendToRenderer(IPC_CHANNELS.LOOP_COMPLETE, report);
      ipcBridge.sendToRenderer(IPC_CHANNELS.AI_RECEIVE, {
        role: 'assistant',
        content: `CHECKER APPROVE \u2014 Loop abgeschlossen. ${report.totalSteps ?? 0} Schritte erfolgreich.`,
        type: 'checker_report',
        timestamp: Date.now(),
      });
      // Hide queue bar on completion
      ipcBridge.sendToRenderer(IPC_CHANNELS.LOOP_QUEUE_UPDATE, {
        currentStep: 0,
        totalSteps: 0,
      });
    });

    // error → Fehlermeldung im AI-Panel
    loopController.on('error', (error) => {
      ipcBridge.sendToRenderer(IPC_CHANNELS.AI_RECEIVE, {
        role: 'system',
        content: `Fehler: ${error.details || error.type || String(error)}`,
        type: 'supervisor_alert',
        timestamp: Date.now(),
      });
    });

    // r6-correction → Info im AI-Panel
    loopController.on('r6-correction', (d: { retryCount: number }) => {
      ipcBridge.sendToRenderer(IPC_CHANNELS.AI_RECEIVE, {
        role: 'system',
        content: `R6: Checker FAIL \u2014 Korrektur-Versuch ${d.retryCount}`,
        type: 'supervisor_alert',
        timestamp: Date.now(),
      });
    });

    // r6-escalation → Max retries for checker correction exceeded
    loopController.on('r6-escalation', (d: { stepIndex: number; retries: number; reason: string }) => {
      ipcBridge.sendToRenderer(IPC_CHANNELS.AI_RECEIVE, {
        role: 'system',
        content: `R6 ESKALATION: Schritt ${d.stepIndex + 1} \u2014 ${d.reason}`,
        type: 'supervisor_alert',
        timestamp: Date.now(),
      });
    });

    // max-retries-exceeded → Step failed after all retries
    loopController.on('max-retries-exceeded', (d: { stepIndex: number; retries: number }) => {
      ipcBridge.sendToRenderer(IPC_CHANNELS.AI_RECEIVE, {
        role: 'system',
        content: `FEHLER: Schritt ${d.stepIndex + 1} nach ${d.retries} Versuchen gescheitert.`,
        type: 'supervisor_alert',
        timestamp: Date.now(),
      });
    });

    // step-failure → Individual step failure (retrying)
    loopController.on('step-failure', (d: { stepIndex: number; type: string; details: string; retryCount: number }) => {
      log.warn(`[TRIAGE] Step failure: ${d.type} - ${d.details} (retry ${d.retryCount})`);
      ipcBridge.sendToRenderer(IPC_CHANNELS.AI_RECEIVE, {
        role: 'system',
        content: `Schritt ${d.stepIndex + 1}: ${d.type} \u2014 Retry ${d.retryCount}`,
        type: 'system',
        timestamp: Date.now(),
      });
    });

    // checking-timeout → Watchdog fired, checker phase hung
    loopController.on('checking-timeout', (d: { stepIndex: number; pendingCommands: number }) => {
      ipcBridge.sendToRenderer(IPC_CHANNELS.AI_RECEIVE, {
        role: 'system',
        content: `WARNUNG: Checker-Phase f\u00FCr Schritt ${d.stepIndex + 1} hing (${d.pendingCommands} Commands ausstehend). Erzwinge Weitergang.`,
        type: 'supervisor_alert',
        timestamp: Date.now(),
      });
    });

    loopController.startLoop(msg.content).catch((err) => {
      ipcBridge.sendToRenderer(IPC_CHANNELS.AI_RECEIVE, {
        role: 'system',
        content: `Loop-Fehler: ${err instanceof Error ? err.message : String(err)}`,
        type: 'supervisor_alert',
        timestamp: Date.now(),
      });
    });
  });

  // LOOP_PAUSE / LOOP_RESUME / LOOP_ABORT
  ipcBridge.onFromRenderer(IPC_CHANNELS.LOOP_PAUSE, () => {
    if (loopController) {
      log.info('[TRIAGE] Loop paused by user');
      loopController.pause();
    }
  });
  ipcBridge.onFromRenderer(IPC_CHANNELS.LOOP_RESUME, () => {
    if (loopController) {
      log.info('[TRIAGE] Loop resumed by user');
      loopController.resume();
    }
  });
  ipcBridge.onFromRenderer(IPC_CHANNELS.LOOP_ABORT, () => {
    if (loopController) {
      log.info('[TRIAGE] Loop aborted by user');
      loopController.abort();
    }
  });

  // LOOP_STOP → Full stop: abort loop, kill terminals, clear queues, reset UI
  ipcBridge.onFromRenderer(IPC_CHANNELS.LOOP_STOP, () => {
    log.info('[TRIAGE] STOP: User pressed stop button');

    // 0. Stop heartbeat
    if (heartbeatInterval) {
      clearInterval(heartbeatInterval);
      heartbeatInterval = null;
    }

    // 1. Abort loop
    if (loopController) {
      loopController.abort();
    }

    // 2. Kill running processes in both terminals
    try { terminalManager.killProcess('maker'); } catch { /* no terminal */ }
    try { terminalManager.killProcess('checker'); } catch { /* no terminal */ }

    // 3. Reset all panel statuses to IDLE
    supervisor.setPanelStatus('ai', 'IDLE');
    supervisor.setPanelStatus('maker', 'IDLE');
    supervisor.setPanelStatus('checker', 'IDLE');

    // 4. Deactivate R6 if active
    supervisor.deactivateR6();

    // 5. Notify renderer
    ipcBridge.sendToRenderer(IPC_CHANNELS.AI_RECEIVE, {
      role: 'system',
      content: 'Loop gestoppt durch User',
      type: 'supervisor_alert',
      timestamp: Date.now(),
    });

    // 6. Reset loop counter display
    ipcBridge.sendToRenderer(IPC_CHANNELS.LOOP_STEP, {
      loop: 0,
      step: 0,
      maxLoops: 50,
    });

    // 7. Broadcast abort to all renderers
    ipcBridge.sendToRenderer(IPC_CHANNELS.LOOP_ABORT, {});
  });

  // OPEN_LOGS → Open log file directory in Finder
  ipcBridge.onFromRenderer(IPC_CHANNELS.OPEN_LOGS, () => {
    const logPath = log.transports.file.getFile().path;
    const logDir = path.dirname(logPath);
    log.info('[TRIAGE] Opening logs directory:', logDir);
    shell.openPath(logDir);
  });

  // ── 8. healthCheck starten ────────────────────────────────────
  authManager.startHealthCheck((status) => {
    ipcBridge.sendToRenderer(IPC_CHANNELS.PANEL_STATUS_UPDATE, status);
  });
});

// ── CLEANUP ───────────────────────────────────────────────────────
app.on('window-all-closed', () => {
  terminalManager?.destroyAll();
  authManager?.stopHealthCheck();
  if (auditTrail) {
    auditTrail.close();
  }
  app.quit();
});
