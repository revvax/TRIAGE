import { marked } from 'marked';
import hljs from 'highlight.js';
import { IPC_CHANNELS } from '../shared/constants';
import type { ConversationMessage } from '../shared/types';
import * as ipc from './ipc-client';

// ── Badge Config ──────────────────────────────────────────────────

const BADGE_COLORS: Record<ConversationMessage['type'], string> = {
  user_idea: '#f5f0eb',
  maker_prompt: '#c4956a',
  checker_report: '#7a9e7e',
  ai_analysis: '#8e7cc3',
  supervisor_alert: '#e8c46a',
  system: '#8a8078',
};

const BADGE_LABELS: Record<ConversationMessage['type'], string> = {
  user_idea: 'USER',
  maker_prompt: 'MAKER',
  checker_report: 'CHECKER',
  ai_analysis: 'AI',
  supervisor_alert: 'SUPERVISOR',
  system: 'SYSTEM',
};

// ── Slash Commands ────────────────────────────────────────────────

interface SlashDef {
  channel: string;
  payload?: Record<string, unknown>;
}

const SLASH_COMMANDS: Record<string, SlashDef> = {
  '/connect':     { channel: IPC_CHANNELS.REPO_CONNECT },
  '/disconnect':  { channel: IPC_CHANNELS.REPO_DISCONNECT },
  '/pause':       { channel: IPC_CHANNELS.LOOP_PAUSE },
  '/resume':      { channel: IPC_CHANNELS.LOOP_RESUME },
  '/abort':       { channel: IPC_CHANNELS.LOOP_ABORT },
  '/audit':       { channel: IPC_CHANNELS.AI_SEND, payload: { command: 'audit' } },
  '/test smoke':  { channel: IPC_CHANNELS.AI_SEND, payload: { command: 'test', variant: 'smoke' } },
  '/test stress': { channel: IPC_CHANNELS.AI_SEND, payload: { command: 'test', variant: 'stress' } },
};

// Sorted longest-first so "/test smoke" matches before a hypothetical "/test"
const SLASH_KEYS = Object.keys(SLASH_COMMANDS).sort((a, b) => b.length - a.length);

// ── AIPanel Class ─────────────────────────────────────────────────

export class AIPanel {
  private messagesEl: HTMLElement;
  private inputEl: HTMLTextAreaElement;
  private messages: ConversationMessage[] = [];
  private streamingEl: HTMLElement | null = null;
  private streamingContent = '';

  constructor(containerId: string) {
    const panel = document.getElementById(containerId);
    if (!panel) throw new Error(`Panel not found: ${containerId}`);

    const content = panel.querySelector('.panel-content') as HTMLElement;
    if (!content) throw new Error(`Panel content not found in: ${containerId}`);

    content.innerHTML = '';
    content.classList.add('ai-panel');

    // Messages container
    this.messagesEl = document.createElement('div');
    this.messagesEl.className = 'ai-messages';
    content.appendChild(this.messagesEl);

    // Input bar
    const inputBar = document.createElement('div');
    inputBar.className = 'ai-input-bar';

    this.inputEl = document.createElement('textarea');
    this.inputEl.className = 'ai-input';
    this.inputEl.placeholder = 'Message or /command...';
    this.inputEl.rows = 1;

    const sendBtn = document.createElement('button');
    sendBtn.className = 'ai-send-btn';
    sendBtn.textContent = 'SEND';

    inputBar.appendChild(this.inputEl);
    inputBar.appendChild(sendBtn);
    content.appendChild(inputBar);

    this.setupMarked();
    this.bindEvents(sendBtn);
    this.registerIPC();
  }

  // ── Marked + highlight.js setup ─────────────────────────────────

  private setupMarked(): void {
    marked.setOptions({
      renderer: new marked.Renderer(),
      breaks: true,
    });

    // Use a custom renderer for code blocks with highlight.js
    const renderer = new marked.Renderer();
    renderer.code = ({ text, lang }: { text: string; lang?: string }): string => {
      const language = lang && hljs.getLanguage(lang) ? lang : undefined;
      const highlighted = language
        ? hljs.highlight(text, { language }).value
        : hljs.highlightAuto(text).value;
      const langLabel = language || 'code';
      return `<pre class="ai-code-block"><span class="ai-code-lang">${langLabel}</span><code class="hljs">${highlighted}</code></pre>`;
    };

    renderer.codespan = ({ text }: { text: string }): string => {
      return `<code class="ai-inline-code">${text}</code>`;
    };

    marked.use({ renderer });
  }

  // ── Event Bindings ──────────────────────────────────────────────

