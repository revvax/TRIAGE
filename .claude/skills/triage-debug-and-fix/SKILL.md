---
name: triage-debug-and-fix
description: 'ALWAYS invoke when Checker FAIL meldet, R6 aktiviert wird, Korrektur-Loop startet, or Diskrepanz zwischen Maker-Behauptung und Checker-Ergebnis. Do NOT Scope erweitern über den identifizierten FAIL hinaus.'
allowed-tools: Read, Grep, Bash(cat|ls|find|grep|rg|wc|diff|git|head|tail|jq|tree|test|echo)
---

# TRIAGE Debug and Fix — R6 FAIL-Behandlung

Wird aktiv wenn der Checker einen FAIL meldet.
Alles andere stoppt. Dieser FAIL hat absolute Priorität.

## Phase 1: FAIL verstehen

1. **Report lesen.** Welcher Check hat FAIL gemeldet? Welcher Befehl, welches Ergebnis?
2. **Maker-Behauptung prüfen.** Was hat der Maker behauptet zu tun?
3. **Tatsächlichen Zustand ermitteln.** Was sagt der Checker wirklich?
4. **Hypothese formulieren.** Eine klare, testbare Vermutung.

Drei häufigste FAIL-Kategorien in TRIAGE:

| Kategorie | Beispiel | Typische Ursache |
|-----------|---------|-----------------|
| Datei fehlt | test -f → FAIL | Maker hat im falschen Ordner gearbeitet |
| Datei leer | wc -l → 1 | Maker hat nicht überschrieben |
| Inhalt falsch | grep -c → 0 | Maker hat andere Struktur gewählt |

## Phase 2: Hypothese verifizieren

1. **Beweisführung nur mit Checker-Befehlen.**
   ```bash
   cat <datei> | head -30
   ls -la <pfad>
   find src -name "<datei>"
   git diff <datei>
   ```

2. **Confidence bewerten.**
   - High: Checker-Beweis ist eindeutig.
   - Medium: Inhalt vorhanden aber anders als erwartet.
   - Low: Nur Vermutung, kein harter Beweis.

3. **Bei Low Confidence:** Zurück zu Phase 1 mit neuer Hypothese.

## Phase 3: Korrektur-Prompt erstellen

Der Korrektur-Prompt an den Maker muss enthalten:

1. **Was der Maker behauptet hat.** "Du sagtest, du hast X erstellt."
2. **Was der Checker bewiesen hat.** "Der Checker zeigt: Y ist der tatsächliche Zustand."
3. **Exakte Anweisung.** "Überschreibe Datei Z KOMPLETT mit folgendem Inhalt..."
4. **Kein Interpretationsspielraum.** Je exakter, desto weniger Halluzination.

Verboten im Korrektur-Prompt:
- "Prüfe ob..." (Maker prüft nicht, Maker macht)
- "Falls nötig..." (Es ist nötig, sonst wäre kein FAIL)
- "Kannst du..." (Es ist eine Anweisung, keine Bitte)

## Phase 4: Korrektur verifizieren

1. Maker führt Korrektur aus.
2. Checker prüft erneut — exakt dieselben Befehle wie beim FAIL.
3. PASS → R6 deaktivieren, Queues auftauen, weiter.
4. Erneut FAIL → retryCount++. Max 3 Retries.
5. Nach 3 Retries → Eskalation an User. Loop pausiert.

## Reactive Learning (nach jedem gelösten FAIL)

### Schritt 1: Wiederholungs-Check

Könnte dieser FAIL in einem anderen Kontext erneut auftreten?

### Schritt 2: Learning festhalten

Dokumentiere in .maker-checker/learnings.md:

```
Problem: [Was ist passiert — ein Satz]
Ursache: [Warum — ein Satz]
Prävention: [Welche Regel verhindert Wiederholung — ein Satz]
```

### Schritt 3: Promotion

| Häufigkeit | Aktion |
|-----------|--------|
| 1. Mal | Eintrag in learnings.md |
| 2. Mal gleiches Muster | Neue Checker-Regel in constants.ts |
| 3. Mal | Eigener Skill |

## Out of scope

- Scope-Erweiterung über den FAIL hinaus
- Refactoring von Code der nicht am FAIL beteiligt ist
- Architektur-Änderungen
