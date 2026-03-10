import { execSync } from 'child_process';
import Store from 'electron-store';
import { AIProvider, AIProviderConfig } from './ai-provider';

interface AuthState {
  apiKey: string | null;
  provider: AIProviderConfig['provider'] | null;
  endpoint: string | null;
  model: string | null;
  makerCliAuth: boolean;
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
  private provider: AIProviderConfig['provider'] = 'anthropic';
  private endpoint: string | null = null;
  private model: string | null = null;
  private store: Store;
  private healthInterval: ReturnType<typeof setInterval> | null = null;
  private lastCheck: number = 0;
  private makerCliAuth: boolean = false;

  constructor(store: Store) {
    this.store = store;
    const stored = this.store.get('apiKey') as string | undefined;
    const storedProvider = this.store.get('provider') as AIProviderConfig['provider'] | undefined;
    const storedEndpoint = this.store.get('endpoint') as string | undefined;
    const storedModel = this.store.get('model') as string | undefined;

    if (stored) {
      this.apiKey = stored;
      process.env.ANTHROPIC_API_KEY = stored;
    }
    if (storedProvider) this.provider = storedProvider;
    if (storedEndpoint) this.endpoint = storedEndpoint;
    if (storedModel) this.model = storedModel;
  }

  storeRepoPath(repoPath: string): void {
    this.store.set('repoPath', repoPath);
  }

  getRepoPath(): string {
    return (this.store.get('repoPath') as string | undefined) ?? '';
  }

  storeProviderConfig(config: AIProviderConfig): void {
    this.apiKey = config.apiKey;
    this.provider = config.provider;
    this.endpoint = config.endpoint ?? null;
    this.model = config.model ?? null;

    this.store.set('apiKey', config.apiKey);
    this.store.set('provider', config.provider);
    if (config.endpoint) {
      this.store.set('endpoint', config.endpoint);
    } else {
      this.store.delete('endpoint');
    }
    if (config.model) {
      this.store.set('model', config.model);
    } else {
      this.store.delete('model');
    }

    // Set env var for terminal processes
    if (config.provider === 'anthropic') {
      process.env.ANTHROPIC_API_KEY = config.apiKey;
    } else if (config.provider === 'openai') {
      process.env.OPENAI_API_KEY = config.apiKey;
    }
  }

  async validateProviderConfig(config: AIProviderConfig): Promise<{ valid: boolean; error?: string }> {
    const provider = new AIProvider(config);
    return provider.validateKey();
  }

  storeApiKey(key: string): void {
    this.store.set('apiKey', key);
    this.apiKey = key;
    process.env.ANTHROPIC_API_KEY = key;
  }

  checkMakerCli(): { installed: boolean; authenticated: boolean } {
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
    const env: NodeJS.ProcessEnv = { ...process.env };

    if (this.provider === 'anthropic' && this.apiKey) {
      env.ANTHROPIC_API_KEY = this.apiKey;
    } else if (this.provider === 'openai' && this.apiKey) {
      env.OPENAI_API_KEY = this.apiKey;
    }

    return env;
  }

  async healthCheck(): Promise<HealthStatus> {
    let apiValid = false;
    if (this.apiKey) {
      const config: AIProviderConfig = {
        provider: this.provider,
        apiKey: this.apiKey,
        endpoint: this.endpoint ?? undefined,
        model: this.model ?? undefined,
      };
      const result = await this.validateProviderConfig(config);
      apiValid = result.valid;
    }

    const cli = this.checkMakerCli();
    this.makerCliAuth = cli.authenticated;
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
      provider: this.provider,
      endpoint: this.endpoint,
      model: this.model,
      makerCliAuth: this.makerCliAuth,
      sessionValid: this.apiKey !== null,
      lastCheck: this.lastCheck,
    };
  }
}