  private bindEvents(sendBtn: HTMLElement): void {
    sendBtn.addEventListener('click', () => this.handleSend());

    this.inputEl.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        this.handleSend();
      }
    });

    // Auto-resize textarea
    this.inputEl.addEventListener('input', () => {
      this.inputEl.style.height = 'auto';
      this.inputEl.style.height = Math.min(this.inputEl.scrollHeight, 120) + 'px';
    });
  }

  // ── IPC Listeners ───────────────────────────────────────────────

  private registerIPC(): void {
    // Complete messages
    ipc.on(IPC_CHANNELS.AI_RECEIVE, (...args: unknown[]) => {
      const msg = args[0] as ConversationMessage;
      if (msg) this.addMessage(msg);
    });

    // Streaming chunks
    ipc.on(IPC_CHANNELS.AI_STREAM, (...args: unknown[]) => {
      const chunk = args[0] as {
        content: string;
        done: boolean;
        type?: ConversationMessage['type'];
      };
      if (!chunk) return;

      const type = chunk.type || 'ai_analysis';

      if (!this.streamingEl) {
        this.startStreaming(type);
      }

      this.streamingContent += chunk.content;
      this.updateStreamingContent();

      if (chunk.done) {
        this.finalizeStreaming(type);
      }
    });
  }

  // ── Send Handling ───────────────────────────────────────────────

  private handleSend(): void {
    const text = this.inputEl.value.trim();
    if (!text) return;

    this.inputEl.value = '';
    this.inputEl.style.height = 'auto';

    // Slash command?
    const slash = this.matchSlashCommand(text);
    if (slash) {
      ipc.send(slash.channel, slash.payload ?? {});
      this.addMessage({
        role: 'system',
        content: text,
        type: 'system',
        timestamp: Date.now(),
      });
      return;
    }

    // Normal user message
    const msg: ConversationMessage = {
      role: 'user',
      content: text,
      type: 'user_idea',
      timestamp: Date.now(),
    };
    this.addMessage(msg);
    ipc.send(IPC_CHANNELS.AI_SEND, msg);
  }

  private matchSlashCommand(text: string): SlashDef | null {
    const lower = text.toLowerCase();
    for (const cmd of SLASH_KEYS) {
      if (lower === cmd || lower.startsWith(cmd + ' ')) {
        const config = SLASH_COMMANDS[cmd];
        const rest = text.slice(cmd.length).trim();
        if (rest) {
          return {
            channel: config.channel,
            payload: { ...(config.payload ?? {}), args: rest },
          };
        }
        return config;
      }
    }
    return null;
  }

  // ── Message Rendering ──────────────────────────────────────────

  addMessage(msg: ConversationMessage): void {
    this.messages.push(msg);

    const el = document.createElement('div');
    el.className = `ai-message ai-message--${msg.type}`;

    // Badge
    el.appendChild(this.createBadge(msg.type));

    // Markdown content
    const contentEl = document.createElement('div');
    contentEl.className = 'ai-message-content';
    contentEl.innerHTML = this.renderMarkdown(msg.content);
    el.appendChild(contentEl);

    // "Send to Maker" for AI responses
    if (msg.role === 'assistant' && (msg.type === 'ai_analysis' || msg.type === 'maker_prompt')) {
      el.appendChild(this.createSendToMakerBtn(msg.content));
    }

    this.messagesEl.appendChild(el);
    this.scrollToBottom();
  }

  private createBadge(type: ConversationMessage['type']): HTMLSpanElement {
    const badge = document.createElement('span');
    badge.className = 'ai-badge';
    badge.textContent = BADGE_LABELS[type] || type.toUpperCase();
    badge.style.backgroundColor = BADGE_COLORS[type] || '#8a8078';
    badge.style.color = '#1a1714';
    return badge;
  }

  private createSendToMakerBtn(content: string): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.className = 'ai-send-to-maker';
    btn.textContent = 'SEND TO MAKER';
    btn.addEventListener('click', () => {
      ipc.send(IPC_CHANNELS.PANEL_SEND, {
        source: 'ai',
        target: 'maker',
        payload: content,
        type: 'prompt',
      });
      btn.textContent = 'SENT';
      btn.disabled = true;
    });
    return btn;
  }

  // ── Streaming ───────────────────────────────────────────────────

  private startStreaming(type: ConversationMessage['type']): void {
    this.streamingContent = '';
    this.streamingEl = document.createElement('div');
    this.streamingEl.className = `ai-message ai-message--${type} ai-message--streaming`;

    this.streamingEl.appendChild(this.createBadge(type));

    const contentEl = document.createElement('div');
    contentEl.className = 'ai-message-content';
    this.streamingEl.appendChild(contentEl);

    this.messagesEl.appendChild(this.streamingEl);
  }

  private updateStreamingContent(): void {
    if (!this.streamingEl) return;
    const contentEl = this.streamingEl.querySelector('.ai-message-content');
    if (contentEl) {
      contentEl.innerHTML = this.renderMarkdown(this.streamingContent);
    }
    this.scrollToBottom();
  }

  private finalizeStreaming(type: ConversationMessage['type']): void {
    if (!this.streamingEl) return;

    this.streamingEl.classList.remove('ai-message--streaming');

    if (type === 'ai_analysis' || type === 'maker_prompt') {
      this.streamingEl.appendChild(this.createSendToMakerBtn(this.streamingContent));
    }

    this.messages.push({
      role: 'assistant',
      content: this.streamingContent,
      type,
      timestamp: Date.now(),
    });

    this.streamingEl = null;
    this.streamingContent = '';
  }

  // ── Helpers ─────────────────────────────────────────────────────

  private renderMarkdown(text: string): string {
    return marked.parse(text) as string;
  }

  private scrollToBottom(): void {
    this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
  }
}
