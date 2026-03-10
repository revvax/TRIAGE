import { MakerOutput, CheckerOutput } from '../shared/types';

const CREATED_PATTERNS = /\b(created|wrote|new file)\b/i;
const CHANGED_PATTERNS = /\b(modified|changed|updated)\b/i;
const COMMAND_PATTERNS = /^\s*[$>]\s+(.+)/;
const ERROR_PATTERNS = /\b(error|failed|exception)\b/i;

export class OutputParser {
  static parseMakerOutput(rawOutput: string, exitCode: number): MakerOutput {
    const lines = rawOutput.split('\n');
    const filesCreated = new Set<string>();
    const filesChanged = new Set<string>();
    const commandsRun = new Set<string>();
    const errors = new Set<string>();

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      if (CREATED_PATTERNS.test(trimmed)) {
        filesCreated.add(trimmed);
      }
      if (CHANGED_PATTERNS.test(trimmed)) {
        filesChanged.add(trimmed);
      }
      const cmdMatch = trimmed.match(COMMAND_PATTERNS);
      if (cmdMatch) {
        commandsRun.add(cmdMatch[1].trim());
      }
      if (ERROR_PATTERNS.test(trimmed)) {
        errors.add(trimmed);
      }
    }

    const relevantLines = lines
      .map((l) => l.trim())
      .filter((l) => l.length > 0)
      .slice(0, 3);
    const summary = relevantLines.join('\n');

    return {
      files_created: [...filesCreated],
      files_changed: [...filesChanged],
      commands_run: [...commandsRun],
      errors: [...errors],
      summary,
      exitCode,
      rawOutput,
    };
  }

  static parseCheckerOutput(
    command: string,
    rawOutput: string,
    exitCode: number
  ): CheckerOutput {
    return {
      command,
      stdout: rawOutput.trim(),
      exitCode,
      pass: exitCode === 0,
    };
  }

  static parseCheckerResults(results: CheckerOutput[]): {
    allPass: boolean;
    passCount: number;
    failCount: number;
    results: CheckerOutput[];
  } {
    const passCount = results.filter((r) => r.pass).length;
    const failCount = results.length - passCount;
    return {
      allPass: failCount === 0,
      passCount,
      failCount,
      results,
    };
  }
}
