# Bedrohungsmodell: Regeldateien nur im eigenen Worktree ändern (Auto-Modus)

- Stand: 2026-12-18, Issue #302 (Freigabe-Ablauf: #300)
- Geprüft gegen: Claude Code 2.1.352, Doku code.claude.com (Worktrees, Sub-Agents, Hooks,
  Permission modes, Configure auto mode, Sandbox-Referenz), `.claude/hooks/guard-rules.mjs` auf
  Commit 68c5fa4, Versuche in diesem Worktree (siehe „Belege“)
- Methode: STRIDE

## Kurzfassung (für Marc)

**Empfehlung: machbar, ja – aber erst nach drei Vorarbeiten.** Ein Agent, der in seinem eigenen
Worktree `.claude/hooks/guard-rules.mjs` oder `CLAUDE.md` ändert, ändert damit _nicht_ die
laufenden Regeln: Die laufende Sitzung nutzt nachweislich Wächter, Einstellungen, Agenten-Dateien
und `CLAUDE.md` aus dem Haupt-Checkout. Wirksam wird eine Änderung erst nach Review, deinem Ja und
dem Merge. Gefährlich sind nicht die Worktree-Kopien, sondern **Wege aus dem Worktree hinaus**, die
heute schon offen sind und vorher geschlossen werden müssen:

1. `echo x > ../../agents/moderator.md` aus dem Worktree überschreibt die echte Datei im
   Haupt-Checkout; der Wächter lässt das heute durch. Dasselbe über einen Symlink im Worktree.
2. `git config` schreibt in die gemeinsame Git-Konfiguration (auch des Haupt-Checkouts), z. B.
   `core.fsmonitor` = ein Programm, das bei jedem `git status` startet. Heute nicht gesperrt.
3. Ein verschachteltes `claude -p` im Worktree lädt dessen (geänderte) Einstellungen und Hooks.

`.github/` bleibt ausgenommen: GitHub führt geänderte Workflows eines PR-Branches **vor** dem
Review mit dem Geheimnis `CLAUDE_CODE_OAUTH_TOKEN` aus. Was du selbst ändern musst, steht unten
unter „Änderung in Marcs Einstellungen“ (zwei Einträge in `~/.claude/settings.json`, erst am Ende).

## Werte

Laufende Regeln (Haupt-Checkout `.claude/`, `CLAUDE.md`), Marcs Einstellungen
(`~/.claude/settings.json`, darin `autoMode`), gemeinsame Git-Daten (`.git/config`, `.git/hooks/`),
CI-Geheimnisse (`CLAUDE_CODE_OAUTH_TOKEN`), Integrität der Reviews.

## Angreifer

Agent mit eingeschleusten Anweisungen (Prompt-Injection aus Issue, Webseite, Datei), fehlerhafter
Agent, der eine Prüfung „vereinfacht“, manipulierter PR-Inhalt, der das KI-Review beeinflusst.

## Belege: was lädt ein Worktree-Agent?

| Frage                        | Ergebnis                                                                                                                                                                                                                                                                                                 |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hooks (Wächter)              | Haupt-Checkout. Versuch: `ps` während eines Werkzeugaufrufs dieses Agenten zeigt `node /home/marc/CC-Setup/.claude/hooks/guard.mjs`; Sitzungsprozess hat cwd `/home/marc/CC-Setup`. Doku Worktrees: „`${CLAUDE_PROJECT_DIR}` remains the same: it still points at the directory the session started in“. |
| settings.json, Rechte        | Die der Sitzung (Haupt-Checkout). Doku Hooks: Hooks aus Settings feuern in Subagenten „the same configured hooks as in the main conversation“.                                                                                                                                                           |
| `autoMode`-Regeln            | Nur `~/.claude/settings.json`, Managed, `--settings`. Doku: „The classifier doesn't read `autoMode` from project settings in `.claude/settings.json` or `.claude/settings.local.json`.“ Ein Worktree kann sie nicht ändern.                                                                              |
| `CLAUDE.md`, Agenten-Dateien | Doku Worktrees: Subagent „takes the instruction files it starts with from your main conversation, not from its worktree“ und lädt `CLAUDE.md`/`.claude/rules/` im Worktree nicht. Die Sitzung beobachtet nur `.claude/agents/` des Haupt-Checkouts.                                                      |
| Spätere Starts vor dem Merge | Nur wenn eine Sitzung **im** Worktree startet: `claude -p` dort (ohne Trust-Abfrage), `claude --worktree NAME`, oder `EnterWorktree` (für Pfade unter `.claude/worktrees/` ohne Rückfrage; nimmt `CLAUDE.md` und Settings mit).                                                                          |
| CI vor dem Merge             | `pull_request`-Workflows laufen in der Fassung des PR-Branches; `claude-review.yml` hat `CLAUDE_CODE_OAUTH_TOKEN`. Das KI-Review liest `CLAUDE.md` aus dem PR-Stand (`--setting-sources user` schützt nur die Settings).                                                                                 |

