# TRIAGE — Entwicklungsprotokoll

## Projektstart: 9. März 2026

### Entstehung
Ausgangspunkt: Beim Programmieren mit Claude Code entstehen häufig Halluzinationen und Kontextverlust.
Das Maker-Checker-Prinzip aus dem Finanzwesen wurde als Lösung adaptiert.
Recherche ergab: Kein existierendes Open-Source-Tool setzt dieses Prinzip für KI-Coding um.

### Namensfindung
Name TRIAGE gewählt. Kommt von französisch "trier" (sortieren/prüfen).
Enthält TRI — drei Panels, drei Sicherheitsstufen.
Medizinischer Beiklang: Präzision bei der Einordnung.

---

## Phase 1: Zwei Prompt-Pläne erstellt (9. März)

### Plan 1: maker-checker-prompt-plan.jsx
- React-Artifact mit 8 Phasen
- Fokus auf Architektur: Electron Shell, IPC-Bus, ClipboardBus, Output-Parser
- Jede Phase mit aufklappbaren Prompts und Datenfluss-Diagramm

### Plan 2: triage-prompt-plan.md
- Markdown mit 14 Prompts
- Fokus auf Reihenfolge: Manuell-erst-dann-automatisch
- Konkreter Smoke-Test am Ende
- Marker-basiertes Output-Capturing als Kernlösung

### Erkenntnis
Beide Pläne hatten eine Lücke: Keine Instanz überwacht die Datenübergabe zwischen Panels.

---

## Phase 2: Master-Plan v3 mit Aufsichtsbehörde (10. März)

### Kombinierter Plan
- 10 Phasen, 19 Prompts
- NEU: Supervisor-Engine als Middleware-Layer
- Drei Regeln: ACK, CLR, RvL (Rechts vor Links)
- Supervisor-Bar als UI-Element oben

### Maker-Checker Prompt-Paare erstellt
- 22 Prompt-Paare in 12 Phasen
- Jedes Paar: Maker-Prompt + deterministische Checker-Befehle
- Erste Version als einzelne JSX-Datei: 3419 Zeilen → Artifact kaputt

### FEHLER #1: Artifact zu groß
- Problem: Eine JSX-Datei mit 3419 Zeilen → Rendering fehlgeschlagen
- Lösung: Aufgeteilt in Teil 1 (Phase 1-5, 586 Zeilen) und Teil 2 (Phase 6-12, 641 Zeilen)
- Lektion: JSX-Artifacts unter 800 Zeilen halten

---

## Phase 3: Implementierung beginnt (10. März)

### Schritt 1.1 + 1.2: Projekt-Setup + Layout
- Erfolgreich erstellt
- Keine Probleme

### FEHLER #2: Schritt 1.3 — Claude Code überschreibt nicht
- Problem: types.ts und constants.ts existierten als leere Platzhalter (je 1 Zeile Kommentar)
- Claude Code las die Dateien, sah "existiert" und behauptete "match your specification exactly"
- Checker bewies: Alle grep-Befehle zeigten 0 Treffer
- Lösung: Expliziter Prompt "Überschreibe KOMPLETT, ignoriere bestehenden Inhalt"
- Lektion: Wenn Dateien existieren, MUSS der Prompt "überschreibe" enthalten. Claude Code überspringt sonst.

### FEHLER #3: Checker-Befehle als Block in zsh
- Problem: Mehrzeilige Checker-Blöcke aus dem Artifact in zsh eingefügt → Terminal hängt
- zsh-Fehler: "bad pattern", "parse error near )", Sonderzeichen-Probleme
- Lösung: Jeden Befehl einzeln eingeben, nicht als Block kopieren
- Lektion: Checker-Befehle sind für das fertige TRIAGE-System (automatisch). Manuell: immer einzeln.

### FEHLER #4: Falsches Arbeitsverzeichnis
- Problem: Claude Code arbeitete in /Users/malvin (Home), nicht in /Users/malvin/Desktop/TRIAGE
- Dateien wurden irgendwohin erstellt, aber nicht ins Projekt
- Projekt-Ordner war leer obwohl Claude Code "alles fertig" meldete
- find-Befehle fanden die Dateien nicht (oder nur in node_modules)
- Lösung: Explizit /cd oder "Arbeite in /Users/malvin/Desktop/TRIAGE" im Prompt
- Lektion: IMMER am Anfang jedes Prompts den absoluten Pfad angeben.

