import { CheckerOutput, MakerOutput, SupervisorState, VerificationReport } from '../shared/types';
import { LoopStep } from './loop-controller';

export class ReportGenerator {
  static generateReport(
    loopStep: number,
    checkerResults: CheckerOutput[],
    makerOutput: MakerOutput,
    supervisorState: SupervisorState
  ): VerificationReport {
    const checks = checkerResults.map((cr) => ({
      name: cr.command.split(/\s+/).slice(0, 2).join('_'),
      command: cr.command,
      expected: true,
      actual: cr.pass,
      pass: cr.pass,
    }));

    const passCount = checks.filter((c) => c.pass).length;
    const total = checks.length;
    const failRatio = total > 0 ? (total - passCount) / total : 0;

    let status: VerificationReport['status'];
    if (failRatio === 0) {
      status = 'PASS';
    } else if (failRatio > 0.5) {
      status = 'FAIL';
    } else {
      status = 'PARTIAL';
    }

    const discrepancies = checks
      .filter((c) => !c.pass)
      .map((c) => `${c.name}: expected ${c.expected}, got ${c.actual} (${c.command})`);

    const supervisorNotes = ReportGenerator.buildSupervisorNotes(supervisorState);

    const summary = `${passCount}/${total} checks passed. Files changed: ${makerOutput.files_changed.length}, created: ${makerOutput.files_created.length}`;

    return {
      loopStep,
      status,
      checks,
      summary,
      discrepancies,
      supervisorNotes,
    };
  }

  static formatAsMarkdown(report: VerificationReport): string {
    const statusIcon = report.status === 'PASS' ? '✅' : report.status === 'FAIL' ? '❌' : '⚠️';

    const rows = report.checks
      .map((c) => {
        const icon = c.pass ? '✅' : '❌';
        return `| ${c.name} | ${c.command} | ${c.expected} | ${c.actual} | ${icon} |`;
      })
      .join('\n');

    const discrepancyList =
      report.discrepancies.length > 0
        ? report.discrepancies.map((d) => `- ${d}`).join('\n')
        : 'None';

    return `## Verification Report (Loop ${report.loopStep})
**Status: ${statusIcon} ${report.status}**

| Check | Command | Expected | Actual | Result |
|-------|---------|----------|--------|--------|
${rows}

**Discrepancies:**
${discrepancyList}

**Supervisor Notes:** ${report.supervisorNotes}`;
  }

  static formatAsJSON(report: VerificationReport): string {
    return JSON.stringify(report, null, 2);
  }

  private static buildSupervisorNotes(state: SupervisorState): string {
    const issues: string[] = [];

    if (state.rules.rvl !== 'OK') {
      issues.push(`RvL-Status: ${state.rules.rvl}`);
    }
    if (state.rules.ack !== 'OK') {
      issues.push(`ACK-Status: ${state.rules.ack}`);
    }
    if (state.rules.clr !== 'OK') {
      issues.push(`CLR-Status: ${state.rules.clr}`);
    }

    const queueEntries = Object.entries(state.queues).filter(([, count]) => count > 0);
    if (queueEntries.length > 0) {
      issues.push(`Queues: ${queueEntries.map(([id, count]) => `${id}=${count}`).join(', ')}`);
    }

    return issues.length > 0 ? issues.join(', ') : 'Keine Auffälligkeiten';
  }
}