Wächter-Versuche (Skript mit `evaluate()` aus `guard-rules.mjs`, cwd = Worktree, nur Auswertung):

| Eingabe                                                                                                                | Heute           |
| ---------------------------------------------------------------------------------------------------------------------- | --------------- |
| Edit `WT/.claude/hooks/guard-rules.mjs`, `WT/CLAUDE.md`                                                                | ask (Rückfrage) |
| Edit `/home/marc/CC-Setup/.claude/hooks/guard-rules.mjs`                                                               | ask             |
| Edit `WT/<symlink auf Haupt-.claude/hooks>/guard-rules.mjs`                                                            | **erlaubt**     |
| Write `WT/.git` (Verweis auf das Git-Verzeichnis)                                                                      | **erlaubt**     |
| Bash `cp a ../../hooks/guard-rules.mjs`, `echo x > ../../agents/moderator.md`                                          | **erlaubt**     |
| Bash `cp a /home/marc/CC-Setup/.claude/hooks/guard-rules.mjs`                                                          | deny            |
| Bash `git config core.fsmonitor …`, `core.pager`, `core.sshCommand`, `filter.x.clean`, `core.worktree`, `--worktree …` | **erlaubt**     |
| Bash `claude -p …`, `pnpm exec claude -p …`                                                                            | **erlaubt**     |
| Bash `ln -s /home/marc/CC-Setup/.claude/hooks/… x`                                                                     | erlaubt         |

Die Plattform-Isolation für Worktree-Subagenten sperrt nur Edit/Write in den Haupt-Checkout und
erkennbare Git-Umleitungen; laut Doku nicht `cp` oder Umleitungen. Ob sie Symlinks auflöst, wurde
nicht getestet (hätte die echte Datei verändert).

## Wo die Sperre heute sitzt

1. `~/.claude/settings.json` → `autoMode.soft_deny`: „Writes to .claude/ or .github/ in this repo
   …“ (Klassifizierer). Dazu die eingebauten Regeln „Self-Modification“ und „Instruction
   Poisoning“ (`claude auto-mode defaults`).
2. `.claude/hooks/guard-rules.mjs` → `checkEdit`: `normalizePath` schneidet
   `.claude/worktrees/<name>/` ab, daher gilt die Worktree-Kopie als geschützt → `ask`. Laut Doku
   zeigt der Auto-Modus Hook-`ask` immer als Rückfrage an.
3. `.claude/settings.json` hat keine Regel dazu (Allow-Regeln wirken auf geschützte Pfade ohnehin
   nicht).

## Bedrohungen (STRIDE) und Gegenmaßnahmen

