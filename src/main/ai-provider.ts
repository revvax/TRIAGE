import * as https from 'https';
import log from 'electron-log';
import { ConversationMessage } from '../shared/types';

interface ContentBlock {
  type: string;
  text?: string;
}

export interface AIResponse {
  response: string;
  parsed: Record<string, unknown> | null;
  usage: { input_tokens: number; output_tokens: number };
}

export interface AIProviderConfig {
  provider: 'anthropic' | 'openai' | 'custom';
  apiKey: string;
  endpoint?: string;
  model?: string;
}

export class AIProvider {
  private config: AIProviderConfig;
  private systemPrompt: string;

  constructor(config: AIProviderConfig) {
    this.config = config;
    this.systemPrompt = this.buildSystemPrompt();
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
WICHTIG: Das makerPrompt Feld muss NUR ausfuehrbare Shell-Befehle enthalten.
Keine natuerliche Sprache, keine Erklaerungen. Nur Befehle die bash/zsh direkt ausfuehren kann.
Beispiel: Statt "Erstelle eine Datei" schreibe "cat > datei.ts << 'EOF'\n...\nEOF"
Verkette mehrere Befehle mit && wenn noetig.
Antworte IMMER in JSON:
{ "analysis": "", "status": "PASS|FAIL|PARTIAL", "nextAction": "NEXT_STEP|CORRECTION|COMPLETE|ABORT", "makerPrompt": "", "checkerHints": [], "reasoning": "" }`;
  }

  // ── Default models per provider ─────────────────────────────────────
  private getModel(): string {
    if (this.config.model) return this.config.model;
    switch (this.config.provider) {
      case 'anthropic': return 'claude-sonnet-4-20250514';
      case 'openai': return 'gpt-4o';
      case 'custom': return 'default';
    }
  }

  // ── 1. sendMessage ──────────────────────────────────────────────────
  async sendMessage(
    conversationHistory: ConversationMessage[],
    newMessage: string,
    type: ConversationMessage['type'],
    systemPromptOverride?: string,
  ): Promise<AIResponse> {
    const systemPrompt = systemPromptOverride ?? this.systemPrompt;

    switch (this.config.provider) {
      case 'anthropic':
        return this.sendAnthropic(conversationHistory, newMessage, type, systemPrompt);
      case 'openai':
        return this.sendOpenAI(conversationHistory, newMessage, type, systemPrompt);
      case 'custom':
        return this.sendCustom(conversationHistory, newMessage, type, systemPrompt);
    }
  }

  // ── 2. sendMessageStream ───────────────────────────────────────────
  async sendMessageStream(
    conversationHistory: ConversationMessage[],
    newMessage: string,
    onChunk: (text: string) => void,
  ): Promise<string> {
    switch (this.config.provider) {
      case 'anthropic':
        return this.streamAnthropic(conversationHistory, newMessage, onChunk);
      case 'openai':
        return this.streamOpenAI(conversationHistory, newMessage, onChunk);
      case 'custom':
        return this.streamCustom(conversationHistory, newMessage, onChunk);
    }
  }

  // ── 3. validateKey ─────────────────────────────────────────────────
  async validateKey(): Promise<{ valid: boolean; error?: string }> {
    switch (this.config.provider) {
      case 'anthropic':
        return this.validateAnthropic();
      case 'openai':
        return this.validateOpenAI();
      case 'custom':
        return this.validateCustom();
    }
  }

  // ── 4. updateApiKey ────────────────────────────────────────────────
  updateApiKey(key: string): void {
    this.config.apiKey = key;
  }

  // ── 5. getConfig ───────────────────────────────────────────────────
  getConfig(): AIProviderConfig {
    return { ...this.config };
  }

  // ══════════════════════════════════════════════════════════════════
  // ANTHROPIC
  // ══════════════════════════════════════════════════════════════════

  private async sendAnthropic(
    history: ConversationMessage[],
    newMessage: string,
    type: ConversationMessage['type'],
    systemPrompt: string,
  ): Promise<AIResponse> {
    const messages = this.buildAnthropicMessages(history, newMessage, type);
    const body = JSON.stringify({
      model: this.getModel(),
      max_tokens: 16384,
      system: systemPrompt,
      messages,
    });

    const raw = await this.httpsPost('api.anthropic.com', '/v1/messages', body, {
      'Content-Type': 'application/json',
      'x-api-key': this.config.apiKey,
      'anthropic-version': '2023-06-01',
    });

    const data = JSON.parse(raw);
    const text = (data.content as ContentBlock[] | undefined)
      ?.filter((block: ContentBlock) => block.type === 'text')
      .map((block: ContentBlock) => block.text ?? '')
      .join('') ?? '';

    const usage = data.usage ?? { input_tokens: 0, output_tokens: 0 };
    log.info(`[API] Tokens: in=${usage.input_tokens} out=${usage.output_tokens}`);

    return { response: text, parsed: this.tryParseJSON(text), usage };
  }

  private async streamAnthropic(
    history: ConversationMessage[],
    newMessage: string,
    onChunk: (text: string) => void,
  ): Promise<string> {
    const messages = this.buildAnthropicMessages(history, newMessage, 'checker_report');
    const body = JSON.stringify({
      model: this.getModel(),
      max_tokens: 4096,
      system: this.systemPrompt,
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
            'x-api-key': this.config.apiKey,
            'anthropic-version': '2023-06-01',
          },
        },
        (res) => {
          if (res.statusCode && res.statusCode >= 400) {
            let errBody = '';
            res.on('data', (chunk) => (errBody += chunk));
            res.on('end', () => reject(new Error(`API error ${res.statusCode}: ${errBody}`)));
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

  private async validateAnthropic(): Promise<{ valid: boolean; error?: string }> {
    try {
      const body = JSON.stringify({
        model: this.getModel(),
        max_tokens: 1,
        messages: [{ role: 'user', content: 'ping' }],
      });

      const raw = await this.httpsPost('api.anthropic.com', '/v1/messages', body, {
        'Content-Type': 'application/json',
        'x-api-key': this.config.apiKey,
        'anthropic-version': '2023-06-01',
      });

      JSON.parse(raw); // Ensure valid response
      return { valid: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('401') || msg.includes('403')) {
        return { valid: false, error: 'API Key ungueltig' };
      }
      if (msg.includes('429')) {
        return { valid: false, error: 'Rate Limit erreicht' };
      }
      return { valid: false, error: msg };
    }
  }

  private buildAnthropicMessages(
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

  // ══════════════════════════════════════════════════════════════════
  // OPENAI
  // ══════════════════════════════════════════════════════════════════

  private async sendOpenAI(
    history: ConversationMessage[],
    newMessage: string,
    type: ConversationMessage['type'],
    systemPrompt: string,
  ): Promise<AIResponse> {
    const messages = this.buildOpenAIMessages(history, newMessage, type, systemPrompt);
    const body = JSON.stringify({
      model: this.getModel(),
      max_tokens: 16384,
      messages,
    });

    const raw = await this.httpsPost('api.openai.com', '/v1/chat/completions', body, {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${this.config.apiKey}`,
    });

    const data = JSON.parse(raw);
    const text = data.choices?.[0]?.message?.content ?? '';
    const usage = data.usage
      ? { input_tokens: data.usage.prompt_tokens ?? 0, output_tokens: data.usage.completion_tokens ?? 0 }
      : { input_tokens: 0, output_tokens: 0 };

    log.info(`[API] Tokens: in=${usage.input_tokens} out=${usage.output_tokens}`);

    return { response: text, parsed: this.tryParseJSON(text), usage };
  }

  private async streamOpenAI(
    history: ConversationMessage[],
    newMessage: string,
    onChunk: (text: string) => void,
  ): Promise<string> {
    const messages = this.buildOpenAIMessages(history, newMessage, 'checker_report', this.systemPrompt);
    const body = JSON.stringify({
      model: this.getModel(),
      max_tokens: 4096,
      messages,
      stream: true,
    });

    return new Promise<string>((resolve, reject) => {
      const req = https.request(
        {
          hostname: 'api.openai.com',
          path: '/v1/chat/completions',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${this.config.apiKey}`,
          },
        },
        (res) => {
          if (res.statusCode && res.statusCode >= 400) {
            let errBody = '';
            res.on('data', (chunk) => (errBody += chunk));
            res.on('end', () => reject(new Error(`API error ${res.statusCode}: ${errBody}`)));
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
                const delta = data.choices?.[0]?.delta?.content;
                if (delta) {
                  fullResponse += delta;
                  onChunk(delta);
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

  private async validateOpenAI(): Promise<{ valid: boolean; error?: string }> {
    try {
      const body = JSON.stringify({
        model: this.getModel(),
        max_tokens: 1,
        messages: [{ role: 'user', content: 'ping' }],
      });

      const raw = await this.httpsPost('api.openai.com', '/v1/chat/completions', body, {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${this.config.apiKey}`,
      });

      JSON.parse(raw);
      return { valid: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('401') || msg.includes('403')) {
        return { valid: false, error: 'API Key ungueltig' };
      }
      if (msg.includes('429')) {
        return { valid: false, error: 'Insufficient quota' };
      }
      return { valid: false, error: msg };
    }
  }

  private buildOpenAIMessages(
    history: ConversationMessage[],
    newMessage: string,
    type: ConversationMessage['type'],
    systemPrompt: string,
  ): Array<{ role: 'system' | 'user' | 'assistant'; content: string }> {
    const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
      { role: 'system', content: systemPrompt },
    ];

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

  // ══════════════════════════════════════════════════════════════════
  // CUSTOM (OpenAI-compatible API)
  // ══════════════════════════════════════════════════════════════════

  private async sendCustom(
    history: ConversationMessage[],
    newMessage: string,
    type: ConversationMessage['type'],
    systemPrompt: string,
  ): Promise<AIResponse> {
    const { hostname, pathname } = this.parseEndpoint();
    const messages = this.buildOpenAIMessages(history, newMessage, type, systemPrompt);
    const body = JSON.stringify({
      model: this.getModel(),
      max_tokens: 16384,
      messages,
    });

    const raw = await this.httpsPost(hostname, pathname, body, {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${this.config.apiKey}`,
    });

    const data = JSON.parse(raw);
    const text = data.choices?.[0]?.message?.content ?? '';
    const usage = data.usage
      ? { input_tokens: data.usage.prompt_tokens ?? 0, output_tokens: data.usage.completion_tokens ?? 0 }
      : { input_tokens: 0, output_tokens: 0 };

    log.info(`[API] Tokens: in=${usage.input_tokens} out=${usage.output_tokens}`);

    return { response: text, parsed: this.tryParseJSON(text), usage };
  }

  private async streamCustom(
    history: ConversationMessage[],
    newMessage: string,
    onChunk: (text: string) => void,
  ): Promise<string> {
    const { hostname, pathname, port } = this.parseEndpoint();
    const messages = this.buildOpenAIMessages(history, newMessage, 'checker_report', this.systemPrompt);
    const body = JSON.stringify({
      model: this.getModel(),
      max_tokens: 4096,
      messages,
      stream: true,
    });

    const useHttp = this.config.endpoint?.startsWith('http://');

    return new Promise<string>((resolve, reject) => {
      const httpModule = useHttp ? require('http') : https;
      const req = httpModule.request(
        {
          hostname,
          port: port || (useHttp ? 80 : 443),
          path: pathname,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${this.config.apiKey}`,
          },
        },
        (res: { statusCode?: number; on: (event: string, cb: (...args: unknown[]) => void) => void }) => {
          if (res.statusCode && res.statusCode >= 400) {
            let errBody = '';
            res.on('data', (chunk: unknown) => (errBody += chunk));
            res.on('end', () => reject(new Error(`API error ${res.statusCode}: ${errBody}`)));
            return;
          }

          let fullResponse = '';
          let buffer = '';

          res.on('data', (chunk: unknown) => {
            buffer += String(chunk);
            const lines = buffer.split('\n');
            buffer = lines.pop() ?? '';

            for (const line of lines) {
              if (!line.startsWith('data: ')) continue;
              const json = line.slice(6).trim();
              if (json === '[DONE]') continue;

              try {
                const data = JSON.parse(json);
                const delta = data.choices?.[0]?.delta?.content;
                if (delta) {
                  fullResponse += delta;
                  onChunk(delta);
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

  private async validateCustom(): Promise<{ valid: boolean; error?: string }> {
    try {
      const { hostname, pathname } = this.parseEndpoint();
      const body = JSON.stringify({
        model: this.getModel(),
        max_tokens: 1,
        messages: [{ role: 'user', content: 'ping' }],
      });

      const raw = await this.httpsPost(hostname, pathname, body, {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${this.config.apiKey}`,
      });

      JSON.parse(raw);
      return { valid: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('ECONNREFUSED') || msg.includes('ENOTFOUND')) {
        return { valid: false, error: 'Endpoint nicht erreichbar' };
      }
      return { valid: false, error: msg };
    }
  }

  private parseEndpoint(): { hostname: string; pathname: string; port?: number } {
    const endpoint = this.config.endpoint ?? 'https://api.openai.com/v1/chat/completions';
    const url = new URL(endpoint);
    return {
      hostname: url.hostname,
      pathname: url.pathname,
      port: url.port ? parseInt(url.port, 10) : undefined,
    };
  }

  // ══════════════════════════════════════════════════════════════════
  // SHARED HELPERS
  // ══════════════════════════════════════════════════════════════════

  private tryParseJSON(text: string): Record<string, unknown> | null {
    const stripped = text.replace(/^```(?:json)?\s*\n?/i, '').replace(/\n?```\s*$/i, '').trim();

    try {
      return JSON.parse(stripped);
    } catch {
      const jsonMatch = stripped.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        try {
          return JSON.parse(jsonMatch[0]);
        } catch {
          return null;
        }
      }
      return null;
    }
  }

  private httpsPost(
    hostname: string,
    path: string,
    body: string,
    headers: Record<string, string>,
  ): Promise<string> {
    const useHttp = this.config.endpoint?.startsWith('http://');

    return new Promise<string>((resolve, reject) => {
      const httpModule = useHttp ? require('http') : https;
      const defaultPort = useHttp ? 80 : 443;

      const req = httpModule.request(
        {
          hostname,
          port: defaultPort,
          path,
          method: 'POST',
          headers,
        },
        (res: { statusCode?: number; on: (event: string, cb: (...args: unknown[]) => void) => void }) => {
          let data = '';
          res.on('data', (chunk: unknown) => (data += chunk));
          res.on('end', () => {
            if (res.statusCode && res.statusCode >= 400) {
              reject(new Error(`API error ${res.statusCode}: ${data}`));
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
