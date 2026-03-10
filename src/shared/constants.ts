export const IPC_CHANNELS = {
  // Supervisor
  SUPERVISOR_CHECK: 'supervisor:check',
  SUPERVISOR_ACK: 'supervisor:ack',
  SUPERVISOR_CLEAR: 'supervisor:clear',
  SUPERVISOR_CLR_CONFIRMED: 'supervisor:clr-confirmed',
  SUPERVISOR_RVL: 'supervisor:rvl',
  SUPERVISOR_RULE_UPDATE: 'supervisor:rule-update',
  SUPERVISOR_STATUS: 'supervisor:status',

  // Panel
  PANEL_SEND: 'panel:send',
  PANEL_RECEIVE: 'panel:receive',
  PANEL_CLEAR: 'panel:clear',
  PANEL_STATUS_UPDATE: 'panel:status-update',

  // Terminal
  TERMINAL_INPUT: 'terminal:input',
  TERMINAL_OUTPUT: 'terminal:output',
  TERMINAL_RESIZE: 'terminal:resize',

  // AI
  AI_SEND: 'ai:send',
  AI_RECEIVE: 'ai:receive',
  AI_STREAM: 'ai:stream',

  // Loop
  LOOP_START: 'loop:start',
  LOOP_STEP: 'loop:step',
  LOOP_PAUSE: 'loop:pause',
  LOOP_RESUME: 'loop:resume',
  LOOP_ABORT: 'loop:abort',
  LOOP_COMPLETE: 'loop:complete',
  LOOP_STOP: 'loop:stop',
  LOOP_QUEUE_UPDATE: 'loop:queue-update',
  LOOP_HEARTBEAT: 'loop:heartbeat',
  OPEN_LOGS: 'app:open-logs',

  // R4
  R4_CLEAR: 'supervisor:r4-clear',
  R4_CLEARED: 'supervisor:r4-cleared',

  // R6
  R6_ACTIVATED: 'supervisor:r6-activated',
  R6_DEACTIVATED: 'supervisor:r6-deactivated',
  KILL_PANEL: 'panel:kill',

  // Repo
  REPO_CONNECT: 'repo:connect',
  REPO_DISCONNECT: 'repo:disconnect',
  REPO_STATUS: 'repo:status',
  CONNECT_RESULT: 'repo:connect-result',

  // Auth
  AUTH_SET_KEY: 'auth:set-key',
  AUTH_LOAD_KEY: 'auth:load-key',
  AUTH_KEY_LOADED: 'auth:key-loaded',
} as const;

export const TIMEOUTS = {
  ACK: 5000,
  CLR: 3000,
  COMMAND: 120000,
  AI_PROVIDER: 300000,
  HEALTH_CHECK: 30000,
  RVL_WARNING: 60000,
  R4_CLEAR: 5000,
  STEP_DELAY: 2000,
} as const;

export const LIMITS = {
  MAX_LOOPS: 50,
  MAX_RETRIES_PER_STEP: 3,
  MAX_ACK_RETRIES: 3,
  MAX_PAYLOAD_LENGTH: 10000,
  BACKOFF_BASE: 1000,
  TOKEN_LIMIT: 80000,
  MAX_SPLIT_DEPTH: 3,
} as const;

export const TERMINAL_MARKER = '___TRIAGE_DONE_';
export const MARKER_REGEX = /___TRIAGE_DONE_(\d+)___/;

export const CHECKER_WHITELIST = [
  'cat', 'ls', 'find', 'grep', 'rg', 'wc', 'diff',
  'git status', 'git log', 'git diff', 'git show',
  'head', 'tail', 'stat', 'file', 'md5sum', 'sha256sum',
  'jq', 'tree', 'test', 'echo', 'node --check', 'ast-grep',
] as const;

export const CHECKER_BLACKLIST = [
  'rm', 'mv', 'cp', 'mkdir', 'touch', 'chmod', 'chown',
  'npm', 'npx', 'node', 'claude', 'curl', 'wget',
  'pip', 'apt', 'brew', 'yarn', 'pnpm',
  'sudo', 'su', 'kill', 'pkill',
] as const;
