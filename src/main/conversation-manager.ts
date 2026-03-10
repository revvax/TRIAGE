import { ConversationMessage, MakerOutput, VerificationReport } from '../shared/types';
import { AIProvider, AIResponse } from './ai-provider';

interface PlanStep {
  title: string;
  makerPrompt: string;
  expectedOutcome: string;
}

interface CheckerAnalysis {
  analysis: string;
  status: 'PASS' | 'FAIL' | 'PARTIAL';
  nextAction: 'NEXT_STEP' | 'CORRECTION' | 'COMPLETE' | 'ABORT';
  makerPrompt: string;
}

export class ConversationManager {
  private history: ConversationMessage[] = [];
  private aiProvider: AIProvider;

  constructor(aiProvider: AIProvider) {
    this.aiProvider = aiProvider;
  }

  // ── 1. addMessage ───────────────────────────────────────────────────
  addMessage(
    role: ConversationMessage['role'],
    content: string,
    type: ConversationMessage['type'],
  ): void {
    this.history.push({ role, content, type, timestamp: Date.now() });
  }

  // ── 2. processUserIdea ──────────────────────────────────────────────
  async processUserIdea(idea: string): Promise<PlanStep[]> {
    this.addMessage('user', idea, 'user_idea');

    const systemPrompt =
      'Du bist ein Planungs-Assistent im TRIAGE Maker-Checker-System. ' +
      'Deine Aufgabe: Zerlege die Idee des Users in konkrete, ausfuehrbare Schritte. ' +
      'WICHTIG: Das makerPrompt Feld muss NUR ausfuehrbare Shell-Befehle enthalten. ' +
      'Keine natuerliche Sprache, keine Erklaerungen. Nur Befehle die bash/zsh direkt ausfuehren kann. ' +
      'Beispiele fuer makerPrompt:\n' +
      '  - "mkdir -p src && cat > src/index.ts << \'EOF\'\\nconsole.log(\"hello\");\\nEOF"\n' +
      '  - "echo \\"Hallo Welt\\" > hello.txt"\n' +
      '  - "cat > datei.ts << \'EOF\'\\nexport const x = 1;\\nEOF"\n' +
      'Verkette mehrere Befehle mit && wenn noetig. ' +
      'Antworte NUR mit validem JSON, kein anderer Text. Format:\n' +
      '{ "steps": [{ "title": "Kurztitel", "makerPrompt": "shell-befehl1 && shell-befehl2", "expectedOutcome": "Was nach dem Schritt existieren/geaendert sein soll" }] }';

    const prompt = `Zerlege diese Idee in Schritte: ${idea}`;

    const response: AIResponse = await this.aiProvider.sendMessage(
      this.history,
      prompt,
      'user_idea',
      systemPrompt,
    );

    this.addMessage('assistant', response.response, 'ai_analysis');

    // Parse steps from response
    let steps: PlanStep[] = (response.parsed?.steps as PlanStep[] | undefined) ?? [];

    // Fallback: try to extract JSON from raw response if parsed is null
    if (steps.length === 0 && response.response) {
      const jsonMatch = response.response.match(/\{[\s\S]*"steps"[\s\S]*\}/);
      if (jsonMatch) {
        try {
          const extracted = JSON.parse(jsonMatch[0]);
          if (Array.isArray(extracted.steps)) {
            steps = extracted.steps;
          }
        } catch {
          // Could not parse fallback
        }
      }
    }

    return steps;
  }

