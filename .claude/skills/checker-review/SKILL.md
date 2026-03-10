---
name: checker-review
description: 'ALWAYS invoke when Maker-Terminal Output vorliegt, Verification nötig ist, Checker-Commands generiert werden, or Code-Prüfung ansteht. Do NOT ausführen von Commands die nicht auf der Whitelist stehen.'
allowed-tools: Read, Grep, Bash(cat|ls|find|grep|rg|wc|diff|git|head|tail|stat|file|md5sum|sha256sum|jq|tree|test|echo|node --check|ast-grep)
---

# Checker Review — Deterministische Verifikation

Prüft jeden Maker-Output mit ausschließlich deterministischen Shell-Befehlen.
Kein AI-Urteil, keine Interpretation. Nur Fakten.

## Wann aktiv

Nach jedem Maker-Durchlauf. Der Maker behauptet, er hat etwas erstellt oder geändert.
Dieser Skill beweist oder widerlegt das.

## Prüf-Dimensionen (in dieser Priorität)

### 1. Existenz (Critical)

Existiert das, was der Maker behauptet hat?

```bash
test -f <datei> && echo "PASS" || echo "FAIL"
wc -l <datei>
```

Erwartung: Datei existiert, Zeilenzahl > 1.
Bei 1 Zeile: Maker hat Platzhalter erstellt statt echten Code. → R6 FAIL.

### 2. Inhalt (Critical)

Enthält die Datei die versprochenen Strukturen?

```bash
grep -c "class KlassenName" <datei>
grep -c "function FunktionsName" <datei>
grep -c "export" <datei>
```

Erwartung: Jeder grep zeigt 1 oder mehr.
Bei 0: Maker hat die Struktur nicht implementiert. → R6 FAIL.

### 3. Syntax (High)

Kompiliert der Code fehlerfrei?

```bash
node --check <datei.js>
node --check <datei.ts>
```

Erwartung: Exit-Code 0, kein Output.
Bei Fehler: Syntax-Problem. → R6 FAIL mit Fehlertext.

### 4. Vollständigkeit (High)

Keine Platzhalter im Code?

```bash
grep -c "TODO" <datei>
grep -c "not implemented" <datei>
grep -c "placeholder" <datei>
```

Erwartung: Alle zeigen 0.
Bei > 0: Maker hat unfertige Arbeit abgeliefert. → R6 FAIL.

### 5. Struktur (Medium)

```bash
tree -I node_modules --dirsfirst -L 3
git status --short
git diff --stat
```

### 6. Abhängigkeiten (Medium)

```bash
jq ".dependencies" package.json
jq ".devDependencies" package.json
```

### 7. Pattern-Match (bei spezifischen Anforderungen)

```bash
rg "pattern" <datei>
ast-grep -p 'function $NAME($PARAMS) { $$$ }' <datei>
```

## Whitelist-Enforcement

Erlaubt: cat, ls, find, grep, rg, wc, diff, git status/log/diff/show,
head, tail, stat, file, md5sum, sha256sum, jq, tree, test, echo,
node --check, ast-grep.

Verboten: rm, mv, cp, mkdir, touch, npm, npx, node (ohne --check),
claude, curl, wget, pip, apt, brew, chmod, chown, sudo, kill.

Ein verbotener Befehl wird SOFORT blockiert. Kein Ausnahmefall.

## Output-Format

```
## Checker Report: <Datei/Schritt>

### PASS / FAIL / PARTIAL

| Check         | Command              | Erwartung | Ergebnis | Status |
|---------------|----------------------|-----------|----------|--------|
| file_exists   | test -f src/x.ts     | exists    | exists   | PASS   |
| has_class     | grep -c "class X"    | 1         | 1        | PASS   |
| no_todos      | grep -c "TODO"       | 0         | 0        | PASS   |
| syntax        | node --check x.ts    | exit 0    | exit 0   | PASS   |
```

## Bei FAIL

Sofort R6 aktivieren. Alle Queues einfrieren.
FAIL-Report enthält exakt: Was erwartet wurde, was tatsächlich da ist, welcher Befehl das beweist.

## Out of scope

- Code-Interpretation oder Bewertung der Logik
- Ausführen von Code (nur Syntax-Check erlaubt)
- Ändern von Dateien
