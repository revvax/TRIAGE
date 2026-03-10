import { execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

interface UncommittedStatus {
  hasChanges: boolean;
  files: string[];
}

interface RepoInfo {
  name: string;
  branch: string;
  remote?: string;
}

export class RepoManager {
  private repoPath: string;

  constructor(repoPath: string) {
    const gitDir = path.join(repoPath, '.git');
    if (!fs.existsSync(gitDir)) {
      throw new Error(`Not a git repository: ${repoPath}`);
    }
    this.repoPath = repoPath;
  }

  private exec(command: string): string {
    return execSync(command, {
      cwd: this.repoPath,
      encoding: 'utf-8',
      stdio: 'pipe',
    }).trim();
  }

  // ── 1. createSafetyBranch ───────────────────────────────────────────
  async createSafetyBranch(): Promise<string> {
    const branchName = `triage/loop-${Date.now()}`;
    this.exec(`git checkout -b ${branchName}`);
    return branchName;
  }

  // ── 2. checkUncommittedChanges ──────────────────────────────────────
  async checkUncommittedChanges(): Promise<UncommittedStatus> {
    const output = this.exec('git status --porcelain');
    if (!output) {
      return { hasChanges: false, files: [] };
    }
    const files = output
      .split('\n')
      .map((line) => line.slice(3).trim())
      .filter(Boolean);
    return { hasChanges: true, files };
  }

  // ── 3. stashChanges ─────────────────────────────────────────────────
  async stashChanges(message: string): Promise<void> {
    this.exec(`git stash push -m "${message}"`);
  }

  // ── 4. rollback ─────────────────────────────────────────────────────
  async rollback(branchName: string): Promise<void> {
    const original = this.exec('git rev-parse --abbrev-ref HEAD@{-1}') || 'main';
    this.exec(`git checkout ${original}`);
    this.exec(`git branch -D ${branchName}`);
  }

  // ── 5. getCurrentBranch ─────────────────────────────────────────────
  async getCurrentBranch(): Promise<string> {
    return this.exec('git branch --show-current');
  }

  // ── 6. getRepoInfo ─────────────────────────────────────────────────
  async getRepoInfo(): Promise<RepoInfo> {
    const name = path.basename(this.repoPath);
    const branch = await this.getCurrentBranch();

    let remote: string | undefined;
    try {
      remote = this.exec('git remote get-url origin');
    } catch {
      // no remote configured
    }

    return { name, branch, remote };
  }
}