  // ── 3. processCheckerReport ─────────────────────────────────────────
  async processCheckerReport(report: VerificationReport): Promise<CheckerAnalysis> {
    const header = `| Check | Command | Expected | Actual | Pass |`;
    const separator = `|-------|---------|----------|--------|------|`;
    const rows = report.checks
      .map((c) => `| ${c.name} | \`${c.command}\` | ${c.expected} | ${c.actual} | ${c.pass ? 'YES' : 'NO'} |`)
      .join('\n');

    const md = [
      `## Verification Report – Step ${report.loopStep}`,
      `**Status:** ${report.status}`,
      `**Summary:** ${report.summary}`,
      '',
      header,
      separator,
      rows,
      '',
      report.discrepancies.length > 0
        ? `**Discrepancies:**\n${report.discrepancies.map((d) => `- ${d}`).join('\n')}`
        : '',
      report.supervisorNotes ? `**Supervisor Notes:** ${report.supervisorNotes}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    this.addMessage('user', md, 'checker_report');

    const response: AIResponse = await this.aiProvider.sendMessage(
      this.history,
      `Analysiere diesen Report:\n${md}`,
      'checker_report',
    );

    this.addMessage('assistant', response.response, 'ai_analysis');

    const analysis: CheckerAnalysis = {
      analysis: (response.parsed?.analysis as string | undefined) ?? response.response,
      status: (response.parsed?.status as CheckerAnalysis['status'] | undefined) ?? report.status,
      nextAction: (response.parsed?.nextAction as CheckerAnalysis['nextAction'] | undefined) ?? 'NEXT_STEP',
      makerPrompt: (response.parsed?.makerPrompt as string | undefined) ?? '',
    };

    return analysis;
  }

  // ── 4. processSupervisorAlert ───────────────────────────────────────
  processSupervisorAlert(alert: string): void {
    this.addMessage('system', alert, 'supervisor_alert');
  }

  // ── 5. getHistory ───────────────────────────────────────────────────
  getHistory(): ConversationMessage[] {
    return [...this.history];
  }

  // ── 6. clearHistory ─────────────────────────────────────────────────
  clearHistory(): void {
    this.history = [];
  }

  // ── 6b. resetConversation ─────────────────────────────────────────
  resetConversation(): void {
    this.history = [];
  }

  // ── 6c. buildSelfContainedPayload ─────────────────────────────────
  buildSelfContainedPayload(
    originalPayload: string,
    currentStep: number,
    totalSteps: number,
    userIdea: string,
    makerOutput?: MakerOutput,
    checkerReport?: VerificationReport,
  ): string {
    const sections: string[] = [];

    // System prompt
    sections.push(
      '## System\nDu bist der AI-Analyst im TRIAGE-System. Analysiere den aktuellen Schritt und generiere den nächsten Prompt für den Maker. Antworte NUR basierend auf den hier gegebenen Informationen. Es gibt KEINEN vorherigen Kontext.',
    );

    // Step context
    sections.push(`## Schritt ${currentStep}/${totalSteps}`);

    // User idea (brief)
    sections.push(`## Ursprüngliche Idee\n${userIdea}`);

    // Maker output (summarized)
    if (makerOutput) {
      const makerSummary = [
        `**Summary:** ${makerOutput.summary}`,
        `**Exit Code:** ${makerOutput.exitCode}`,
        makerOutput.files_changed.length > 0
          ? `**Geänderte Dateien:** ${makerOutput.files_changed.join(', ')}`
          : null,
        makerOutput.files_created.length > 0
          ? `**Erstellte Dateien:** ${makerOutput.files_created.join(', ')}`
          : null,
        makerOutput.errors.length > 0
          ? `**Fehler:** ${makerOutput.errors.join('; ')}`
          : null,
      ]
        .filter(Boolean)
        .join('\n');
      sections.push(`## Maker-Output\n${makerSummary}`);
    }

    // Checker report (full)
    if (checkerReport) {
      const header = `| Check | Command | Expected | Actual | Pass |`;
      const separator = `|-------|---------|----------|--------|------|`;
      const rows = checkerReport.checks
        .map(
          (c) =>
            `| ${c.name} | \`${c.command}\` | ${c.expected} | ${c.actual} | ${c.pass ? 'YES' : 'NO'} |`,
        )
        .join('\n');

      const reportMd = [
        `**Status:** ${checkerReport.status}`,
        `**Summary:** ${checkerReport.summary}`,
        '',
        header,
        separator,
        rows,
        '',
        checkerReport.discrepancies.length > 0
          ? `**Diskrepanzen:**\n${checkerReport.discrepancies.map((d) => `- ${d}`).join('\n')}`
          : null,
      ]
        .filter(Boolean)
        .join('\n');
      sections.push(`## Checker-Report\n${reportMd}`);
    }

    // Original payload if not already covered
    if (!makerOutput && !checkerReport) {
      sections.push(`## Aktueller Input\n${originalPayload}`);
    }

    // Final question
    sections.push(
      '## Aufgabe\nAnalysiere die obigen Informationen und generiere den nächsten Prompt für den Maker.',
    );

    return sections.join('\n\n');
  }

  // ── 7. requestPromptSplit (R5) ──────────────────────────────────────
  async requestPromptSplit(originalPrompt: string): Promise<{ prompt1: string; prompt2: string }> {
    const splitInstruction =
      'Dieser Prompt ist zu gross fuer eine Ausfuehrung. ' +
      'Teile ihn in zwei kleinere, unabhaengige Prompts auf. ' +
      'Jeder Prompt muss einzeln ausfuehrbar sein ohne den anderen zu kennen. ' +
      'Antworte nur in JSON: { "prompt1": "...", "prompt2": "..." }\n\n' +
      'Originaler Prompt:\n' + originalPrompt;

    const response: AIResponse = await this.aiProvider.sendMessage(
      [], // empty history (R4 cleared)
      splitInstruction,
      'system',
    );

    const parsed = response.parsed;
    if (parsed && typeof parsed.prompt1 === 'string' && typeof parsed.prompt2 === 'string') {
      return { prompt1: parsed.prompt1, prompt2: parsed.prompt2 };
    }

    // Fallback: try to extract JSON from raw response
    const jsonMatch = response.response.match(/\{[\s\S]*"prompt1"[\s\S]*"prompt2"[\s\S]*\}/);
    if (jsonMatch) {
      try {
        const extracted = JSON.parse(jsonMatch[0]);
        if (typeof extracted.prompt1 === 'string' && typeof extracted.prompt2 === 'string') {
          return { prompt1: extracted.prompt1, prompt2: extracted.prompt2 };
        }
      } catch {
        // fall through to line-based split
      }
    }

    // Last resort: split prompt in half at line boundary
    const lines = originalPrompt.split('\n');
    const mid = Math.floor(lines.length / 2);
    return {
      prompt1: lines.slice(0, mid).join('\n'),
      prompt2: lines.slice(mid).join('\n'),
    };
  }

  // ── 8. exportAsMarkdown ─────────────────────────────────────────────
  exportAsMarkdown(): string {
    const typeLabels: Record<ConversationMessage['type'], string> = {
      user_idea: 'User Idea',
      maker_prompt: 'Maker Prompt',
      checker_report: 'Checker Report',
      ai_analysis: 'AI Analysis',
      supervisor_alert: 'Supervisor Alert',
      system: 'System',
    };

    const lines = this.history.map((msg) => {
      const time = new Date(msg.timestamp).toISOString();
      const label = typeLabels[msg.type];
      return `### [${label}] ${msg.role} – ${time}\n\n${msg.content}\n`;
    });

    return `# TRIAGE Conversation Log\n\n${lines.join('\n---\n\n')}`;
  }
}
