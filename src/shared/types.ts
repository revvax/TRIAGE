export type PanelId = 'ai' | 'maker' | 'checker';
export type PanelStatus = 'IDLE' | 'WORKING' | 'WAITING' | 'BLOCKED';
export type RuleStatus = 'OK' | 'FAIL' | 'PENDING';
export type MessageType = 'prompt' | 'result' | 'verification' | 'report' | 'error' | 'continuation' | 'correction';
export type LoopState = 'IDLE' | 'PLANNING' | 'EXECUTING' | 'CHECKING' | 'ANALYZING' | 'COMPLETE' | 'ERROR' | 'PAUSED';

export interface BusMessage {
  id: string;
  source: PanelId;
  target: PanelId;
  payload: string;
  payloadHash: string;
  type: MessageType;
  timestamp: number;
  supervisorMeta: {
    ackReceived: boolean;
    clrConfirmed: boolean;
    rvlWaited: boolean;
    retryCount: number;
    queuePosition?: number;
  };
}

export interface SupervisorState {
  rules: { ack: RuleStatus; clr: RuleStatus; rvl: RuleStatus };
  panelStatus: Record<PanelId, PanelStatus>;
  queues: Record<PanelId, number>;
  currentLoop: number;
  currentStep: number;
  maxLoops: number;
}

export interface VerificationReport {
  loopStep: number;
  status: 'PASS' | 'FAIL' | 'PARTIAL';
  checks: Array<{
    name: string;
    command: string;
    expected: unknown;
    actual: unknown;
    pass: boolean;
  }>;
  summary: string;
  discrepancies: string[];
  supervisorNotes: string;
}

export interface MakerOutput {
  files_changed: string[];
  files_created: string[];
  commands_run: string[];
  errors: string[];
  summary: string;
  exitCode: number;
  rawOutput: string;
}

export interface CheckerOutput {
  command: string;
  stdout: string;
  exitCode: number;
  pass: boolean;
}

export interface SupervisorEvent {
  id?: number;
  loop_number: number;
  step_number: number;
  rule: 'ACK' | 'CLR' | 'RvL' | 'R4' | 'R5' | 'R6';
  event: 'OK' | 'FAIL' | 'RETRY' | 'TIMEOUT' | 'QUEUE' | 'SPLIT';
  source_panel: PanelId;
  target_panel: PanelId;
  details: string;
  timestamp: string;
}

export interface ConversationMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
  type: 'user_idea' | 'maker_prompt' | 'checker_report' | 'ai_analysis' | 'supervisor_alert' | 'system';
  timestamp: number;
  loopStep?: number;
}
