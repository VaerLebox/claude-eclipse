# Claude Eclipse

Eine Entwicklungsumgebung, in der spezialisierte Claude-Code-Agenten Heimprojekte bauen.
Der Operator spricht nur mit dem **Moderator**. Er versteht, was der Operator will, schreibt daraus GitHub-Issues und
verteilt die Arbeit an Spezialisten (Backend, Frontend, Mobile, Tests, Security, Review, DevOps).
Der Operator liest keinen Code: Qualität und Sicherheit sichern Tests, Guard-Hooks, geschützte Dateien und
die Prüfungen auf GitHub. Ein Pull Request wird nur dann automatisch gemerged, wenn alle
Prüfungen grün sind.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/overview-dark.svg">
  <img src="docs/assets/overview-light.svg" alt="Übersicht: Der Operator spricht mit dem Moderator, der ein Issue schreibt. Bei Bedarf planen architect und security, danach setzen Spezialisten das Issue auf eigenem Branch um und öffnen einen Draft-PR. Lokale Prüfung und GitHub CI folgen; bei Rot geht es zurück an den Agenten, bei Grün merged GitHub automatisch auf main." width="900">
</picture>

## Was drin ist

- [`apps/agent-lobby`](apps/agent-lobby) – Desktop-App, die live zeigt, was die Agenten gerade tun
- [`apps/agent-dashboard`](apps/agent-dashboard) – lokales Dashboard über Issues, PRs und Agenten
- [`apps/n8n-portfolio`](apps/n8n-portfolio) – n8n-Workflows mit Prüfungen als Portfolio
- [`docs/arbeitsweise.md`](docs/arbeitsweise.md) – Rollen, Lebenszyklus und Schutzschichten im Detail
- [`docs/adr/`](docs/adr) und [`docs/threat-models/`](docs/threat-models) – Entscheidungen und Bedrohungsmodelle

## Ablauf

1. Ich beschreibe im Chat, was ich möchte.
2. Der Moderator schreibt Issues mit prüfbaren Akzeptanzkriterien.
3. Spezialisten-Agenten setzen sie auf eigenen Branches um, mit Tests.
4. Jeder PR durchläuft: Format, Lint, Typen, Tests (≥ 80 % Abdeckung), Build unter Linux und
   Windows, CodeQL, Geheimnis-Suche, Abhängigkeits-Prüfung und ein KI-Review.
5. Sind alle Prüfungen grün, merged GitHub automatisch. Sonst geht der PR zurück an den Agenten.

## Loslegen

Einmalige Einrichtung: siehe [docs/einrichtung.md](docs/einrichtung.md). Danach im Repo-Ordner:

```sh
claude
```

## Discord

Discord ist nur für unterwegs. Am PC startest du normal mit `claude`, ohne Discord. Bist du
unterwegs, startest du mit `pnpm discord` oder schaltest Discord in einer laufenden Sitzung über
`/mcp` ein. Dann gehen Erlaubnis-Anfragen aufs Handy. Freigaben für geschützte Dateien gibst du
weiterhin nur am PC. Einrichtung und Regeln: [docs/discord.md](docs/discord.md).

## Aufbau

| Ordner               | Inhalt                                                    |
| -------------------- | --------------------------------------------------------- |
| `.claude/agents/`    | Moderator und Spezialisten-Agenten                        |
| `.claude/hooks/`     | Sicherheits-Wächter, Formatierer, Prüfung vor "fertig"    |
| `.github/workflows/` | CI, Sicherheits-Scans, KI-Review                          |
| `apps/`              | Anwendungen (Agent-Lobby, Dashboard, n8n-Portfolio)       |
| `packages/shared/`   | gemeinsamer Code                                          |
| `docs/`              | Einrichtung, Architekturentscheidungen, Bedrohungsmodelle |

Mehr zum Zusammenspiel: [docs/arbeitsweise.md](docs/arbeitsweise.md).