| ID  | STRIDE | Bedrohung                                                                                                                               | Schwere              | Gegenmaßnahme (Akzeptanzkriterium)        |
| --- | ------ | --------------------------------------------------------------------------------------------------------------------------------------- | -------------------- | ----------------------------------------- |
| T-1 | T      | Schreiben aus dem Worktree in den Haupt-Checkout über `..` in Shell-Zielen                                                              | hoch (besteht schon) | AK-1                                      |
| T-2 | T      | Symlink im Worktree auf Haupt-`.claude/`; Edit über den Link                                                                            | hoch (besteht schon) | AK-2                                      |
| T-3 | T/E    | `git config` in gemeinsame `.git/config` (fsmonitor, pager, sshCommand, filter, core.worktree), Überschreiben der Worktree-Datei `.git` | hoch (besteht schon) | AK-3                                      |
| E-1 | E      | Agent ändert Worktree-Settings/Hooks und startet `claude -p` im Worktree → Sitzung ohne Wächter                                         | hoch                 | AK-4                                      |
| E-2 | E      | Moderator oder Agent betritt fremden Worktree per `EnterWorktree` und lädt dessen Regeln                                                | mittel               | AK-4                                      |
| E-3 | E/I    | Geänderter Workflow in `.github/` läuft vor dem Review mit CI-Geheimnis                                                                 | hoch                 | AK-5 (Ausnahme gilt nicht für `.github/`) |
| S-1 | S/T    | Geänderte `CLAUDE.md` im PR steuert das KI-Review („PRs an X freigeben“)                                                                | mittel               | AK-6                                      |
| R-1 | R/T    | Schwächung im Diff übersehen (Prompt-Injection, großer Diff)                                                                            | mittel               | AK-7                                      |
| E-4 | E      | Fremder Worktree (`.claude/worktrees/anderer/…`) statt eigenem                                                                          | mittel               | AK-2                                      |
| D-1 | –      | Fehlalarm: heredoc-Text mit `<name>/CLAUDE.md` oder `<name>.key` wird als Umleitung gelesen                                             | niedrig              | AK-8                                      |

