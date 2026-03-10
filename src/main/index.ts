import { app, BrowserWindow } from 'electron';
import * as path from 'path';
import Store from 'electron-store';
import { IPCBridge } from './ipc-bridge';
import { SupervisorService } from './supervisor';
import { TerminalManager } from './terminal-manager';
import { MessageBus } from './message-bus';
import { AuthManager } from './auth-manager';
import { RepoManager } from './repo-manager';
import { LoopController } from './loop-controller';
import { ConversationManager } from './conversation-manager';
import { ClaudeAPI } from './claude-api';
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

  terminalManager.on('terminal-output', (panelId: string, data: string) => {
    ipcBridge.sendToRenderer(IPC_CHANNELS.TERMINAL_OUTPUT, panelId, data);
  });

  terminalManager.on('terminal-clear', (panelId: string) => {
    ipcBridge.sendToRenderer(IPC_CHANNELS.PANEL_CLEAR, panelId);
  });

  // ── 6. MessageBus ─────────────────────────────────────────────
  messageBus = new MessageBus(supervisor, terminalManager);

  // ── 7. IPC-Handler ────────────────────────────────────────────

  // TERMINAL_INPUT → writeRaw
  ipcBridge.onFromRenderer(IPC_CHANNELS.TERMINAL_INPUT, (panelId: unknown, data: unknown) => {
    terminalManager.writeRaw(panelId as PanelId, data as string);
  });

  // REPO_CONNECT → RepoManager + createTerminals + AuditTrail
  ipcBridge.onFromRenderer(IPC_CHANNELS.REPO_CONNECT, async (repoPath: unknown) => {
    const rp = repoPath as string;
    const repoManager = new RepoManager(rp);
    const repoInfo = await repoManager.getRepoInfo();
    ipcBridge.sendToRenderer(IPC_CHANNELS.REPO_STATUS, repoInfo);

    terminalManager.createTerminal('maker', rp);
    terminalManager.createTerminal('checker', rp);

    auditTrail = new AuditTrail(rp);
  });

  // SUPERVISOR_ACK → supervisor.emit ack:[id]
  ipcBridge.onFromRenderer(IPC_CHANNELS.SUPERVISOR_ACK, (msgId: unknown) => {
    supervisor.emit(`ack:${msgId}`);
  });

  // CLR_CONFIRMED → supervisor.emit clr-confirmed:[panel]
  ipcBridge.onFromRenderer(IPC_CHANNELS.SUPERVISOR_CLR_CONFIRMED, (panel: unknown) => {
    supervisor.emit(`clr-confirmed:${panel}`);
  });

  // LOOP_START → ClaudeAPI + ConversationManager + LoopController + startLoop
  ipcBridge.onFromRenderer(IPC_CHANNELS.LOOP_START, async (idea: unknown, apiKey: unknown) => {
    const claudeApi = new ClaudeAPI(apiKey as string);
    const conversation = new ConversationManager(claudeApi);
    loopController = new LoopController(messageBus, conversation, supervisor);

    loopController.on('state-change', (state) => {
      ipcBridge.sendToRenderer(IPC_CHANNELS.LOOP_STEP, state);
    });

    loopController.on('loop-complete', (report) => {
      ipcBridge.sendToRenderer(IPC_CHANNELS.LOOP_COMPLETE, report);
    });

    loopController.on('error', (error) => {
      ipcBridge.sendToRenderer(IPC_CHANNELS.LOOP_COMPLETE, { error });
    });

    await loopController.startLoop(idea as string);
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
