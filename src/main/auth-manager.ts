import { execSync } from 'child_process';
import Store from 'electron-store';
import { net } from 'electron';

interface AuthState {
  apiKey: string | null;
  claudeCliAuth: boolean;
  sessionValid: boolean;
  lastCheck: number;
}

interface HealthStatus {
  ai: boolean;
  maker: boolean;
  checker: boolean;
}

export class AuthManager {
  private apiKey: string | null = null;
  private store: Store;
  private healthInterval: ReturnType<typeof setInterval> | null = null;
  private lastCheck: number = 0;
  private claudeCliAuth: boolean = false;

  constructor(store: Store) {
    this.store = store;
    const stored = this.store.get('apiKey') as string | undefined;
    if (stored) {
      this.apiKey = stored;
      process.env.ANTHROPIC_API_KEY = stored;
    }
  }

  async setApiKey(key: string): Promise<boolean> {
    try {
      const valid = await this.validateApiKey(key);
      if (!valid) return false;

      this.store.set('apiKey', key);
      this.apiKey = key;
      process.env.ANTHROPIC_API_KEY = key;
      return true;
    } catch {
      return false;
    }
  }

  private validateApiKey(key: string): Promise<boolean> {
    return new Promise((resolve) => {
      const body = JSON.stringify({
        model: 'claude-sonnet-4-20250514',
        max_tokens: 1,
        messages: [{ role: 'user', content: 'ping' }],
      });

      const request = net.request({
        method: 'POST',
        url: 'https://api.anthropic.com/v1/messages',
      });

      request.setHeader('Content-Type', 'application/json');
      request.setHeader('x-api-key', key);
      request.setHeader('anthropic-version', '2023-06-01');

      request.on('response', (response) => {
        resolve(response.statusCode >= 200 && response.statusCode < 300);
      });

      request.on('error', () => {
        resolve(false);
      });

      request.write(body);
      request.end();
    });
  }

  checkClaudeCli(): { installed: boolean; authenticated: boolean } {
    let installed = false;
    let authenticated = false;

    try {
      execSync('which claude', { stdio: 'pipe' });
      installed = true;
    } catch {
      return { installed: false, authenticated: false };
    }

    try {
      const output = execSync('claude auth status', { stdio: 'pipe', encoding: 'utf-8' });
      authenticated = output.toLowerCase().includes('authenticated') ||
                      output.toLowerCase().includes('logged in');
    } catch {
      authenticated = false;
    }

    return { installed, authenticated };
  }

  getTerminalEnv(): NodeJS.ProcessEnv {
    return {
      ...process.env,
      ANTHROPIC_API_KEY: this.apiKey ?? undefined,
    };
  }

  async healthCheck(): Promise<HealthStatus> {
    const apiValid = this.apiKey ? await this.validateApiKey(this.apiKey) : false;
    const cli = this.checkClaudeCli();

    this.claudeCliAuth = cli.authenticated;
    this.lastCheck = Date.now();

    return {
      ai: apiValid,
      maker: cli.installed && cli.authenticated,
      checker: cli.installed && cli.authenticated,
    };
  }

  startHealthCheck(callback: (status: HealthStatus) => void): void {
    this.stopHealthCheck();
    this.healthInterval = setInterval(async () => {
      const status = await this.healthCheck();
      callback(status);
    }, 30_000);
  }

  stopHealthCheck(): void {
    if (this.healthInterval) {
      clearInterval(this.healthInterval);
      this.healthInterval = null;
    }
  }

  getAuthState(): AuthState {
    return {
      apiKey: this.apiKey,
      claudeCliAuth: this.claudeCliAuth,
      sessionValid: this.apiKey !== null,
      lastCheck: this.lastCheck,
    };
  }
}
