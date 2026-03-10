import { MakerOutput } from '../shared/types';
import { CHECKER_WHITELIST, CHECKER_BLACKLIST } from '../shared/constants';

// ── CheckerCommandFactory ──
// Generates and validates read-only checker commands from MakerOutput.
// All methods are static — no instantiation needed.

interface ValidationResult {
  valid: boolean;
  reason?: string;
}

interface ValidateAllResult {
  valid: string[];
  rejected: Array<{ command: string; reason: string }>;
}

const JS_TS_EXTENSIONS = /\.(js|ts|mjs|cjs|mts|cts)$/;

export class CheckerCommandFactory {

  // ── 1. validate ──
  // Blacklist has PRIORITY over whitelist.
  // Special case: 'node' is blacklisted, but 'node --check' is whitelisted.

  static validate(command: string): ValidationResult {
    const trimmed = command.trim();
    if (!trimmed) return { valid: false, reason: 'Empty command' };

    const parts = trimmed.split(/\s+/);
    const firstWord = parts[0];

    // Special case: 'node --check ...' is explicitly allowed
    if (firstWord === 'node' && parts[1] === '--check') {
      return { valid: true };
    }

    // Blacklist check (first word)
    if ((CHECKER_BLACKLIST as readonly string[]).includes(firstWord)) {
      return { valid: false, reason: `'${firstWord}' is blacklisted` };
    }

    // Whitelist check: try multi-word matches first, then single word
    for (const entry of CHECKER_WHITELIST) {
      if (trimmed === entry || trimmed.startsWith(entry + ' ')) {
        return { valid: true };
      }
    }

    return { valid: false, reason: `'${firstWord}' is not in the checker whitelist` };
  }

  // ── 2. generateChecks ──
  // Derives verification commands from structured MakerOutput.

  static generateChecks(makerOutput: MakerOutput): string[] {
    const checks: string[] = [];

    // files_created → existence, line count, preview
    for (const file of makerOutput.files_created) {
      checks.push(`test -f ${file}`);
      checks.push(`wc -l ${file}`);
      checks.push(`head -20 ${file}`);
    }

    // files_changed → diff, line count
    for (const file of makerOutput.files_changed) {
      checks.push(`git diff ${file}`);
      checks.push(`wc -l ${file}`);
    }

    // .js/.ts files → syntax check
    const allFiles = [...makerOutput.files_created, ...makerOutput.files_changed];
    for (const file of allFiles) {
      if (JS_TS_EXTENSIONS.test(file)) {
        checks.push(`node --check ${file}`);
      }
    }

    // New files → directory tree
    if (makerOutput.files_created.length > 0) {
      checks.push('tree -I node_modules -L 3');
    }

    // Always: git overview
    checks.push('git status --short');
    checks.push('git diff --stat');

    // package.json changed → inspect dependencies
    if (makerOutput.files_changed.includes('package.json')) {
      checks.push('jq ".dependencies" package.json');
    }

    return checks;
  }

  // ── 3. generatePatternCheck ──

  static generatePatternCheck(file: string, pattern: string): string {
    return `rg "${pattern}" ${file}`;
  }

  // ── 4. generateAstCheck ──

  static generateAstCheck(file: string, pattern: string): string {
    return `ast-grep -p '${pattern}' ${file}`;
  }

  // ── 5. validateAll ──
  // Filters a list of commands through validate(). Returns both buckets.

  static validateAll(commands: string[]): ValidateAllResult {
    const valid: string[] = [];
    const rejected: Array<{ command: string; reason: string }> = [];

    for (const command of commands) {
      const result = this.validate(command);
      if (result.valid) {
        valid.push(command);
      } else {
        rejected.push({ command, reason: result.reason! });
      }
    }

    return { valid, rejected };
  }
}
