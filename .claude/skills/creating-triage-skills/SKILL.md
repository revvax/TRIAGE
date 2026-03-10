---
name: creating-triage-skills
description: 'ALWAYS invoke when neuer TRIAGE-Skill erstellt wird, Skill-Template gebraucht wird, or Workflow als Skill formalisiert werden soll. Do NOT bestehende Skills ändern ohne explizite Anfrage.'
allowed-tools: Read, Write, Grep
---

# Creating TRIAGE Skills

Neue Skills speichern unter: `.claude/skills/<skill-name>/SKILL.md`

## Wann ein neuer Skill sinnvoll ist

Erstelle einen Skill wenn:
- Das Muster mindestens 3x aufgetreten ist
- Der Checker oder Supervisor spezifisches Kontextwissen braucht
- Es klare Prüf-Schritte und Erfolgs-Kriterien gibt
- Das Muster aus dem Reactive Learning promotet wurde

Kein Skill nötig für:
- Einmalige Aufgaben
- Allgemeines TypeScript/Electron-Wissen
- Dinge die in CLAUDE.md bereits stehen

## Skill-Erstellungs-Methode

1. **Beobachten.** Problem tritt auf, wird gelöst, Learning dokumentiert.
2. **Wiederholen.** Gleiches Muster, anderer Kontext.
3. **Extrahieren.** Was war der gemeinsame Kern?
4. **Formalisieren.** Skill schreiben mit Checker-Befehlen.
5. **Testen.** Frische Claude-Code-Session, nur mit Skill.

## SKILL.md Template

```markdown
---
name: verb-noun
description: 'ALWAYS invoke when [Trigger-Keywords]. Do NOT [Grenze].'
allowed-tools: Read, Grep, Bash(nur-whitelist-befehle)
---

# Skill-Titel

Ein Satz: Was tut dieser Skill und warum.

## Wann aktiv

Konkreter Trigger.

## Workflow

Nummerierte Schritte mit Checker-Befehlen.

## Bei FAIL

Eskalations-Pfad.

## Out of scope

Was dieser Skill NICHT tut.
```

## Qualitäts-Regeln

| Regel | Grenzwert |
|-------|-----------|
| SKILL.md Länge | Max 200 Zeilen |
| Description | Startet mit "ALWAYS invoke when" |
| Description | 3+ Trigger-Keywords |
| Description | Mindestens ein "Do NOT" |
| Description | Max 200 Zeichen |
| Name | Gerund-Form, kebab-case |
| allowed-tools | Nur Whitelist-Befehle |
| Checker-Befehle | Pflicht bei jedem Schritt |

## TRIAGE-spezifische Regeln

1. **Checker-Befehle sind Pflicht.** Kein Schritt ohne Beweis.
2. **Whitelist gilt.** Auch in Skills nur erlaubte Befehle.
3. **Supervisor-Integration.** Beschreibe welche Regeln (R1-R6) relevant sind.
4. **Audit-Trail.** Skill-Aktivierung wird in SQLite geloggt.
5. **Kein Vertrauen.** Der Maker behauptet, der Checker beweist.

## Promotion-Pfad

```
1x Problem → learnings.md Eintrag
2x gleiches Muster → constants.ts Regel
3x gleiches Muster → eigener Skill
```

## Checkliste vor Aktivierung

- [ ] Description startet mit "ALWAYS invoke when"
- [ ] 3+ Trigger-Keywords vorhanden
- [ ] Mindestens ein "Do NOT"
- [ ] Unter 200 Zeichen
- [ ] allowed-tools definiert, nur Whitelist
- [ ] Jeder Schritt hat Checker-Befehl
- [ ] Nur TRIAGE-spezifisches Wissen
- [ ] Unter 200 Zeilen

## Nach der Erstellung

1. Testen mit frischer Session.
2. Output bewerten.
3. CLAUDE.md aktualisieren wenn Kern-Workflow.