### FEHLER #5: supervisor.ts nicht erstellt
- Problem: Claude Code erhielt Prompt für Phase 2.1, meldete Erfolg
- Checker: "No such file or directory"
- Ursache: Entweder falsches Verzeichnis oder Write-Error den Claude Code nicht gemeldet hat
- Lösung: Kompletten Code direkt im Prompt mitgeben (204 Zeilen), nicht als Beschreibung
- Lektion: Bei kritischen Dateien den EXAKTEN Code im Prompt mitliefern. Beschreibungen führen zu Interpretationsspielraum.

### FEHLER #6: Falsche Alarme im Checker
- Problem: grep-Befehle mit Pipe-Zeichen (\|) für ODER-Suche funktionieren in zsh nicht wie erwartet
- Beispiel: grep -c "sha256\|createHash" → Findet nichts obwohl sha256 vorhanden
- Lösung: grep -E (Extended Regex) nutzen, oder separate grep-Befehle
- Lektion: Checker-Befehle müssen zsh-kompatibel sein. Kein \| ohne grep -E.

---

## Phase 4: Erweiterte Regeln R4, R5, R6 (10. März)

### R4: Mandatory /clear vor AI-Rückgabe
- Anlass: Claude AI halluziniert auf Basis von altem Kontext
- Lösung: Konversation vor jeder Rückgabe löschen, selbsttragender Payload
- Jede Nachricht enthält: System-Prompt + aktueller Schritt + User-Idee + Maker-Output + Checker-Report

### R5: Automatisches Context-Splitting
- Anlass: "Compact Context" in Claude Code → Qualitätsverlust
- Lösung: Token-Schätzung vor dem Senden, bei >80% automatisch in 2 Prompts teilen
- Rekursiv: Falls Split auch zu groß → erneut teilen, max 3 Ebenen

### R6: Sofort-Stopp bei Checker-FAIL
- Anlass: Bei FAIL darf nichts anderes weiterlaufen
- Lösung: Alle Queues einfrieren, BLOCKED-Status, Korrektur-Loop mit Priorität
- Erst bei PASS: Queues auftauen, normale Verarbeitung fortsetzen

---

## Aktueller Stand: Phase 10.2 erreicht

### Fertige Module (verifiziert via Checker)
- src/shared/types.ts (96 Zeilen) ✅
- src/shared/constants.ts (85 Zeilen) ✅
- src/main/index.ts ✅
- src/main/ipc-bridge.ts (34 Zeilen) ✅
- src/main/preload.ts ✅
- src/main/supervisor.ts (400 Zeilen) ✅
- src/main/auth-manager.ts ✅
- src/main/terminal-manager.ts ✅
- src/main/message-bus.ts ✅
- src/main/output-parser.ts ✅
- src/main/checker-command-factory.ts ✅
- src/main/claude-api.ts ✅
- src/main/conversation-manager.ts ✅
- src/main/loop-controller.ts ✅
- src/main/report-generator.ts ✅
- src/main/audit-trail.ts ✅
- src/main/repo-manager.ts ✅
- src/renderer/index.html + styles.css ✅
- src/renderer/renderer.ts ✅
- src/renderer/terminal-ui.ts ✅
- src/renderer/ai-panel.ts ✅
- src/renderer/supervisor-ui.ts ✅
- src/renderer/context-manager.ts ✅
- src/renderer/ack-responder.ts (43 Zeilen) ✅
- src/renderer/ipc-client.ts ✅

### Offene Schritte
- R4, R5, R6 Implementierung (Prompts bereit)
- Phase 11: Smoke + Stress Tests
- Phase 12: Finaler Vollständigkeitscheck
- Electron Build + erster echter Test

---

## Verknüpfungen
- → CLAUDE.md (Projektbeschreibung)
- → CLAUDE-SKILLS.md (Best Practices)
- → triage-prompts-teil1.jsx (Maker-Checker Prompts Phase 1-5)
- → triage-prompts-teil2.jsx (Maker-Checker Prompts Phase 6-12)
- → triage-master-plan.jsx (Architektur-Übersicht)
