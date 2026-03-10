# TRIAGE — Skills & Best Practices

## Skill 1: Claude Code steuern

### Dateien überschreiben
Claude Code überspringt existierende Dateien. Es liest sie, sieht "hat Inhalt" und behauptet Korrektheit.
- IMMER "Überschreibe KOMPLETT" im Prompt verwenden
- "Ignoriere den bestehenden Inhalt" explizit sagen
- Nie darauf vertrauen dass Claude Code selbst erkennt ob der Inhalt stimmt

### Arbeitsverzeichnis sicherstellen
Claude Code arbeitet manchmal im falschen Ordner. Dateien landen im Home statt im Projekt.
- Jeden Prompt mit "Arbeite in /absoluter/pfad/" beginnen
- Nach Erstellung: Im Checker-Terminal `ls /pfad/datei` prüfen
- Bei Claude Code: /cd zum Projektordner als ersten Befehl

### Exakter Code vs. Beschreibung
Beschreibungen führen zu Interpretationsspielraum. Claude Code implementiert dann etwas Ähnliches, aber nicht Identisches.
- Bei kritischen Dateien: Exakten Code im Prompt mitgeben
- Bei weniger kritischen: Beschreibung reicht, aber Checker prüft
- Faustregel: Supervisor, Types, Constants → exakter Code. UI-Dateien → Beschreibung OK.

### Write-Errors erkennen
Claude Code meldet manchmal "Error writing file" und tut dann so als wäre alles in Ordnung.
- Nach jedem Maker-Prompt: `wc -l` auf die erstellte Datei
- 1 Zeile = leere Datei mit Kommentar = Claude Code hat nicht geschrieben
- Prompt wiederholen mit "Die Datei ist leer/falsch, erstelle sie NEU"

---

## Skill 2: Checker-Befehle richtig einsetzen

### zsh-Kompatibilität
Die Checker-Befehle aus den Prompt-Plänen sind für automatische Ausführung gedacht. In zsh manuell:
- Jeden Befehl EINZELN eingeben, nie als Block kopieren
- Pipe-Zeichen in grep: `grep -c "wort1\|wort2"` funktioniert in zsh nicht zuverlässig
- Stattdessen: `grep -E -c "wort1|wort2"` oder zwei separate grep-Befehle
- Klammern, Anführungszeichen und Sonderzeichen vermeiden
- Kein `&&` mit `echo "PASS: text"` in komplexen Ketten

### Falsche Alarme erkennen
Manchmal meldet der Checker FAIL, obwohl der Code korrekt ist.
- Häufigste Ursache: Code nutzt Konstante (IPC_CHANNELS.TERMINAL_INPUT) statt String-Literal ("terminal:input")
- Gegenprüfung: `grep "teilbegriff" datei` ohne -c zeigt die tatsächliche Zeile
- `cat datei | head -50` zeigt den echten Inhalt
- Nicht blind dem Checker-Ergebnis vertrauen, sondern verstehen warum FAIL

### Reihenfolge einhalten
Checker-Befehle nur NACH dem Maker-Prompt ausführen.
- Erst Maker-Prompt an Claude Code geben
- Warten bis Claude Code fertig ist
- Dann Checker im separaten Terminal
- Bei FAIL: Claude Code den Fehler zeigen und korrigieren lassen

---

## Skill 3: Projektstruktur verwalten

### Verzeichnis-Konvention
```
/Users/malvin/Desktop/TRIAGE/     ← Projektroot
  src/main/                        ← Electron Main Process
  src/renderer/                    ← Electron Renderer
  src/shared/                      ← Gemeinsame Types + Constants
  .maker-checker/audit.db          ← SQLite Audit-Trail (wird zur Laufzeit erstellt)
```

### Dateien prüfen nach Erstellung
Standard-Prüfkette für jede neue Datei:
```bash
cd /Users/malvin/Desktop/TRIAGE
test -f src/pfad/datei.ts && echo "EXISTS" || echo "MISSING"
wc -l src/pfad/datei.ts                    # Erwartete Zeilenzahl
grep -c "class KlassenName" src/pfad/datei.ts  # Kerninhalt
```

