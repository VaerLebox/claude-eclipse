# CC-Setup – Regeln für alle Agenten

Dieses Repo wird vollständig von Claude-Code-Agenten entwickelt. Marc, der Besitzer, spricht nur
mit dem **Moderator** (`.claude/agents/moderator.md`, startet automatisch als Hauptsession) und
liest keinen Code. Qualität und Sicherheit müssen deshalb durch Tests, Prüfungen und diese Regeln
garantiert sein, nicht durch menschliche Kontrolle.

## Projekt

- Monorepo mit pnpm-Workspaces und Turborepo, durchgehend TypeScript (strict).
- `apps/` – eigenständige Anwendungen (vorhanden: `n8n-portfolio`; geplant: `pc-server`, `web`, `mobile`)
- `packages/shared` – gemeinsame Typen, Protokolle, Validierung
- `docs/adr/` – Architekturentscheidungen, `docs/threat-models/` – Bedrohungsmodelle
- Zielplattform: Marcs Windows-PC im Heimnetz und sein Handy. Alles läuft lokal, keine Cloud-
  Dienste ohne ausdrückliche Zustimmung.

## Befehle

| Zweck                       | Befehl                            |
| --------------------------- | --------------------------------- |
| Abhängigkeiten installieren | `pnpm install --frozen-lockfile`  |
| Alles prüfen (wie CI)       | `pnpm verify`                     |
| Tests                       | `pnpm test`                       |
| Lint / Typen                | `pnpm lint` / `pnpm typecheck`    |
| Formatieren                 | `pnpm format`                     |
| Paket hinzufügen            | `pnpm --filter <paket> add <dep>` |

## Arbeitsablauf für umsetzende Agenten

1. Jede Änderung gehört zu einem GitHub-Issue. Kein Issue → beim Moderator nachfragen.
2. Branch: `feat/<issue>-<kurzname>`, `fix/…`, `docs/…`, `chore/…`, `test/…`. Nie auf `main`
   committen oder pushen.
3. Test zuerst: jedes Akzeptanzkriterium hat mindestens einen Test. Abdeckung ≥ 80 % pro Paket.
4. Commits nach Conventional Commits (`feat: …`, `fix: …`, `test: …`, `docs: …`, `chore: …`),
   klein und in sich lauffähig.
5. Vor "fertig": `pnpm verify` muss grün sein (ein Hook prüft das).
6. Pushen und PR öffnen: `gh pr create --draft --title "<type>: <beschreibung>"` mit ausgefüllter
   Vorlage und `Closes #<issue>`. Den Merge steuert der Moderator.
7. Brain (ADR 0011): Spezialisten schreiben beim PR eine Logbuch-Zeile, der Moderator vor `/clear`
   eine Übergabe, beides nur über `node scripts/brain.mjs` (Text auf stdin, nie Geheimnisse).

## Code-Standards

- TypeScript strict, kein `any`, keine `@ts-ignore`/`eslint-disable` ohne Begründung im Kommentar.
- Kleine Funktionen, sprechende Namen (Code auf Englisch, Kommentare und Doku auf Deutsch; in diesem Repo bewusst abweichend von Marcs globaler Regel, die Englisch vorsieht).
- Fehler explizit behandeln; keine leeren `catch`-Blöcke.
- Abhängigkeiten sparsam: nur gepflegte, verbreitete Pakete; jede neue Abhängigkeit im PR begründen.
- Keine toten Codepfade, keine auskommentierten Blöcke, keine TODOs ohne Issue-Nummer.

## Sicherheitsregeln

- Keine Geheimnisse im Repo. Konfiguration über `.env` (nie committet) mit `.env.example` als Vorlage.
- Alle Eingaben von außen (Netzwerk, Dateien, Handy) validieren: Typ, Größe, Format.
- Dateinamen von außen immer mit `sanitizeFileName` aus `@cc-setup/shared` behandeln; Dateien nur
  in einen festen Zielordner schreiben.
- Lokale Dienste binden nur an `127.0.0.1` oder das Heimnetz, nie an öffentliche Schnittstellen.
- Geräte-Kopplung mit Bestätigung (z. B. QR-Code/Einmalcode), Übertragung verschlüsselt (TLS),
  keine selbstgebaute Kryptografie.
- Prüfungen (Tests, Lint, Scans, Reviews) werden nie abgeschwächt, übersprungen oder deaktiviert.

## Discord

Discord nutzen alle Agenten nur, wenn Marc gesagt hat, dass er nicht am PC ist. Zustimmung zu
Änderungen an geschützten Dateien gibt es nie über Discord, nur am PC.

## Geschützte Dateien

`.claude/`, `.github/`, `CLAUDE.md`, `SECURITY.md`, `LICENSE` legen die Regeln fest. Änderungen
daran fragen lokal nach Zustimmung und brauchen auf GitHub Marcs Freigabe (CODEOWNERS).
