import { IPC_CHANNELS } from '../shared/constants';
import * as ipc from './ipc-client';

interface IncomingMessage {
  id: string;
  payload: string;
  payloadHash: string;
}

async function computeSHA256(text: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(text);
  const hashBuffer = await window.crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}

export class AckResponder {
  constructor() {
    this.registerListeners();
  }

  private registerListeners(): void {
    ipc.on(IPC_CHANNELS.PANEL_RECEIVE, (...args: unknown[]) => {
      const msg = args[0] as IncomingMessage;
      if (msg && msg.id && msg.payload !== undefined) {
        this.onMessageReceived(msg);
      }
    });
  }

  private async onMessageReceived(msg: IncomingMessage): Promise<void> {
    const computedHash = await computeSHA256(msg.payload);
    const hashMatch = computedHash === msg.payloadHash;

    ipc.send(IPC_CHANNELS.SUPERVISOR_ACK, {
      messageId: msg.id,
      hash: computedHash,
    });

    console.log(`ACK sent for ${msg.id}, hash match: ${hashMatch}`);
  }
}
