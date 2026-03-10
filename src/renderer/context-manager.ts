import { IPC_CHANNELS } from '../shared/constants';
import type { PanelId } from '../shared/types';
import * as ipc from './ipc-client';

interface Terminal {
  clear(): void;
}

let conversationRoundComplete = false;
const buffers = new Map<string, string>();

export function clearTerminalContext(terminal: Terminal, panelId: string): void {
  terminal.clear();
  buffers.set(panelId, '');
}

export function clearAIContext(): void {
  conversationRoundComplete = true;
}

export function isAIContextCleared(): boolean {
  return conversationRoundComplete;
}

export function resetAIContext(): void {
  conversationRoundComplete = false;
}

export function confirmClear(panelId: PanelId): void {
  ipc.send(IPC_CHANNELS.SUPERVISOR_CLR_CONFIRMED, { panelId });
}

export function isBufferEmpty(panelId: string): boolean {
  const buffer = buffers.get(panelId);
  return !buffer || buffer.length === 0;
}

export function appendToBuffer(panelId: string, data: string): void {
  const existing = buffers.get(panelId) ?? '';
  buffers.set(panelId, existing + data);
}

export function getBuffer(panelId: string): string {
  return buffers.get(panelId) ?? '';
}
