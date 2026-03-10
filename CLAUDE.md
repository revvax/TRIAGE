# TRIAGE — Triple Automated Guarded Execution

## Was ist TRIAGE?
Eine Electron-Desktop-App die das Maker-Checker-Prinzip für KI-gestütztes Programmieren umsetzt.
Drei Panels: Claude AI (Orchestrator), Maker-Terminal (Claude Code), Checker-Terminal (deterministisch).
Eine Aufsichtsbehörde (Supervisor) überwacht jeden Datentransfer mit sechs Regeln.

## Kernprinzip
Der Maker schreibt Code, sieht nie die Verifikation.
Der Checker liest Code, kann nie schreiben.
Claude AI sieht alles, führt selbst nichts aus.
Die Aufsichtsbehörde stoppt bei jeder Regelverletzung.

## Architektur
```
┌──────────────── SUPERVISOR BAR (R1-R6) ─────────────────┐
├──────────────┬────────────────┬─────────────────────────┤
│  CLAUDE AI   │  MAKER         │  CHECKER                │
│  (Panel L)   │  (Panel M)     │  (Panel R)              │
│  API-Chat    │  Claude Code   │  Nur: cat,grep,diff,    │
│  Orchestriert│  Schreibt Code │  git,rg,tree,ast-grep   │
└──────────────┴────────────────┴─────────────────────────┘
```

## Die sechs Regeln der Aufsichtsbehörde
- R1 ACK: Jede Message braucht SHA-256 Hash-Bestätigung vom Empfänger
- R2 CLR: Terminal-Buffer wird vor jeder neuen Injection gelöscht
- R3 RvL: Rechts vor Links — Checker hat Vorfahrt, Links wartet immer
- R4 /clear: AI-Konversation wird vor jeder Rückgabe komplett gelöscht, selbsttragender Payload
- R5 Split: Bei Token-Limit >80% wird der Prompt automatisch geteilt
- R6 FAIL-Stopp: Bei Checker-FAIL frieren alle Queues ein bis Korrektur bestätigt

## Der Loop
1. User gibt Idee in Claude AI ein
2. AI zerlegt in Schritte, generiert Maker-Prompt
3. Prompt → [Supervisor: RvL→CLR→ACK] → Maker-Terminal
4. Maker produziert → Output geparst → CheckerCommandFactory generiert Prüfbefehle
5. Befehle → [Supervisor: RvL→CLR→ACK] → Checker-Terminal (nur Whitelist-Commands)
6. Checker-Ergebnis → ReportGenerator → Verification Report
7. Report → [Supervisor: R4-/clear→RvL→CLR→ACK] → Claude AI
8. AI analysiert → nächster Schritt oder Korrektur
9. Loop wiederholt bis COMPLETE oder maxLoops

## Tech-Stack
- Electron (Desktop-Shell + IPC)
- xterm.js + node-pty (Terminal-Emulation)
- Anthropic Messages API (AI-Orchestration, Model: claude-sonnet-4-20250514)
- SQLite via better-sqlite3 (Audit-Trail)
- electron-store (Persistenz)
- TypeScript strict mode

## Projektstruktur
```
src/main/           — Electron Main Process
  index.ts          — Wiring aller Module
  supervisor.ts     — Aufsichtsbehörde (R1-R6)
  terminal-manager.ts — node-pty Verwaltung + Marker-Erkennung
  message-bus.ts    — Zentraler Bus, alles durch Supervisor
  loop-controller.ts — State Machine (IDLE→PLANNING→EXECUTING→CHECKING→ANALYZING)
  conversation-manager.ts — AI-Konversation + R4 self-contained Payloads
  claude-api.ts     — Anthropic API Client + Streaming
  checker-command-factory.ts — Whitelist/Blacklist + Command-Generierung
  report-generator.ts — Verification Reports
  audit-trail.ts    — SQLite Logging
  auth-manager.ts   — API-Key + Claude CLI Auth
  repo-manager.ts   — Git Safety (Branches, Stash, Rollback)
  ipc-bridge.ts     — IPC Main↔Renderer
  preload.ts        — Context-Isolation Security
  tests/            — Smoke + Stress Tests

src/renderer/       — Electron Renderer Process
  index.html + styles.css — 4-Zonen-Layout
  renderer.ts       — Wiring aller UI-Module
  terminal-ui.ts    — xterm.js Integration
  ai-panel.ts       — Chat-UI mit Markdown + Slash-Commands
  supervisor-ui.ts  — Status-Bar + Datenflusspfeile + RvL-Ampel
  context-manager.ts — CLR-Protokoll Empfängerseite
  ack-responder.ts  — ACK-Protokoll Empfängerseite
  ipc-client.ts     — IPC Client

src/shared/         — Gemeinsame Typen + Konstanten
  types.ts          — Alle Interfaces (BusMessage, SupervisorState, etc.)
  constants.ts      — Channels, Timeouts, Whitelist/Blacklist, Farben
```

## Farben
- Background: #1a1714, Borders: #2d2820, Text: #f5f0eb
- AI: #8e7cc3 (Violett), Maker: #c4956a (Kupfer), Checker: #7a9e7e (Grün)
- Supervisor: #e8c46a (Gold), Error: #e07a5f (Rot)

## Wichtige Konventionen
- Jede Message geht durch den Supervisor. Kein Direktversand.
- Checker darf NUR Whitelist-Commands ausführen. Doppelte Prüfung (Factory + Supervisor).
- Terminal-Output-Erkennung via Marker: ___TRIAGE_DONE_{exitCode}___
- TypeScript strict, keine any-Types, keine TODOs im Code.
- Audit-Trail in .maker-checker/audit.db (SQLite).
- Git-Safety: Automatischer Branch triage/loop-{timestamp} vor jedem Loop.

## Slash-Commands
/connect [path], /disconnect, /pause, /resume, /abort, /audit, /test smoke, /test stress

## Verknüpfte Dokumente
- → CLAUDE-PROTOCOL.md (Entwicklungsprotokoll mit Fehlern und Lösungen)
- → CLAUDE-SKILLS.md (Best Practices und gelernte Lektionen)
