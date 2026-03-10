declare module 'electron-store' {
  interface StoreOptions<T> {
    defaults?: Partial<T>;
    name?: string;
    encryptionKey?: string;
  }

  export default class Store<T extends Record<string, unknown> = Record<string, unknown>> {
    constructor(options?: StoreOptions<T>);
    get<K extends keyof T>(key: K): T[K];
    get<K extends keyof T>(key: K, defaultValue: Required<T>[K]): Required<T>[K];
    set<K extends keyof T>(key: K, value?: T[K]): void;
    set(object: Partial<T>): void;
    has(key: keyof T): boolean;
    delete(key: keyof T): void;
    clear(): void;
    readonly path: string;
    readonly store: T;
    static initRenderer(): void;
    openInEditor(): Promise<void>;
  }
}