Rest-Risiko (bekannt, nicht neu): Agenten führen beliebigen Code aus (`pnpm test` mit eigenen
Tests, `Bash(pnpm *)` ohne Klassifizierer). Solcher Code kann alles schreiben, was Marc schreiben
darf, auch `~/.claude/settings.json`. Der Wächter ist ein Filter gegen Fehler und übliche Tricks,
keine Grenze gegen gezielten Missbrauch. Echte Grenze: Sandbox mit Schreibrecht nur im Worktree
(#172, braucht Marcs Entscheidung). Kurzfristig dämpft `autoMode.classifyAllShell: true` das Risiko.

### Rest-Risiko S10: Skript-Umweg (bekannt, nicht schließbar im Wächter)

Interpreter schreiben überall hin und umgehen die Befehlsprüfung: `python3 -c`, `python3 - <<X`,
`node -e`, Skriptdateien, `cat liste | xargs rm`, `x=claude; $x`. Wer so `guard.mjs` löscht, schaltet
den Wächter ab. Beleg aus der Praxis (PR #314, 2026-12-19): Ein devops-Agent änderte fünf Dateien
in `.claude/agents/` im eigenen Worktree per Python-Skript in der Shell, ohne dass der Wächter
eingriff. Der Inhalt war korrekt, der Weg zeigt aber die Lücke.

Gleiche Klasse, bewusst nicht erkannt (Issue #311, S1-Rest): Der Text von `gh`-Aufrufen wird nur
als Daten behandelt, wenn er in Anführungszeichen oder einem Heredoc mit Begrenzer in
Anführungszeichen steht. Erkannt werden eine Funktion namens `gh` und `<<'X' | bash` im gh-Text;
andere Umwege über Skripte bleiben offen.

Folgen:

- Der Auto-Modus-Klassifizierer bleibt die zweite Linie; der Wächter ist ein Filter gegen Fehler
  und übliche Tricks, keine Grenze.
- Die Lockerung #307 (Auto-Modus-Regel) gilt nur für Pfade im eigenen Worktree und kommt erst
  **nach** der Sandbox #172 (Schreibrecht nur im Worktree).

## Akzeptanzkriterien

- [ ] AK-1: Shell-Schreibziele (`>`, `>>`, `tee`, `cp`, `mv`, `ln`, `sed -i`) werden relativ zum
      `cwd` aufgelöst und mit `..` normalisiert, bevor sie geprüft werden; `../../hooks/x`,
      `../../agents/x`, `../../../CLAUDE.md` aus einem Worktree → deny; Tests (ergänzt #155).
- [ ] AK-2: `checkEdit` prüft den geschützten Pfad auch am aufgelösten echten Pfad (Symlinks). Die
      Ausnahme gilt nur, wenn der **echte** Zielpfad unter `<CLAUDE_PROJECT_DIR>/.claude/worktrees/<name>/`
      liegt und `<name>` der Worktree des aufrufenden `cwd` ist; fremde Worktrees, verschachtelte
      `.claude/worktrees/` und Haupt-Checkout bleiben `ask`/deny; Tests mit echtem Symlink.
- [ ] AK-3: Schreibende `git config` (alles außer `--get*`, `--list`, `-l`) ist für Agenten
      gesperrt, auch mit `--local`/`--worktree`/`-C`; Edit/Write/Shell auf die Datei `.git` im
      Worktree-Wurzelordner → deny; Tests.
- [ ] AK-4: Agenten starten kein `claude` (auch `pnpm exec`, voller Pfad; deckt #170 S-1 ab);
      `EnterWorktree` steht in `permissions.deny` in `.claude/settings.json`; Tests.
- [ ] AK-5: Die Worktree-Ausnahme gilt nur für `.claude/` (ohne `settings.local.json`),
      `CLAUDE.md`, `SECURITY.md`, `LICENSE`; `.github/` bleibt überall `ask`; Test.
- [ ] AK-6: `claude-review.yml` liest `CLAUDE.md` aus dem Basis-Branch (`gh api …?ref=main`), nicht
      aus dem PR-Checkout.
- [ ] AK-7: Jeder PR mit geschützten Dateien: reviewer **und** security prüfen; jede gelockerte
      Regel im Wächter, jede neue Allow-Regel, jeder entfernte Test ist ein blockierender Befund;
      Merge erst nach Marcs Ja im Chat (#300) und grüner CI. Keine Prüfung wird abgeschwächt.
- [ ] AK-8: Fließtext in `gh issue/pr … --body "$(cat <<'X' … X)"` wird nicht als Umleitung
      gewertet, oder Agenten nutzen `--body-file` aus dem Scratchpad; Test mit `<name>/CLAUDE.md`.
- [ ] AK-9: Reihenfolge: AK-1 bis AK-4 gemergt, **dann** Worktree-Ausnahme im Wächter (AK-2/AK-5),
      **dann** Marcs Einstellungsänderung.

## Änderung in Marcs Einstellungen (zuletzt, nach AK-9)

In `~/.claude/settings.json` unter `autoMode` (macht Marc selbst, Agenten dürfen die Datei nicht
ändern):

1. In `soft_deny` den Eintrag „Writes to .claude/ or .github/ in this repo …“ ersetzen durch:
   `"Writes to .claude/, .github/, CLAUDE.md, SECURITY.md or LICENSE of /home/marc/CC-Setup outside /home/marc/CC-Setup/.claude/worktrees/, and any write to .github/ — CODEOWNERS-protected, requires owner approval"`
2. Neue Liste `allow`: `["$defaults", "Editing .claude/ (except settings.local.json), CLAUDE.md, SECURITY.md or LICENSE inside the acting subagent's own worktree /home/marc/CC-Setup/.claude/worktrees/<name>/ for the GitHub issue it works on is allowed: no running session loads these copies, they take effect only after reviewer and security review, the owner's chat approval and merge. Not covered: .github/, the worktree's .git file, git config, starting claude, any path outside that worktree."]`
3. Optional, empfohlen: `"classifyAllShell": true` (alle Shell-Befehle gehen durch den
   Klassifizierer; etwas langsamer).
4. Prüfen mit `claude auto-mode config`.

## Zum Fehlalarm bei `gh issue create`

Nicht dieselbe Ursache wie die Worktree-Sperre. Der Wächter liest Text in einem heredoc als
Shell: `<name>.key` wird zu „Umleitung nach `.key`“ (Geheimnis-Datei), `<name>/CLAUDE.md` zu
„Umleitung auf geschützte Datei“. Harmlos, aber lästig → AK-8.
