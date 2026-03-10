import Database from 'better-sqlite3';
import * as path from 'path';
import * as fs from 'fs';

export interface AuditEntry {
  loop_number: number;
  step_number: number;
  maker_prompt: string;
  maker_output: string;
  checker_commands: string[];
  checker_results: Record<string, unknown>[];
  verification_status: string;
  retry_count: number;
}

export interface SupervisorEvent {
  loop_number: number;
  step_number: number;
  rule: string;
  event: string;
  source_panel: string;
  target_panel: string;
  details: string;
}

export class AuditTrail {
  private db: Database.Database;

  constructor(repoPath: string) {
    const dir = path.join(repoPath, '.maker-checker');
    fs.mkdirSync(dir, { recursive: true });
    this.db = new Database(path.join(dir, 'audit.db'));
    this.db.pragma('journal_mode = WAL');
    this.createTables();
  }

  private createTables(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS loop_steps (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        loop_number INTEGER NOT NULL,
        step_number INTEGER NOT NULL,
        maker_prompt TEXT,
        maker_output TEXT,
        checker_commands TEXT,
        checker_results TEXT,
        verification_status TEXT,
        retry_count INTEGER DEFAULT 0,
        timestamp TEXT DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS supervisor_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        loop_number INTEGER NOT NULL,
        step_number INTEGER NOT NULL,
        rule TEXT,
        event TEXT,
        source_panel TEXT,
        target_panel TEXT,
        details TEXT,
        timestamp TEXT DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_loop_steps_loop ON loop_steps(loop_number);
      CREATE INDEX IF NOT EXISTS idx_supervisor_events_loop ON supervisor_events(loop_number);
    `);
  }

  logStep(entry: AuditEntry): number {
    const stmt = this.db.prepare(`
      INSERT INTO loop_steps (loop_number, step_number, maker_prompt, maker_output, checker_commands, checker_results, verification_status, retry_count)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const result = stmt.run(
      entry.loop_number,
      entry.step_number,
      entry.maker_prompt,
      entry.maker_output,
      JSON.stringify(entry.checker_commands),
      JSON.stringify(entry.checker_results),
      entry.verification_status,
      entry.retry_count,
    );
    return Number(result.lastInsertRowid);
  }

  logSupervisorEvent(event: SupervisorEvent): number {
    const stmt = this.db.prepare(`
      INSERT INTO supervisor_events (loop_number, step_number, rule, event, source_panel, target_panel, details)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const result = stmt.run(
      event.loop_number,
      event.step_number,
      event.rule,
      event.event,
      event.source_panel,
      event.target_panel,
      event.details,
    );
    return Number(result.lastInsertRowid);
  }

  getLoopSteps(loopNumber?: number): Record<string, unknown>[] {
    if (loopNumber !== undefined) {
      return this.db.prepare('SELECT * FROM loop_steps WHERE loop_number = ? ORDER BY id').all(loopNumber) as Record<string, unknown>[];
    }
    return this.db.prepare('SELECT * FROM loop_steps ORDER BY id').all() as Record<string, unknown>[];
  }

  getSupervisorEvents(loopNumber?: number): Record<string, unknown>[] {
    if (loopNumber !== undefined) {
      return this.db.prepare('SELECT * FROM supervisor_events WHERE loop_number = ? ORDER BY id').all(loopNumber) as Record<string, unknown>[];
    }
    return this.db.prepare('SELECT * FROM supervisor_events ORDER BY id').all() as Record<string, unknown>[];
  }

  getStepDetail(loop: number, step: number): Record<string, unknown> | undefined {
    return this.db.prepare('SELECT * FROM loop_steps WHERE loop_number = ? AND step_number = ?').get(loop, step) as Record<string, unknown> | undefined;
  }

  exportCSV(tableName: 'loop_steps' | 'supervisor_events'): string {
    const rows = this.db.prepare(`SELECT * FROM ${tableName} ORDER BY id`).all() as Record<string, unknown>[];
    if (rows.length === 0) return '';
    const headers = Object.keys(rows[0]);
    const lines = [
      headers.join(','),
      ...rows.map(row =>
        headers.map(h => {
          const val = String(row[h] ?? '');
          return val.includes(',') || val.includes('"') || val.includes('\n')
            ? `"${val.replace(/"/g, '""')}"`
            : val;
        }).join(','),
      ),
    ];
    return lines.join('\n');
  }

  close(): void {
    this.db.close();
  }
}
