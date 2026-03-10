import * as https from 'https';
import { ConversationMessage } from '../shared/types';

interface ContentBlock {
  type: string;
  text?: string;
}

export interface ClaudeResponse {
  response: string;
  parsed: Record<string, unknown> | null;
  usage: { input_tokens: number; output_tokens: number };
}

export class ClaudeAPI {
  private apiKey: string;
  private model: string = 'claude-sonnet-4-20250514';

  constructor(apiKey: string) {
    this.apiKey = apiKey;
  }

  // ── System Prompt ───────────────────────────────────────────────────
  private buildSystemPrompt(): string {
    return `Du bist der Orchestrator eines Maker-Checker-Systems namens TRIAGE.
Du erhältst Verifikations-Reports von einem deterministischen Checker.
Über dir sitzt eine Aufsichtsbehörde (Supervisor) die drei Regeln durchsetzt:
1. ACK: Jede Datenübertragung muss bestätigt werden
2. CLR: Context wird vor jeder neuen Injection gelöscht
3. RvL: Rechts vor Links — der Checker hat Vorfahrt, Links wartet immer
Analysiere Checker-Reports. Generiere den nächsten Maker-Prompt.
Antworte IMMER in JSON:
{ "analysis": "", "status": "PASS|FAIL|PARTIAL", "nextAction": "NEXT_STEP|CORRECTION|COMPLETE|ABORT", "makerPrompt": "", "checkerHints": [], "reasoning": "" }`;
  }

  // ── 1. sendMessage ──────────────────────────────────────────────────
  async sendMessage(
    conversationHistory: ConversationMessage[],
    newMessage: string,
    type: ConversationMessage['type'],
  ): Promise<ClaudeResponse> {
    const messages = this.buildMessages(conversationHistory, newMessage, type);
    const body = JSON.stringify({
      model: this.model,
      max_tokens: 4096,
      system: this.buildSystemPrompt(),
      messages,
    });

    const raw = await this.postRequest(body);
    const data = JSON.parse(raw);

    const text =
      (data.content as ContentBlock[] | undefined)
        ?.filter((block: ContentBlock) => block.type === 'text')
        .map((block: ContentBlock) => block.text ?? '')
        .join('') ?? '';

    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      // Response was not valid JSON
    }

    return {
      response: text,
      parsed,
      usage: data.usage ?? { input_tokens: 0, output_tokens: 0 },
    };
  }

  // ── 2. sendMessageStream ───────────────────────────────────────────
  async sendMessageStream(
    conversationHistory: ConversationMessage[],
    newMessage: string,
    onChunk: (text: string) => void,
  ): Promise<string> {
    const messages = this.buildMessages(conversationHistory, newMessage, 'checker_report');
    const body = JSON.stringify({
      model: this.model,
      max_tokens: 4096,
      system: this.buildSystemPrompt(),
      messages,
      stream: true,
    });

    return new Promise<string>((resolve, reject) => {
      const req = https.request(
        {
          hostname: 'api.anthropic.com',
          path: '/v1/messages',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': this.apiKey,
            'anthropic-version': '2023-06-01',
          },
        },
        (res) => {
          if (res.statusCode && res.statusCode >= 400) {
            let errBody = '';
            res.on('data', (chunk) => (errBody += chunk));
            res.on('end', () => reject(new Error(`Claude API error ${res.statusCode}: ${errBody}`)));
            return;
          }

          let fullResponse = '';
          let buffer = '';

          res.on('data', (chunk: Buffer) => {
            buffer += chunk.toString();
            const lines = buffer.split('\n');
            buffer = lines.pop() ?? '';

            for (const line of lines) {
              if (!line.startsWith('data: ')) continue;
              const json = line.slice(6).trim();
              if (json === '[DONE]') continue;

              try {
                const data = JSON.parse(json);
                if (data.type === 'content_block_delta' && data.delta?.text) {
                  fullResponse += data.delta.text;
                  onChunk(data.delta.text);
                }
              } catch {
                // Skip malformed SSE chunks
              }
            }
          });

          res.on('end', () => resolve(fullResponse));
          res.on('error', reject);
        },
      );

      req.on('error', reject);
      req.write(body);
      req.end();
    });
  }

  // ── 3. updateApiKey ────────────────────────────────────────────────
  updateApiKey(key: string): void {
    this.apiKey = key;
  }

  // ── Private helpers ────────────────────────────────────────────────
  private buildMessages(
    history: ConversationMessage[],
    newMessage: string,
    type: ConversationMessage['type'],
  ): Array<{ role: 'user' | 'assistant'; content: string }> {
    const messages: Array<{ role: 'user' | 'assistant'; content: string }> = [];

    for (const msg of history) {
      if (msg.role === 'system') continue;
      messages.push({
        role: msg.role === 'user' ? 'user' : 'assistant',
        content: msg.content,
      });
    }

    messages.push({
      role: type === 'ai_analysis' ? 'assistant' : 'user',
      content: newMessage,
    });

    return messages;
  }

  private postRequest(body: string): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const req = https.request(
        {
          hostname: 'api.anthropic.com',
          path: '/v1/messages',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': this.apiKey,
            'anthropic-version': '2023-06-01',
          },
        },
        (res) => {
          let data = '';
          res.on('data', (chunk) => (data += chunk));
          res.on('end', () => {
            if (res.statusCode && res.statusCode >= 400) {
              reject(new Error(`Claude API error ${res.statusCode}: ${data}`));
            } else {
              resolve(data);
            }
          });
          res.on('error', reject);
        },
      );

      req.on('error', reject);
      req.write(body);
      req.end();
    });
  }
}