### TypeScript-Kompilierung
`npx tsc --noEmit` kann hängen wenn Dependencies fehlen.
- Erst: `npm install` sicherstellen
- Einzelne Dateien prüfen: `npx tsc --noEmit src/pfad/datei.ts`
- Bei Timeout: Ctrl+C, dann alternatives Prüfen mit grep

---

## Skill 4: Der Maker-Checker-Workflow (manuell)

### Bis TRIAGE fertig ist, arbeiten wir manuell so:
1. Maker-Prompt aus dem Artifact kopieren
2. An Claude Code im Terminal geben
3. Warten bis fertig (auf den ❯ Prompt)
4. Im separaten Terminal: `cd /Users/malvin/Desktop/TRIAGE`
5. Checker-Befehle EINZELN eingeben
6. Alle PASS → Schritt abhaken
7. Ein FAIL → Claude Code den Fehler zeigen, korrigieren lassen, Checker nochmal

### Häufige Fehlerursachen und Fixes
| Problem | Ursache | Fix |
|---------|---------|-----|
| "No such file" | Falsches Verzeichnis | `cd /Users/malvin/Desktop/TRIAGE` |
| Datei hat 1 Zeile | Claude Code hat nicht geschrieben | "Überschreibe KOMPLETT" |
| grep findet nichts | String-Literal vs. Konstante | `grep "teilbegriff"` ohne -c |
| Terminal hängt | npx tsc oder Block-Eingabe | Ctrl+C, einzeln eingeben |
| Claude Code sagt "existiert bereits" | Liest statt schreibt | "Ignoriere bestehenden Inhalt" |

---

## Skill 5: Die sechs Supervisor-Regeln testen

### R1 ACK — Zustellbestätigung
Prüfe: `grep -c "computeHash" src/main/supervisor.ts`
Prüfe: `grep -c "escalation" src/main/supervisor.ts`
Funktion: Hash-Vergleich nach jeder Zustellung. 3 Retries mit Backoff.

### R2 CLR — Context-Clearing
Prüfe: `grep -c "clear-panel" src/main/supervisor.ts`
Funktion: Buffer löschen vor jeder neuen Message. Force-Clear bei Timeout.

### R3 RvL — Rechts vor Links
Prüfe: `grep -c "checkRvL" src/main/supervisor.ts`
Prüfe: `grep -c "processQueue" src/main/supervisor.ts`
Funktion: FIFO-Queue wenn Empfänger busy. Absender wartet.

### R4 /clear — AI-Reset
Prüfe: `grep -c "executeR4Clear" src/main/supervisor.ts`
Funktion: Konversation komplett löschen vor jeder AI-Rückgabe.

### R5 Split — Context-Overflow
Prüfe: `grep -c "handleContextOverflow" src/main/loop-controller.ts`
Funktion: Prompt automatisch teilen bei >80% Token-Limit.

### R6 FAIL-Stopp
Prüfe: `grep -c "activateR6" src/main/supervisor.ts`
Funktion: Alle Queues einfrieren bei FAIL. Korrektur-Loop mit Priorität.

---

## Skill 6: Artifacts erstellen

### Größenbegrenzung
- JSX-Artifacts unter 800 Zeilen halten
- Bei >800 Zeilen: In mehrere Dateien aufteilen
- Getestet: 3419 Zeilen → Artifact kaputt. 586+641 Zeilen → funktioniert.

### Dateinamen-Konvention
- triage-master-plan.jsx — Architektur-Übersicht
- triage-prompts-teil1.jsx — Maker-Checker Prompts Phase 1-5
- triage-prompts-teil2.jsx — Maker-Checker Prompts Phase 6-12

---

## Verknüpfungen
- → CLAUDE.md (Projektbeschreibung)
- → CLAUDE-PROTOCOL.md (Entwicklungsprotokoll)
