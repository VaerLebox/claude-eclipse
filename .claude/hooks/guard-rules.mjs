// Regeln für den PreToolUse-Hook. Reine Funktionen, damit sie getestet werden können.
// Ergebnis: null (erlaubt) oder { decision: 'deny' | 'ask', reason: string }.
import fs from 'node:fs';
import path from 'node:path';

/** Dateien, die die Regeln des Systems festlegen. Änderungen nur mit Marcs Zustimmung. */
const PROTECTED_PATHS = [
  /(^|\/)\.claude\//,
  /(^|\/)\.github\//,
  /(^|\/)CLAUDE\.md$/,
  /(^|\/)SECURITY\.md$/,
  /(^|\/)LICENSE$/,
  /(^|\/)\.git\/(config|hooks\/|worktrees\/|info\/)/,
  // Die Datei `.git` im Wurzelordner eines Worktrees verweist auf das Git-Verzeichnis.
  /(^|\/)\.git$/,
];
const WORKTREE_GIT_FILE = /(^|\/)\.git$/;

// Alles mit ".env" im Dateinamen (.env, .env.local, x.env, .env.example.bak) ist gesperrt.
// Einzige Ausnahme: exakt ".env.example" (Vorlage ohne echte Werte).
const SECRET_FILES = [/(^|\/)[^/]*\.env(\.[^/]*)?$/, /\.(pem|key|p12|pfx)$/];
const ENV_EXAMPLE = /(^|\/)\.env\.example$/;

const isSecretFile = (rel) => !ENV_EXAMPLE.test(rel) && SECRET_FILES.some((re) => re.test(rel));

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

const deny = (reason) => ({ decision: 'deny', reason });
const ask = (reason) => ({ decision: 'ask', reason });

function normalizePath(filePath, projectDir) {
  let p = String(filePath ?? '').replace(/\\/g, '/');
  const root = String(projectDir ?? '').replace(/\\/g, '/');
  if (root && p.startsWith(root + '/')) p = p.slice(root.length + 1);
  // Worktrees liegen unter .claude/worktrees/<name>/ – relativer Pfad innerhalb des Worktrees zählt.
  // Erst `..` auflösen, sonst hebelt `.claude/worktrees/../x` die Ausnahme aus. Name darf nicht mit "." beginnen.
  if (p !== '') p = path.posix.normalize(p);
  return p
    .replace(/^.*\/\.claude\/worktrees\/[^/.][^/]*\//, '')
    .replace(/^\.claude\/worktrees\/[^/.][^/]*\//, '');
}

const DISCORD_PREFIX = 'mcp__plugin_discord_discord__';
const DISCORD_ACTIONS = new Set([
  'reply',
  'edit_message',
  'react',
  'list_emojis',
  'fetch_messages',
]);
const DISCORD_MAX_TEXT = 1500;

/** Geheimnisse und Einstellungen des Discord-Kanals: Befehle, die sie nennen, sind tabu. */
const DISCORD_SECRETS =
  /\.claude\/channels|channels\/discord|cc-setup\/discord\.env|DISCORD_(ACCESS_MODE|STATE_DIR|BOT_TOKEN)|\b(printenv|env)\b[^;&\n]{0,300}DISCORD_/;

/** Längere Befehle werden abgelehnt: Schutz vor Regex-Laufzeit über dem Hook-Timeout (fail-open). */
const MAX_COMMAND_LENGTH = 64 * 1024;

const SNOWFLAKE = /^\d{17,20}$/;
const TEMPLATE_ID = /^0+$/;

/**
 * Wert von KEY=<Ziffern> (auch in Anführungszeichen) aus getrimmten Zeilen.
 * undefined = Schlüssel fehlt, null = kaputte oder doppelte Zeile, sonst die Ziffern.
 * Liegt hier (und nicht in scripts/), weil der Guard keine ungeschützten Dateien importieren darf.
 */
export function findValue(text, key) {
  const startsKey = new RegExp(`^${key}\\s*=`);
  const valid = new RegExp(`^${key}=(?:"(\\d+)"|'(\\d+)'|(\\d+))$`);
  const lines = text
    .split(/\r?\n/)
    .map((raw) => raw.trim())
    .filter((line) => startsKey.test(line));
  if (lines.length === 0) return undefined;
  if (lines.length > 1) return null;
  const match = valid.exec(lines[0]);
  return match ? (match[1] ?? match[2] ?? match[3]) : null;
}

/** Gültige Snowflake-ID (17 bis 20 Ziffern, nicht nur Nullen) oder null. */
export function validId(value) {
  return typeof value === 'string' && SNOWFLAKE.test(value) && !TEMPLATE_ID.test(value)
    ? value
    : null;
}

/** Strenge DM-Kanal-ID: undefined = nicht gesetzt, null = ungültig, sonst die ID. */
export function parseDmChannelIdStrict(text) {
  const value = findValue(text, 'DISCORD_DM_CHANNEL_ID');
  return value === undefined ? undefined : validId(value);
}

/** DM-Kanal-ID aus dem Inhalt von discord.env; leer, wenn fehlend, ungültig oder doppelt. */
export function parseDmChannelId(text) {
  if (typeof text !== 'string') return '';
  const id = parseDmChannelIdStrict(text);
  return typeof id === 'string' ? id : '';
}

/** Liest die DM-Kanal-ID aus der Datei; bei jedem Lesefehler leer (dann verweigert der Guard). */
export function readDmChannelId(file) {
  try {
    return parseDmChannelId(fs.readFileSync(file, 'utf8'));
  } catch {
    // Datei fehlt oder ist nicht lesbar: ohne ID bleibt Discord gesperrt.
    return '';
  }
}

/** Regeln für die Discord-Werkzeuge: nur der Moderator, nur Marcs DM, nur Text. */
export function checkDiscord({ toolName, toolInput, agentType, dmChannelId }) {
  if (!String(toolName ?? '').startsWith(DISCORD_PREFIX)) return null;
  const action = toolName.slice(DISCORD_PREFIX.length);
  if (!DISCORD_ACTIONS.has(action)) {
    return deny(`Das Discord-Werkzeug ${action} ist nicht erlaubt.`);
  }
  if (agentType !== 'moderator') {
    return deny('Nur der Moderator darf Discord nutzen.');
  }
  if (!dmChannelId) {
    return deny('Keine gültige DISCORD_DM_CHANNEL_ID in ~/.config/cc-setup/discord.env.');
  }
  const input = toolInput ?? {};
  const target = action === 'fetch_messages' ? input.channel : input.chat_id;
  if (target !== dmChannelId) {
    return deny('Discord-Nachrichten gehen nur an Marcs Direktnachrichten-Kanal mit dem Bot.');
  }
  if (input.files !== undefined && !(Array.isArray(input.files) && input.files.length === 0)) {
    return deny('Über Discord werden keine Dateien gesendet.');
  }
  if (action === 'reply' || action === 'edit_message') {
    const text = input.text;
    if (typeof text !== 'string' || text.length > DISCORD_MAX_TEXT) {
      return deny(`Discord-Text muss ein Text mit höchstens ${DISCORD_MAX_TEXT} Zeichen sein.`);
    }
  }
  return null;
}

/**
 * Gesperrte Stellen im Obsidian-Vault (Ordner `Brain`, Kurzlink `brain`), egal ob Linux- oder Windows-Pfad:
 * `Agenten/` (nur über brain.mjs), `.git/`, `.githooks/` und `.gitattributes` (Hooks und Filter des Vaults).
 * Das Lookahead verhindert Treffer wie `Agenten-alt` oder `.gitattributes-notes.md`.
 */
const VAULT_AGENTEN = /(^|\/)brain\/Agenten(?![\w.-])/i;
const VAULT_GIT_INTERNALS = /(^|\/)brain\/(\.git|\.githooks|\.gitattributes)(?![\w.-])/i;

/** Löst den echten Pfad des vorhandenen Elternordners auf (Symlinks), der Rest bleibt wie angegeben. */
function resolveExistingParent(filePath, projectDir) {
  const raw = String(filePath ?? '');
  // Laufwerkspfade (C:\...) sind auf Linux nicht aufloesbar; auf Windows selbst schon (sonst entgehen Symlinks/Junctions).
  const foreignDrivePath = process.platform !== 'win32' && /^[a-z]:[\\/]/i.test(raw);
  if (raw === '' || foreignDrivePath || raw.startsWith('~')) return raw;
  let current = path.resolve(String(projectDir ?? '') || '.', raw);
  const rest = [];
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) return raw;
    rest.unshift(path.basename(current));
    current = parent;
  }
  try {
    return path.join(fs.realpathSync(current), ...rest);
  } catch {
    return raw;
  }
}

/** Wie resolveExistingParent, aber ein Symlink ohne Ziel gilt als Verweis auf eine .env-Datei. */
function resolveFinalPath(filePath, projectDir) {
  const raw = String(filePath ?? '');
  if (raw !== '' && !raw.startsWith('~')) {
    const abs = path.resolve(String(projectDir ?? '') || '.', raw);
    try {
      if (fs.lstatSync(abs).isSymbolicLink() && !fs.existsSync(abs)) return '.env';
    } catch {
      // Datei existiert nicht: normal weiterprüfen.
    }
  }
  return resolveExistingParent(filePath, projectDir);
}

function vaultEditDenial(filePath) {
  const slashed = path.posix.normalize(String(filePath ?? '').replace(/\\/g, '/'));
  if (VAULT_AGENTEN.test(slashed)) {
    return deny(
      'Der Ordner Agenten/ im Vault ist gesperrt. Schreibe dort nur über `node scripts/brain.mjs`.',
    );
  }
  if (VAULT_GIT_INTERNALS.test(slashed)) {
    return deny('.git/, .githooks/ und .gitattributes im Vault sind gesperrt (Hooks und Filter).');
  }
  return null;
}

export function checkEdit({ toolName, filePath, agentType, projectDir }) {
  if (!EDIT_TOOLS.has(toolName)) return null;
  const vaultDenial =
    vaultEditDenial(filePath) ?? vaultEditDenial(resolveExistingParent(filePath, projectDir));
  if (vaultDenial) return vaultDenial;
  if (agentType === 'moderator') {
    return deny(
      'Der Moderator schreibt keinen Code und keine Dateien. Delegiere die Änderung an den passenden Spezialisten-Agenten.',
    );
  }
  const rel = normalizePath(filePath, projectDir);
  // Auch der aufgelöste Pfad zählt: ein Link namens .env.example darf nicht auf .env zeigen.
  if (
    isSecretFile(rel) ||
    isSecretFile(normalizePath(resolveFinalPath(filePath, projectDir), ''))
  ) {
    return deny(
      'Dateien mit Geheimnissen (.env, Schlüssel) dürfen Agenten nicht anlegen oder ändern.',
    );
  }
  // Ebenso der echte Pfad: ein Symlink im Worktree auf .claude/ des Haupt-Checkouts ist geschützt.
  const real = normalizePath(resolveExistingParent(filePath, projectDir), '');
  if ([rel, real].some((p) => WORKTREE_GIT_FILE.test(p))) {
    return deny(
      'Die Datei .git im Worktree verweist auf das Git-Verzeichnis und darf Agenten nicht ändern.',
    );
  }
  const hit = [rel, real].find((p) => PROTECTED_PATHS.some((re) => re.test(p)));
  if (hit !== undefined) {
    return ask(
      `${hit} gehört zu den Regeln des Systems (.claude/, .github/, CLAUDE.md). Änderungen daran brauchen Marcs Zustimmung.`,
    );
  }
  return null;
}

// --- Geheimnis-Schutz in Shell-Befehlen (fail-closed: im Zweifel blockieren) ---

/** Programme, die Dateiinhalte lesen, kopieren oder ausgeben. */
const READ_HELPERS = new Set(
  `cat less more head tail type bat source . grep egrep fgrep rg strings cp mv wc sort uniq cut tr
   jq diff cmp od xxd hexdump base64 awk sed tac nl paste column fold comm join rev get-content gc
   findstr echo printf xargs find tar zip rsync`.split(/\s+/),
);

/** Ordner mit Geheimnissen außerhalb des Repos (Pfad in Kleinschreibung, mit "/"). */
const SECRET_DIRS = [
  /\.config\/cc-setup(\/|$)/,
  /\.local\/share\/cc-setup(\/|$)/,
  /xdg_(config|data)_home\}?\/cc-setup(\/|$)/,
  /(^|\/)n8n-raw(\/|$)/,
  /(^|\/)proc\/[^/]+\/environ$/,
];

const unquote = (t) => t.replace(/^[<>&]+/, '').replace(/['"`]/g, '');
/** Bash-Regel: `\x` wird zu `x`. */
const unescape = (t) => t.replace(/\\(.)/g, '$1');

/** Zwei Lesarten eines Pfads: Backslash als Escape (bash) und als Trenner (Windows), klein geschrieben. */
const pathForms = (t) => {
  const u = unquote(t).toLowerCase();
  return [unescape(u), u.replace(/\\/g, '/')];
};

/** Namen, unter denen ein Befehlswort aufgerufen werden kann (`/bin/cat`, `\cat`, `c\at`, `cat.exe`). */
const commandNames = (w) => {
  const u = unquote(w).toLowerCase();
  return [path.posix.basename(unescape(u)), u.split(/[\\/]/).pop()].map((n) =>
    n.replace(/\.exe$/, ''),
  );
};

/** Bezeichner wie process.env.X oder import.meta.env sind Code, keine Datei. */
const IDENT_ENV = /^(process|import\.meta|deno|bun|globalthis)\.env(?![\w-])/;

const isSecretPath = (t) => {
  const forms = pathForms(t);
  const identifier = IDENT_ENV.test(path.posix.basename(forms[0]));
  return forms.some(
    (c) => c !== '' && ((!identifier && isSecretFile(c)) || SECRET_DIRS.some((re) => re.test(c))),
  );
};

const isProtectedPath = (t) =>
  pathForms(t).some((f) => {
    const c = normalizePath(f, '');
    return c !== '' && PROTECTED_PATHS.some((re) => new RegExp(re.source, 'i').test(c));
  });

// Namen, die ein Platzhalter-Argument treffen könnte (nur Namen, keine Inhalte).
const SECRET_LEAF_NAMES = ['.env', '.env.local', 'n8n.env', 'server.key', 'server.pem'];
const SECRET_DIR_NAMES = ['.config', '.local', 'cc-setup', 'n8n-raw'];
const SPECIAL = /[*?[${]/;
const PURE_WILDCARD = /^(\*+|~|\$\w+|\$\{\w+\})$/;

const escapeRe = (x) => [...x].map((c) => ('.*+?^$|(){}[]\\'.includes(c) ? `\\${c}` : c)).join('');

/** Platzhalter-Segment (`*`, `?`, `[..]`, `{a,b}`, `$VAR`, `${VAR}`, `$(…)`) als Regex; Fehler = Treffer (fail closed). */
function globToRegExp(seg) {
  let out = '';
  for (let i = 0; i < seg.length; i++) {
    const ch = seg[i];
    const rest = seg.slice(i);
    let m;
    if (ch === '*') out += '[^/]*';
    else if (ch === '?') out += '.';
    else if ((m = /^\[[^\]]+\]/.exec(rest))) {
      out += m[0].replace(/^\[!/, '[^');
      i += m[0].length - 1;
    } else if ((m = /^(?:\$(?:\{[^}]*\}|\w+)|\$\([^)]*\)?|\x60[^\x60]*\x60?)/.exec(rest))) {
      out += '[^/]*';
      i += m[0].length - 1;
    } else if ((m = /^\{([^{}]*,[^{}]*)\}/.exec(rest))) {
      out += '(?:' + m[1].split(',').map(escapeRe).join('|') + ')';
      i += m[0].length - 1;
    } else out += escapeRe(ch);
  }
  return new RegExp(`^${out}$`);
}

function segmentCouldMatch(seg, names) {
  if (!SPECIAL.test(seg)) return false;
  if (seg.length > 100) return true;
  try {
    const re = globToRegExp(seg);
    return names.some((n) => re.test(n));
  } catch {
    return true;
  }
}

/**
 * Konservativ: Könnte dieses Argument per Platzhalter, Variable oder Escape auf .env, cc-setup
 * oder n8n-Dateien zeigen? Normale Namen und Muster wie `*.ts` bleiben erlaubt.
 */
function globCouldHitSecret(t) {
  if (/(^|[=/.])\$'/.test(t)) return true;
  const u = unescape(unquote(t)).toLowerCase();
  if (!SPECIAL.test(u)) return false;
  if (u.includes('[:')) return true; // POSIX-Klassen wie [[:alpha:]] sind nicht auswertbar
  const segs = u.split('/');
  const leaf = segs.pop();
  // `/proc/self/env*` trifft `/proc/self/environ` (Umgebung des Prozesses mit Geheimnissen).
  const proc = segs.lastIndexOf('proc');
  if (proc >= 0 && segs.length - proc === 2 && segmentCouldMatch(leaf, ['environ'])) return true;
  return (
    segmentCouldMatch(leaf, [...SECRET_LEAF_NAMES, ...SECRET_DIR_NAMES]) ||
    segs.some((s) => !PURE_WILDCARD.test(s) && segmentCouldMatch(s, SECRET_DIR_NAMES))
  );
}

/** Umleitungs- und Kopierziele mit Platzhaltern oder Variablen sind nicht prüfbar. */
const hasUnverifiableTarget = (t) => /\x60/.test(t) || /[*?$\x60{]|\[/.test(unquote(t));

/** Schließende Klammern am Ende gehören zur Gruppe, nicht zum Dateinamen (`(echo x > f)`). */
const stripClosers = (t) => t.replace(/[)}"']+$/, '');

const inertRedirect = (ch) => (ch === '<' || ch === '>' ? '_' : ch);

/**
 * Ersetzt < und > durch _, wo sie keine Umleitung sind: in Anführungszeichen und in Kommentaren.
 * Innerhalb von `$( … )` und Backticks (auch in "…") bleiben sie, dort wird wirklich ausgeführt.
 * Einmal von links nach rechts mit Stapel (lineare Laufzeit), verschachtelte Anführungszeichen stimmen.
 */
function maskQuotedRedirects(cmd) {
  const stack = []; // 's' = '…', 'd' = "…", 'p' = ( … ) oder $( … ), 'b' = `…`
  let out = '';
  let comment = false;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    const top = stack[stack.length - 1];
    if (comment) {
      comment = ch !== '\n';
      out += inertRedirect(ch);
    } else if (top === 's') {
      if (ch === "'") stack.pop();
      out += inertRedirect(ch);
    } else if (ch === '\\' && i + 1 < cmd.length) {
      i += 1;
      out += ch + (top === 'd' ? inertRedirect(cmd[i]) : cmd[i]);
    } else if (top === 'd') {
      if (ch === '"') stack.pop();
      else if (ch === '`') stack.push('b');
      else if (ch === '$' && cmd[i + 1] === '(') {
        stack.push('p');
        out += ch;
        i += 1;
        out += cmd[i];
        continue;
      } else {
        out += inertRedirect(ch);
        continue;
      }
      out += ch;
    } else {
      if (ch === "'") stack.push('s');
      else if (ch === '"') stack.push('d');
      else if (ch === '`') {
        if (top === 'b') stack.pop();
        else stack.push('b');
      } else if (ch === '(') stack.push('p');
      else if (ch === ')' && top === 'p') stack.pop();
      else if (ch === '#' && /^[\s;|&(]?$/.test(out.slice(-1))) comment = true;
      out += comment ? inertRedirect(ch) : ch;
    }
  }
  // Ein offenes Anführungszeichen (Teilstück eines an `;` oder `&&` zerlegten Texts): nichts maskieren.
  return stack.includes('s') || stack.includes('d') ? cmd : out;
}

/** Ersetzt $( … ) und Backtick-Paare durch ${S}, damit sie wie Variablen als Platzhalter behandelt werden. */
function flattenSubstitutions(cmd) {
  let out = cmd;
  for (let i = 0; i < 4; i++) {
    const next = out.replace(/\$\([^()]*\)|\x60[^\x60]*\x60/g, '${S}');
    if (next === out) break;
    out = next;
  }
  return out;
}

/** Wörter eines Befehls, auch innerhalb von $( ), Backticks und hinter "--opt=". */
const words = (cmd) =>
  cmd
    .split(/[\s()`]+/)
    .flatMap((w) => (w.includes('=') ? [w, w.slice(w.indexOf('=') + 1)] : [w]))
    .filter(Boolean);

const WRAPPERS = new Set([
  'command',
  'builtin',
  'exec',
  'time',
  'nice',
  'nohup',
  'env',
  'timeout',
  'stdbuf',
  'setsid',
  'ionice',
]);
/** Wörter, hinter denen in einem Einzelbefehl der nächste Befehl beginnt (`if x; then cp a b`). */
const SHELL_KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until']);
/** Optionen und Werte hinter einem Wrapper (`-n 5`, `-k 5 10`, `FOO=1`), die nicht der Befehl sind. */
const WRAPPER_ARG = /^(-|\d+(\.\d+)?[smhd]?$|\w+=)/;

/**
 * Wörter je Befehlsanfang: am Zeilenanfang und hinter `$(` oder Backtick. Klammern, `{`, `!`,
 * Schlüsselwörter (`then`), Zuweisungen und Wrapper (`timeout 5`, `nice -n5`, `env X=1`) sind übersprungen;
 * das erste Wort ist der aufgerufene Befehl.
 */
function commandWords(cmd, keepWrappers = false) {
  const starts = [cmd, ...[...cmd.matchAll(/(?:\$\(|\x60)\s*([^)\x60]*)/g)].map((m) => m[1])];
  return starts
    .map((start) => {
      const toks = start.split(/\s+/).filter(Boolean);
      let i = 0;
      for (; i < toks.length; i++) {
        const tok = toks[i].replace(/^[({!]+/, '');
        const name = commandNames(tok)[0];
        if (tok === '' || SHELL_KEYWORDS.has(tok) || /^\w+=/.test(tok)) continue;
        if (keepWrappers || !WRAPPERS.has(name) || i === toks.length - 1) {
          toks[i] = tok;
          break;
        }
        if (name === 'command' && /^-[vV]$/.test(toks[i + 1])) return [];
        while (WRAPPER_ARG.test(toks[i + 1] ?? '')) i += 1;
      }
      return toks.slice(i);
    })
    .filter((toks) => toks.length > 0);
}

/** Befehlsname(n) am Anfang des Befehls und hinter `$(` oder Backtick. */
const leadingCommands = (cmd) => commandWords(cmd).flatMap((toks) => commandNames(toks[0]));

/** Ziele von >, >>, >|, >&, &> und &>> sowie Argumente von tee. */
function outputTargets(cmd) {
  const masked = maskQuotedRedirects(cmd);
  const targets = [...masked.matchAll(/(?:&>>?|\d*>>?[|&]?)\s*([^\s&<>|;]+)/g)].map((m) => m[1]);
  const tee = masked.match(/\btee\b(.*)$/);
  if (tee) targets.push(...tee[1].split(/\s+/).filter((w) => w && !w.startsWith('-')));
  return targets.map(stripClosers);
}

/** Ziele von < (Eingabeumleitung), ohne Here-Documents (<<) und <( ). */
const inputTargets = (cmd) =>
  [...maskQuotedRedirects(cmd).matchAll(/(?<!<)<(?![<(])\s*([^\s&<>|;]+)/g)].map((m) =>
    stripClosers(m[1]),
  );

/**
 * Ziel (letztes Nicht-Options-Wort oder -t Wert) von cp, mv und install. Bei ln zählen alle Operanden:
 * der Link-Inhalt (`ln -s /…/.claude/hooks x`) ist ebenfalls ein Weg auf geschützte Pfade.
 */
function copyTargets(cmd) {
  return commandWords(cmd).flatMap(([first, ...ws]) => {
    const names = commandNames(first);
    if (!names.some((n) => COPY_COMMANDS.has(n))) return [];
    const plain = ws.filter((w) => !w.startsWith('-'));
    const tIdx = ws.findIndex((w) => /^(-t|--target-directory)$/.test(w));
    const optValue = ws.filter((w) => /^--target-directory=/.test(w)).map((w) => w.slice(19));
    const main = names.includes('ln') ? plain : [plain[plain.length - 1]];
    return [...main, tIdx >= 0 ? ws[tIdx + 1] : '', ...optValue].filter(Boolean).map(stripClosers);
  });
}
const COPY_COMMANDS = new Set(['cp', 'mv', 'install', 'ln']);

/** Dateien von `sed -i` (alle Operanden; das Skript ist der erste, wenn es kein -e/-f gibt). */
function sedTargets(cmd) {
  return commandWords(cmd).flatMap(([first, ...rest]) => {
    if (!commandNames(first).includes('sed')) return [];
    if (!rest.some((w) => /^(-[a-zA-Z]*i|--in-place)/.test(w))) return [];
    const operands = [];
    let hasScript = false;
    for (let i = 0; i < rest.length; i++) {
      if (/^(-e|-f|--expression|--file)$/.test(rest[i])) {
        hasScript = true;
        i += 1;
      } else if (/^--(expression|file)=/.test(rest[i])) hasScript = true;
      else if (!rest[i].startsWith('-')) operands.push(rest[i]);
    }
    return (hasScript ? operands : operands.slice(1)).map(stripClosers);
  });
}

const toSlashes = (p) => String(p ?? '').replace(/\\/g, '/');
const isAbsolutePath = (p) => p.startsWith('/') || /^[a-z]:\//i.test(p);
/** Löst p gegen cwd auf (nur Zeichenketten) und normalisiert `..` sowie doppelte Schrägstriche. */
const resolveAgainst = (cwd, p) => path.posix.normalize(isAbsolutePath(p) ? p : `${cwd}/${p}`);

/**
 * Neues virtuelles Arbeitsverzeichnis nach `cd <target>`. null = nicht bestimmbar (Variable,
 * Platzhalter, `~`, `-`, bloßes `cd`); undefined bleibt undefined (Hook-Eingabe ohne cwd).
 */
function nextCwd(cwd, target) {
  if (cwd === undefined) return undefined;
  const t = target === undefined ? '' : toSlashes(unescape(unquote(target)));
  if (cwd === null || t === '' || t === '-' || DYNAMIC_PATH.test(t)) return null;
  return resolveAgainst(cwd, t);
}

/**
 * Zeigt ein Schreibziel auf einen geschützten Pfad? Geprüft werden der Rohtext, der gegen die
 * Arbeitsverzeichnisse aufgelöste Pfad (`../../hooks/x` aus einem Worktree) und der echte Pfad (Symlinks).
 */
function writeTargetProtected(target, cwds, realPaths) {
  const hits = (c) => isProtectedPath(c) || isProtectedPath(`${c}/`);
  if (hits(target)) return true;
  const plain = toSlashes(unescape(unquote(target)));
  if (plain === '' || plain.startsWith('~') || hasUnverifiableTarget(target)) return false;
  return cwds.some((cwd) => {
    const resolved = resolveAgainst(cwd, plain);
    if (hits(resolved)) return true;
    if (!realPaths.has(resolved)) realPaths.set(resolved, resolveExistingParent(resolved, ''));
    return hits(realPaths.get(resolved));
  });
}

/** Programme, deren Operanden alle verändert, gelöscht oder verschoben werden. */
const MUTATORS = new Set(['rm', 'unlink', 'rmdir', 'shred', 'truncate', 'touch', 'mv', 'patch']);

/** Werte einer Option in Kurzform (`-C dir`, `-Cdir`) oder Langform (`--directory dir`, `--directory=dir`). */
function optionValues(ws, short, long) {
  return ws.flatMap((w, i) => {
    if (w === short || w === long) return ws[i + 1] === undefined ? [] : [ws[i + 1]];
    if (w.startsWith(`${long}=`)) return [w.slice(long.length + 1)];
    if (!w.startsWith('--') && w.startsWith(short) && w.length > short.length) {
      return [w.slice(short.length)];
    }
    return [];
  });
}
const tarExtracts = (ws) =>
  ws.some((w) => /^-[a-zA-Z]*x/.test(w) || /^--(extract|get)$/.test(w)) ||
  /^[a-zA-Z]*x[a-zA-Z]*$/.test(ws[0] ?? '');

/**
 * Ziele weiterer schreibender Programme: `files` sind Dateien oder Ordner, die geändert werden, `dirs` sind
 * Ordner, in die entpackt oder kopiert wird (dort kann auch ein Vorfahre des geschützten Ordners treffen).
 */
function mutationTargets(cmd) {
  const files = [];
  const dirs = [];
  for (const [first, ...ws] of commandWords(cmd)) {
    const names = commandNames(first);
    const plain = ws.filter((w) => !w.startsWith('-'));
    const is = (n) => names.includes(n);
    if (names.some((n) => MUTATORS.has(n))) files.push(...plain);
    if (is('dd')) files.push(...ws.filter((w) => w.startsWith('of=')).map((w) => w.slice(3)));
    if (is('perl') && ws.some((w) => /^-[a-zA-Z]*i/.test(w))) files.push(...plain);
    if (is('cp') && ws.some((w) => /^(-[a-zA-Z]*[sl]|--(symbolic-link|link))/.test(w))) {
      files.push(...plain);
    }
    if (is('cp') && ws.some((w) => /^(-[a-zA-Z]*[rRa]|--recursive)/.test(w)))
      dirs.push(plain.at(-1));
    if (is('rsync')) {
      files.push(plain.at(-1));
      dirs.push(plain.at(-1));
    }
    if (is('tar') && tarExtracts(ws)) dirs.push(...optionValues(ws, '-C', '--directory'));
    if (is('unzip')) dirs.push(...optionValues(ws, '-d', '--d-none'));
  }
  const clean = (list) => list.filter((t) => t !== undefined && t !== '').map(stripClosers);
  return { files: clean(files), dirs: clean(dirs) };
}

const mainRootOf = (cwd) => /^(.*?)\/\.claude\/worktrees\/[^/]+/.exec(cwd)?.[1];

/** Wie writeTargetProtected, aber auch Ordner, die `.claude/` des Haupt-Checkouts enthalten (`-d ../../..`). */
function dirTargetProtected(target, cwds, realPaths) {
  if (writeTargetProtected(target, cwds, realPaths)) return true;
  const plain = toSlashes(unescape(unquote(target)));
  if (plain === '' || plain.startsWith('~') || hasUnverifiableTarget(target)) return false;
  return cwds.some((cwd) => {
    const root = mainRootOf(cwd);
    if (root === undefined) return false;
    const resolved = resolveAgainst(cwd, plain).replace(/\/+$/, '');
    return `${root}/.claude/`.startsWith(`${resolved}/`);
  });
}

/**
 * Teilt eine Zeile an `;`, `&`, `|` und Zeilenumbruch, aber nicht in Anführungszeichen oder Klammern
 * (`jq -n '. | env'` bleibt ein Stück). Bei unausgewogenen Anführungszeichen zusätzlich die ganze Zeile.
 */
function splitOutsideQuotes(line) {
  const parts = [];
  let current = '';
  let quote = '';
  let depth = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '\\' && quote !== "'") {
      current += ch + (line[i + 1] ?? '');
      i += 1;
    } else if (quote) {
      if (ch === quote) quote = '';
      current += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
    } else if (/[;&|\n]/.test(ch) && depth === 0) {
      parts.push(current);
      current = '';
    } else {
      if (ch === '(') depth += 1;
      if (ch === ')') depth = Math.max(0, depth - 1);
      current += ch;
    }
  }
  parts.push(current);
  return quote ? [line, ...parts] : parts;
}

/** Programme mit jq-Filtern, die Umgebung oder Dateien lesen können. */
const JQ_LIKE = new Set(['jq', 'gojq', 'yq', 'jaq']);

/**
 * Liest jq (gojq, yq, jaq) Umgebungsvariablen (`env`, `$ENV`, `strenv`), lädt Module (`include`, `import`)
 * oder ein Programm aus einer Datei (-f)? Prüft je Teilbefehl ohne Anführungszeichen (`e""nv`, `.|env`);
 * ein anderer Befehl in derselben Zeile (`jq . a.json && echo env`) zählt nicht.
 */
function jqIsRisky(line) {
  return splitOutsideQuotes(line).some((part) => {
    const flat = part.replace(/["']/g, '');
    if (!flat.split(/[\s()\x60;&|]+/).some((w) => commandNames(w).some((n) => JQ_LIKE.has(n)))) {
      return false;
    }
    return (
      /(^|[^\w.-])(\$ENV|env|strenv)(?![\w-])/.test(flat) ||
      /(^|[\s;(|])(include|import)\s/.test(flat) ||
      /(^|\s)(-[a-zA-Z]*f|--from-file)(\s|=|$)/.test(flat)
    );
  });
}

/** Lesende Programme, die ihre Argumente als Dateien öffnen (echo und printf nicht). */
const ARG_READERS = new Set([...READ_HELPERS].filter((n) => n !== 'echo' && n !== 'printf'));

/** `claude`, `claude.exe`, `/pfad/claude` und das Paket `@anthropic-ai/claude-code` (auch als Pfad). */
const isClaudeWord = (w) => {
  const u = toSlashes(unescape(unquote(w))).toLowerCase();
  return (
    /^claude(-code)?$/.test(path.posix.basename(u).replace(/\.(exe|cmd|bat|ps1|c?m?js)$/, '')) ||
    /(^|[/@])claude-code(\/|$)/.test(u)
  );
};
const PACKAGE_MANAGERS = new Set(['pnpm', 'npm', 'yarn', 'bun']);
const PACKAGE_RUNNERS = new Set(['npx', 'bunx', 'pnpx']);
const SCRIPT_RUNTIMES = new Set(['node', 'nodejs', 'deno', 'tsx', 'ts-node']);

/** Programme, die ein anderes Programm starten (ein `claude`-Wort dahinter gilt als Start, egal welche Optionen). */
const LAUNCHERS = new Set(
  `xargs timeout stdbuf env exec nohup setsid nice ionice time command builtin eval script watch
   sh bash zsh dash ksh fish cmd powershell pwsh wsl start unbuffer flock taskset doas su runuser
   chroot nsenter strace caffeinate`.split(/\s+/),
);
/** Paketmanager-Unterbefehle, die nichts starten (`pnpm add @anthropic-ai/claude-code`). */
const PM_NON_RUNNING =
  /^(add|install|i|remove|rm|uninstall|update|up|upgrade|info|view|why|ls|list|audit|outdated|publish|pack|config)$/;

/** Startet dieser Befehl (Wörter ab dem Befehlsnamen) eine Claude-Sitzung? */
function startsClaude([first, ...rest]) {
  if (isClaudeWord(first)) return true;
  const names = commandNames(first);
  const operands = rest.filter((w) => !w.startsWith('-'));
  if (names.includes('command') && /^-[vV]$/.test(rest[0] ?? '')) return false;
  if (names.some((n) => PACKAGE_RUNNERS.has(n) || LAUNCHERS.has(n))) return rest.some(isClaudeWord);
  if (names.some((n) => SCRIPT_RUNTIMES.has(n)))
    return operands.length > 0 && isClaudeWord(operands[0]);
  if (names.some((n) => PACKAGE_MANAGERS.has(n))) {
    return rest.some(isClaudeWord) && !rest.some((w) => PM_NON_RUNNING.test(w));
  }
  return false;
}

const FD_EXEC = /^(-[a-zA-Z]*[xX]|--exec(-batch)?(=.*)?)$/;

/** find-Aktionen, die Dateien schreiben, löschen oder Programme starten. */
const FIND_ACTIONS = new Set(
  '-fprint -fprint0 -fprintf -fls -delete -exec -execdir -ok -okdir'.split(' '),
);

/** Ruft dieser Befehl (auch über `xargs find`) find mit schreibender oder ausführender Aktion auf? */
function usesFindAction([first, ...rest]) {
  const names = commandNames(first);
  const via = (n) => names.includes(n) || (names.includes('xargs') && rest.some((w) => w === n));
  const finds = via('find');
  const fds = via('fd') || via('fdfind');
  return (
    (finds && rest.some((w) => FIND_ACTIONS.has(unquote(w)))) ||
    (fds && rest.some((w) => FD_EXEC.test(unquote(w))))
  );
}

/** Pfade, die `git checkout <ref> -- <pfad>` oder `git restore --source <ref> <pfad>` überschreiben würden. */
function gitRestoreOperands(g) {
  const restoresFromRef =
    g.sub === 'restore' && g.args.some((a) => /^(--source(=|$)|-[A-Za-z]*s)/.test(a));
  return g.sub === 'checkout' || restoresFromRef ? g.args.filter((a) => !a.startsWith('-')) : [];
}

/** `--pathspec-from-file` liest die Pfade aus einer Datei und ist nicht prüfbar (checkout, restore --source). */
const readsPathspecFile = (g) =>
  /^(checkout|restore)$/.test(g.sub) &&
  g.args.some((a) => /^--pathspec-from-file(=|$)/.test(a)) &&
  (g.sub === 'checkout' || g.args.some((a) => /^(--source(=|$)|-[A-Za-z]*s)/.test(a)));

const WORKTREE_DIR = /(^|\/)\.claude\/worktrees\/[^/.][^/]*(\/|$)/;
/** Git-Unterbefehle, die den ganzen Arbeitsbaum umschreiben können. */
const TREE_WRITERS = new Set(
  'reset checkout switch restore merge stash read-tree checkout-index apply rebase cherry-pick revert am pull'.split(
    ' ',
  ),
);
const MAIN_REF = /^(refs\/heads\/)?(main|master)$/;

/** Git-Unterbefehle, die mit GIT_DIR & Co. gegen ein fremdes Repository oder einen fremden Arbeitsbaum laufen könnten. */
const GIT_ENV_TARGET_SUBS = new Set(
  'update-index update-ref hash-object commit-tree symbolic-ref branch fetch'.split(' '),
);
/** Variablen, die Git-Verzeichnis, Arbeitsbaum oder Index umbiegen (Zuweisung, `env`, `export`). */
const GIT_LOCATION_ENV =
  /(?:^|[^A-Za-z0-9_])GIT_(?:DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE|PREFIX)=/;

/**
 * `pull` und `fetch` mit Refspec, deren Ziel ein lokaler Branch main oder master ist (`origin x:main`)
 * oder ein ganzes `refs/heads/*`: das bewegt main wie `update-ref`.
 */
function fetchesIntoMain(g) {
  if (g.sub !== 'fetch' && g.sub !== 'pull') return false;
  return g.args
    .filter((a) => !a.startsWith('-') && a.includes(':'))
    .some((a) => {
      const dest = a.replace(/^\+/, '').split(':').pop();
      return MAIN_REF.test(dest) || /^refs\/heads\/\S*\*/.test(dest);
    });
}

/**
 * Der Moderator darf im Haupt-Checkout `pull --ff-only` (nur main von origin); der Vault ist ein eigenes
 * Repository (`-C ~/brain`). Beides ist von der Ganzbaum-Sperre ausgenommen.
 */
function pullAllowedOutsideWorktree(g, agentType) {
  if (g.sub !== 'pull') return false;
  const dirs = g.globals.flatMap((o, i) =>
    o === '-C' ? [g.globals[i + 1] ?? ''] : /^-C./.test(o) ? [o.slice(2)] : [],
  );
  if (dirs.length > 0 && dirs.every(isVaultPath)) return true;
  const ops = g.args.filter((a) => !a.startsWith('-'));
  return (
    agentType === 'moderator' &&
    !g.globals.some((o) => /^--(git-dir|work-tree)/.test(o)) &&
    ops.slice(1).every((r) => MAIN_REF.test(r))
  );
}
const PROTECTED_NAMES = ['.claude', '.github', '.git', 'CLAUDE.md', 'SECURITY.md', 'LICENSE'];

/** Könnte ein Pathspec (Platzhalter oder `:(magic)`) geschützte Namen treffen? Im Zweifel ja. */
function pathspecCouldHit(p) {
  const u = unescape(unquote(p));
  if (u.startsWith(':')) return true;
  return SPECIAL.test(u) && u.split('/').some((seg) => segmentCouldMatch(seg, PROTECTED_NAMES));
}

/** Arbeitsverzeichnisse, in denen dieser Git-Aufruf läuft (cwd, `cd`, `-C`); null = nicht bestimmbar. */
function gitBaseDirs(g, cwds) {
  const dirs = g.globals.flatMap((o, i) => {
    if (o === '-C') return [g.globals[i + 1] ?? ''];
    return /^-C./.test(o) ? [o.slice(2)] : [];
  });
  return cwds.map((cwd) =>
    dirs.reduce((base, d) => (base === null ? null : nextCwd(base, d)), cwd),
  );
}

/** Schreibt dieser Git-Aufruf den ganzen Arbeitsbaum (`stash` nur mit pop/apply/branch)? */
const writesWholeTree = (g) =>
  TREE_WRITERS.has(g.sub) && (g.sub !== 'stash' || /^(pop|apply|branch)$/.test(g.args[0] ?? ''));

const PLUMBING_REFRESH_ONLY = /^(--refresh|--really-refresh|-q|--unmerged|--ignore-missing)$/;
const BRANCH_REWRITE = /^(--(force|move|delete|copy)|-[a-zA-Z]*[fmdcMDC])/;

/** Begründung, wenn dieser Git-Aufruf Plumbing nutzt, das geschützte Inhalte schreibt oder main bewegt. */
function plumbingDenial(g, cwds, realPaths) {
  const ops = g.args.filter((a) => !a.startsWith('-'));
  const mainRef = MAIN_REF;
  if (fetchesIntoMain(g)) return 'git fetch/pull mit Refspec auf main';
  if (
    g.sub === 'update-index' &&
    !(g.args.length > 0 && g.args.every((a) => PLUMBING_REFRESH_ONLY.test(a)))
  ) {
    return 'git update-index (außer --refresh)';
  }
  if (g.sub === 'checkout-index') return 'git checkout-index';
  if (g.sub === 'read-tree' && g.args.some((a) => /^(-[a-zA-Z]*u|--reset$)/.test(a))) {
    return 'git read-tree -u';
  }
  if (g.sub === 'update-ref' && ops.some((a) => mainRef.test(a))) return 'git update-ref auf main';
  if (
    g.sub === 'branch' &&
    g.args.some((a) => BRANCH_REWRITE.test(a)) &&
    ops.some((a) => mainRef.test(a))
  ) {
    return 'git branch -f/-m/-d auf main';
  }
  const writesObject = g.args.some((a) => /^(-[a-zA-Z]*w|--write)$/.test(a));
  if (
    g.sub === 'hash-object' &&
    writesObject &&
    ops.some((p) => writeTargetProtected(p, cwds, realPaths))
  ) {
    return 'git hash-object -w auf geschützte Dateien';
  }
  return null;
}

function touchesSecrets(cmd, inSecretDir) {
  const targets = outputTargets(cmd);
  const inputs = inputTargets(cmd);
  if ([...targets, ...inputs].some(isSecretPath)) return true;
  // Auch Lese-Befehle in $( ) oder Backticks erkennen, ohne die Befehlsliste zu verlassen.
  const reads =
    words(cmd).some((w) => commandNames(w).some((n) => READ_HELPERS.has(n))) ||
    leadingCommands(cmd).some((n) => READ_HELPERS.has(n));
  if (reads && words(cmd).some(isSecretPath)) return true;
  // Platzhalter, Variablen und Escapes können .env oder cc-setup treffen: bei Lese-Befehlen blockieren.
  const flat = flattenSubstitutions(cmd);
  if (
    words(flat).some((w) => commandNames(w).some((n) => ARG_READERS.has(n))) &&
    [...words(flat), ...inputs].some(globCouldHitSecret)
  ) {
    return true;
  }
  // Nach `cd <Geheimnis-Ordner>` sind relative Namen nicht prüfbar: alles Lesende/Schreibende blockieren.
  return inSecretDir && (reads || inputs.length > 0 || targets.length > 0);
}

const CD = /^(cd|pushd|set-location|sl)\b/i;
const BARE_CD = /^[\s({]*(?:(?:builtin|command)\s+)*(?:cd|pushd)\s*[)}]*$/;
const SECRET_PARENT_DIR = /(^|\/)\.(config|local(\/share)?)\/?$/;
/** Ist das ein `cd`, auch in Klammern, `{`, nach `!`, `then` oder hinter `builtin`/`command`? */
const startsCd = (cmd) => CD.test(commandWords(cmd)[0]?.[0] ?? '');
const isSecretDirCd = (cmd) =>
  startsCd(cmd) &&
  words(cmd)
    .slice(1)
    .some((w) => isSecretPath(w) || pathForms(w).some((f) => SECRET_PARENT_DIR.test(f)));

/** `cd` in .claude/, .github/ oder .git/ (Worktrees unter .claude/worktrees/<name> zählen nicht). */
const PROTECTED_DIR = /(^|\/)\.(claude|github|git)(\/|$)/;
const isProtectedDirCd = (cmd) =>
  startsCd(cmd) &&
  (words(cmd)
    .slice(1)
    .some((w) => pathForms(w).some((f) => PROTECTED_DIR.test(normalizePath(`${f}/`, '')))) ||
    isDynamicCd(cmd));
/** Ordner mit Regeln oder Git-Daten; ein Platzhalter, der mit `*` oder `?` beginnt, trifft keine Punkt-Namen. */
const PROTECTED_DOT_DIRS = ['.claude', '.github', '.git', '.config', '.local'];
/**
 * `cd` mit Variable, `{a,b}` oder Platzhalter (außer $HOME und dem eigenen Repo-Root): Ziel nicht prüfbar.
 * Reine Platzhalter wie `cd src/*` können keinen Punkt-Ordner treffen und bleiben erlaubt.
 */
function isDynamicCd(cmd) {
  const target = cdTarget(cmd);
  if (target === undefined || !DYNAMIC_PATH.test(target) || HOME_PATH.test(target)) return false;
  if (/[$`{]|^~[^/]/.test(target)) return true;
  return target
    .split('/')
    .some((seg) => !/^[*?]/.test(seg) && segmentCouldMatch(seg, PROTECTED_DOT_DIRS));
}

/** Teilt eine Befehlszeile grob in Einzelbefehle (&&, ||, ;, |, einzelnes &, Zeilenumbruch). */
function splitCommands(command) {
  return String(command)
    .split(/&&|\|\||;|\n|(?<!>)\||(?<![<>&])&(?!>)/)
    .map((c) => c.trim())
    .filter(Boolean);
}

/** Globale Git-Optionen, die einen eigenen Wert als nächstes Wort nehmen. */
const GIT_OPTIONS_WITH_VALUE = new Set([
  '-C',
  '-c',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--config-env',
  '--super-prefix',
  '--attr-source',
]);

/** Umgebungsvariablen, die Git-Konfiguration oder Hook-Ort verbiegen (auch aus früheren Teilbefehlen). */
const GIT_ENV_OVERRIDE = /(?:^|[^A-Za-z0-9_])(?:GIT_\w*|HOME|XDG_CONFIG_HOME)=/;
const HOOKS_PATH = /core\.hookspath/i;
const ALIAS = /alias\./i;
const INCLUDE = /include(if)?\./i;
/** Git-Konfigurationsschlüssel, über die Git ein Programm startet (auch aus `-c` oder `--config-env`). */
const RISKY_CONFIG_KEY =
  /^(core\.(fsmonitor|pager|sshcommand|editor|worktree|askpass|gitproxy)|sequence\.editor|pager\.|filter\.|diff\.(external|[^=]*\.(textconv|command))|merge\.[^=]*\.driver|(difftool|mergetool)\.|gpg\.([^=]*\.)?(program|defaultkeycommand)|credential\.|uploadpack\.packobjectshook|remote\.[^=]*\.(uploadpack|receivepack|proxy|vcs)|protocol\.[^=]*\.allow|core\.alternaterefscommand|trailer\.[^=]*\.command|submodule\.[^=]*\.update)/i;
const CONFIG_READ_FLAG = /^(--get\S*|--list|-l|--show-origin|--show-scope)$/;
const CONFIG_WRITE_ARG =
  /^(--(add|unset\S*|replace-all|edit|rename-section|remove-section|set\S*)|-e|set|unset|edit|rename-section|remove-section)$/;

/** Liest `git config` nur (--get*, --list, -l, --show-origin, `get`, `list`)? Alles andere schreibt. */
function isConfigRead(args) {
  const reads = args.some((a) => CONFIG_READ_FLAG.test(a) || a === 'get' || a === 'list');
  return reads && !args.some((a) => CONFIG_WRITE_ARG.test(a));
}

/** Schreibzugriff auf .git/config oder .git/hooks/ per Shell. */
const GIT_INTERNALS = /\.git\/(config\b|hooks\/|worktrees\/|info\/)/;
const WRITES_FILES = /(>|\btee\b|\b(cp|mv|ln|install)\b|\bsed\b[^\n]*\s(-[a-zA-Z]*i|--in-place))/;

/** Nur lesende Git-Unterbefehle darf der Moderator ausführen (alles andere ist verboten). */
const MODERATOR_READ_GIT = new Set([
  'status',
  'log',
  'diff',
  'show',
  'fetch',
  'rev-parse',
  'ls-files',
  'blame',
]);
const BRANCH_LIST_FLAGS = /^--?(a|r|v|vv|l|list|show-current|all|remotes|verbose)$/;
const BRANCH_FILTER_FLAGS = /^--(merged|no-merged|contains|no-contains)$/;
const RUNS_PROGRAMS = /^--(upload-pack|receive-pack|exec|output)\b/;

function moderatorBranchAllowed(args) {
  const filtering = args.some((a) => BRANCH_FILTER_FLAGS.test(a) || a === '--list' || a === '-l');
  return args.every(
    (a) =>
      BRANCH_LIST_FLAGS.test(a) || BRANCH_FILTER_FLAGS.test(a) || (filtering && !a.startsWith('-')),
  );
}

/** true, wenn der Moderator diesen Git-Aufruf ausführen darf. */
function moderatorGitAllowed({ globals, sub, args }) {
  if (sub === '') return globals.length > 0 && globals.every((o) => /^--(version|help)$/.test(o));
  if (globals.some((o) => /^-c/.test(o) || o.startsWith('--config-env'))) return false;
  if (args.some((a) => RUNS_PROGRAMS.test(a))) return false;
  if (MODERATOR_READ_GIT.has(sub)) return true;
  switch (sub) {
    case 'branch':
      return moderatorBranchAllowed(args);
    case 'worktree':
      return (
        ['list', 'prune', 'remove'].includes(args[0]) &&
        !args.some((a) => /^(-f+|--force)$/.test(a))
      );
    case 'remote':
      return args.every((a) => a === '-v' || a === '--verbose');
    case 'config':
      return args.some((a) => /^(--get\S*|--list|-l)$/.test(a)) && !args.some((a) => ALIAS.test(a));
    case 'pull':
      return args.includes('--ff-only') && !args.some((a) => /^(-r|--rebase(=.*)?)$/.test(a));
    default:
      return false;
  }
}

/** Entfernt Anführungszeichen und ersetzt Shell-Sonderzeichen, damit `(git`, `$(git`, `\git` erkannt werden. */
function cleanCommand(cmd) {
  return cmd
    .replace(/["']/g, '')
    .replace(/[()$`{}<>]/g, ' ')
    .replace(/\\(.)/g, '$1'); // wie bash: `\x` wird zu `x` (`g\it` ist `git`)
}

/** Bei `gh`-Aufrufen sind Anführungszeichen-Texte (--body "…") Daten, keine Befehle. */
const GH_SEGMENT = /^\s*(?:\w+=\S*\s+)*gh(?:\s|$)/;
const SAFE_QUOTED = /'[^']*'|"[^"$`]*"/g;
// Fail closed: mit `\`, `&`, `$` oder Backtick im Segment (maskierte Anführungszeichen, Substitution) wird
// nichts entfernt, der Rohtext wird geprüft.
const UNSAFE_CHARS = /[\\&$\x60]/;
function stripGhText(cmd) {
  return GH_SEGMENT.test(cmd) && !UNSAFE_CHARS.test(cmd) ? cmd.replace(SAFE_QUOTED, ' ') : cmd;
}

/** Ein Aufruf, der pusht, auch wenn `push` nicht direkt hinter `git` steht (`git $(echo push)`). */
function isPushLike(g) {
  return (
    g.sub === 'push' ||
    g.sub === 'send-pack' ||
    (g.sub !== 'commit' && (g.args.includes('push') || g.args.includes('send-pack')))
  );
}

/**
 * Findet `git`-Aufrufe in einem Einzelbefehl, ohne Regex mit offenen Quantoren (lineare Laufzeit).
 * Liefert je Aufruf die globalen Optionen, das Unterkommando und die restlichen Wörter.
 */
function gitInvocations(cmd) {
  const tokens = cleanCommand(stripGhText(cmd)).split(/\s+/).filter(Boolean);
  const starts = [];
  tokens.forEach((token, index) => {
    if (/(^|\/)git(\.exe)?$/i.test(token)) starts.push(index);
  });
  // Jeder Aufruf reicht nur bis zum nächsten `git`-Wort: so bleibt die Gesamtarbeit linear.
  return starts.map((start, n) => {
    const end = starts[n + 1] ?? tokens.length;
    const globals = [];
    let i = start + 1;
    while (i < end && tokens[i].startsWith('-')) {
      globals.push(tokens[i]);
      if (GIT_OPTIONS_WITH_VALUE.has(tokens[i])) {
        i += 1;
        globals.push(tokens[i] ?? '');
      }
      i += 1;
    }
    return { globals, sub: i < end ? tokens[i] : '', args: tokens.slice(i + 1, end) };
  });
}

/** true, wenn ein `git push` ohne explizites Ziel den aktuellen Branch pusht. */
function pushTargetsCurrentBranch(cmd) {
  const args = cmd
    .replace(/^.*?\bpush\b/, '')
    .trim()
    .split(/\s+/)
    .filter((a) => a && !a.startsWith('-'));
  const refspecs = args.slice(1);
  return refspecs.length === 0 || refspecs.some((r) => r === 'HEAD' || r === '@');
}

/** true, wenn das Wort auf den Vault zeigt (`brain`, `~/brain`, `/…/Brain`, `--git-dir=…/brain/.git`). */
function isVaultPath(word) {
  return (
    isVaultPathSlashed(word.replace(/\\/g, '/')) || isVaultPathSlashed(word.replace(/\\/g, ''))
  );
}

function isVaultPathSlashed(word) {
  const w = word
    .replace(/^\$\{HOME\}/, 'HOME')
    .replace(/^\$/, '')
    .replace(/^--[\w-]+=/, '')
    .replace(/^[A-Za-z_]\w*=/, '')
    .replace(/\/(\.git)?\/?$/, '');
  return /^(?:(?:~|HOME|\.{1,2}|[a-z]:)?\/(?:.*\/)?)?brain(?:\/.*)?$/i.test(w);
}

/** true, wenn das Arbeitsverzeichnis der Vault oder ein Unterordner davon ist. */
function isVaultCwd(cwd) {
  return /(^|\/)brain(\/|$)/i.test(cwd.replace(/\\/g, '/'));
}

/** `gh repo create … --push` pusht ebenfalls (aus dem Arbeitsverzeichnis oder `--source`). */
function isGhRepoCreatePush(cmd) {
  const t = cleanCommand(cmd).split(/\s+/);
  return (
    /(^|\/)gh(\.exe)?$/i.test(t[0] ?? '') &&
    t[1] === 'repo' &&
    t[2] === 'create' &&
    t.includes('--push')
  );
}

const GIT_WORD = /(^|\/)git(\.exe)?$/i;
const DIR_OPTION_VALUE = /^(?:-C|--git-dir|--work-tree)$/;
const DIR_OPTION_INLINE = /^(?:--git-dir=|--work-tree=|-C(?=.))(.*)$/;
const ASSIGNMENT = /^[A-Za-z_]\w*=(.*)$/;
/** Pfade, die erst die Shell auflöst (Variable, Platzhalter, Substitution, `~user`); nur `$HOME` ist eindeutig. */
const DYNAMIC_PATH = /[$`*?[{]|^~[^/]/;
const HOME_PATH = /^\$\{?HOME\}?(\/[^$`*?[{]*)?$/;

/** Rohe Wörter eines Einzelbefehls ohne Anführungszeichen. */
function rawWords(cmd) {
  return cmd.replace(/["']/g, '').split(/\s+/).filter(Boolean);
}

/** `$(git rev-parse --show-toplevel)` ist das eigene Repo und kein dynamischer Pfad. */
const OWN_TOPLEVEL = /\$\(\s*git\s+rev-parse\s+--show-toplevel\s*\)/g;

/** Zuweisungen `NAME=wert` eines Einzelbefehls (nur ein Vault-Pfad als Wert zählt). */
function assignmentValues(cmd) {
  return rawWords(cmd)
    .map((w) => ASSIGNMENT.exec(w)?.[1])
    .filter((v) => v !== undefined);
}

/** Ziel von cd/pushd (auch mit `builtin`, `command`, `eval`, `exec` davor). */
function cdTarget(cmd) {
  const words = rawWords(cmd.replace(OWN_TOPLEVEL, '/repo'));
  while (/^[({!]+$/.test(words[0] ?? '')) words.shift();
  while (/^(builtin|command|eval|exec)$/.test(words[0]?.replace(/^[({]+/, '') ?? '')) words.shift();
  const first = words[0]?.replace(/^[({]+/, '');
  if (first !== 'cd' && first !== 'pushd') return undefined;
  return words.slice(1).find((w) => !/^-(P|L|e|@)?-?$/.test(w));
}

/** Verzeichnis-Angaben eines Einzelbefehls: Ziel von cd/pushd, Werte von -C/--git-dir/--work-tree. */
function directoryTargets(cmd) {
  const words = rawWords(cmd.replace(OWN_TOPLEVEL, '/repo'));
  const targets = [];
  const cd = cdTarget(cmd);
  if (cd !== undefined) targets.push(cd);
  if (words.some((w) => GIT_WORD.test(w))) {
    words.forEach((w, i) => {
      if (DIR_OPTION_VALUE.test(w) && words[i + 1] !== undefined) targets.push(words[i + 1]);
      const inline = DIR_OPTION_INLINE.exec(w);
      if (inline) targets.push(inline[1]);
    });
  }
  return targets;
}

/** Wert von `--source` bei `gh repo create`. */
function ghSourceTargets(cmd) {
  const words = rawWords(cmd);
  return words
    .map((w, i) => (w === '--source' ? words[i + 1] : /^--source=(.*)$/.exec(w)?.[1]))
    .filter((v) => v !== undefined);
}

/** true, wenn ein Push (oder `gh repo create --push`) den Vault als Quelle haben könnte. */
function pushesVault(commands, cwd) {
  if (isVaultCwd(String(cwd ?? ''))) return true;
  return commands.some(({ cmd, gits }) => {
    const sources = [
      ...directoryTargets(cmd),
      ...gits.filter((g) => g.sub === 'send-pack').flatMap((g) => g.args),
      ...(isGhRepoCreatePush(cmd) ? ghSourceTargets(cmd) : []),
    ];
    return (
      sources.some((t) => isVaultPath(t) || (DYNAMIC_PATH.test(t) && !HOME_PATH.test(t))) ||
      assignmentValues(cmd).some(isVaultPath) ||
      copiesVault(cmd, gits)
    );
  });
}

const COPY_PROGRAMS = /^(?:\S*\/)?(?:ln|cp|rsync|mv|install)$/;

/** Kopie oder Link des Vaults (`ln -s`, `cp -r`, `rsync`, `git clone`) als Umweg für einen Push der Kopie. */
function copiesVault(cmd, gits) {
  const words = rawWords(cmd);
  return (
    (COPY_PROGRAMS.test(words[0] ?? '') && words.slice(1).some(isVaultPath)) ||
    gits.some((g) => g.sub === 'clone' && g.args.some(isVaultPath))
  );
}

/** Argument von `sh|bash|zsh -c "…"` als eigene Teilbefehle (rekursiv, begrenzte Tiefe). */
const SHELL_C = /\b(?:ba|z|da)?sh\s+(?:-\w+\s+)*-\w*c\s+(["'])((?:(?!\1)[\s\S])*)\1/g;
function expandShellC(text, depth = 0) {
  const inner = depth < 3 ? [...text.matchAll(SHELL_C)].map((m) => m[2]) : [];
  return [...splitCommands(text), ...inner.flatMap((t) => expandShellC(t, depth + 1))];
}

/** Schreibzugriffe per Shell auf gesperrte Vault-Stellen (Agenten/, .git/, .githooks/, .gitattributes). */
const VAULT_GUARDED = /(^|\/)brain\/(Agenten|\.git|\.githooks|\.gitattributes)(?![\w.-])/i;
const VAULT_REDIRECT = />>?(?!\s*&)(?!\s*\/dev\/null)/;
const VAULT_WRITERS =
  /\b(tee|cp|mv|ln|install|touch|rm|truncate|dd)\b|\bsed\b[^\n]*\s(-[a-zA-Z]*i|--in-place)/;

/** Relativer Pfad auf gesperrte Vault-Stellen (nach `cd ~/brain`). */
const VAULT_GUARDED_RELATIVE =
  /(^|[\s"'>=(])(\.\/)?(Agenten|\.git|\.githooks|\.gitattributes)(?![\w.-])/i;

function writesGuardedVault(commands, cwd) {
  const inVault =
    isVaultCwd(String(cwd ?? '')) ||
    commands.some(({ cmd }) => {
      const t = cdTarget(cmd);
      return t !== undefined && isVaultPath(t);
    });
  const slashed = commands.map(({ cmd }) => cmd.replace(/\\/g, '/'));
  const guardedCd = slashed.some(
    (cmd) => /^[({\s]*(cd|pushd)\s/.test(cmd) && VAULT_GUARDED.test(cmd.replace(/["']/g, '')),
  );
  return slashed.some(
    (cmd) =>
      (VAULT_REDIRECT.test(cmd) || VAULT_WRITERS.test(cmd)) &&
      (guardedCd ||
        VAULT_GUARDED.test(cmd.replace(/["']/g, '')) ||
        (inVault && VAULT_GUARDED_RELATIVE.test(cmd))),
  );
}

/** Heredoc-Operator `<<X`, `<<-X`, `<<'X'`, `<<"X"`, `<<\X` (nicht `<<<`). Gruppe 1 = `-`, 2 bis 4 = Begrenzer in Quotes. */
const HEREDOC_OP = /(?<!<)<<(-?)\s*(?:'([^'\n]+)'|"([^"\n]+)"|\\(\w+)|\w+)/g;
const GH_TEXT_COMMAND = /^(?:issue|pr)$/;
const GH_TEXT_ACTION = /^(?:create|comment|edit)$/;

/**
 * Steht vor dem Heredoc nur `gh issue|pr create|comment|edit …` mit `cat` (oder `--body-file -`)? Dann ist
 * der Heredoc-Text ein Text für GitHub und wird nicht ausgeführt. Befehlstrenner, Umleitungen (bis auf
 * `cat > datei`) und Backticks vor dem Operator machen es unsicher (z. B. `gh … && bash <<'X'`).
 */
function isGhTextHeredoc(prefix) {
  const head = prefix.replace(/\s>>?\s*\S+\s*$/, ' ');
  if (/[;&|<>\x60]/.test(head)) return false;
  const tokens = head.trim().split(/\s+/);
  while (/^\w+=/.test(tokens[0] ?? '')) tokens.shift();
  const last = (tokens.at(-1) ?? '').replace(/^["'$(]+/, '');
  const readsStdin = last === 'cat' || (last === '-' && /^(--body-file|-F)$/.test(tokens.at(-2)));
  return (
    tokens[0] === 'gh' &&
    GH_TEXT_COMMAND.test(tokens[1] ?? '') &&
    GH_TEXT_ACTION.test(tokens[2] ?? '') &&
    readsStdin
  );
}

/**
 * Entfernt den Text von Heredocs mit Begrenzer in Anführungszeichen bei `gh issue|pr create|comment|edit`:
 * er ist Fließtext (`<name>/CLAUDE.md`, `<name>.key`), keine Shell. Die Zeile mit dem Operator und alles
 * nach dem Begrenzer bleiben und werden geprüft. Heredocs ohne Anführungszeichen bleiben ganz erhalten
 * (Befehlsersetzung im Text wird ausgeführt). Eine Zeile mit mehreren Heredocs wird nicht gekürzt.
 */
function stripGhHeredocBodies(text) {
  if (!text.includes('<<')) return text;
  const stack = []; // 's' = '…', 'd' = "…", 'p' = ( … ) oder $( … ), 'b' = `…`
  let out = '';
  let last = '';
  let comment = false;
  let lineStart = 0;
  let pending = []; // echte Heredoc-Operatoren der aktuellen Zeile
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const top = stack[stack.length - 1];
    let emit = ch;
    if (ch === '\n') {
      comment = false;
      const op =
        pending.length === 1 && (top === undefined || top === 'p' || top === 'b') && pending[0];
      // Hinter dem Operator darf nichts stehen, was den Text weiterleitet (`<<'X' | bash`).
      if (
        op &&
        op.delimiter !== undefined &&
        !/[|;&<>\x60]/.test(text.slice(op.end, i)) &&
        isGhTextHeredoc(text.slice(lineStart, op.index))
      ) {
        const end = heredocEnd(text, i + 1, op);
        out += '\n';
        last = '\n';
        i = end - 1;
        lineStart = end;
        pending = [];
        continue;
      }
      pending = [];
      lineStart = i + 1;
    } else if (comment || top === 's') {
      if (top === 's' && ch === "'") stack.pop();
    } else if (ch === '\\') {
      emit = ch + (text[i + 1] ?? '');
      i += 1;
      // Zeilenfortsetzung: der Präfix zählt weiter ab der physischen Zeile (wie bisher, im Zweifel streng).
      if (text[i] === '\n') lineStart = i + 1;
    } else if (top === 'd') {
      if (ch === '"') stack.pop();
      else if (ch === '`') stack.push('b');
      else if (ch === '$' && text[i + 1] === '(') {
        stack.push('p');
        emit = '$(';
        i += 1;
      }
    } else if (ch === "'") stack.push('s');
    else if (ch === '"') stack.push('d');
    else if (ch === '`') {
      if (top === 'b') stack.pop();
      else stack.push('b');
    } else if (ch === '(') stack.push('p');
    else if (ch === ')' && top === 'p') stack.pop();
    else if (ch === '#' && /^[\s;|&(]?$/.test(last)) comment = true;
    else if (ch === '<' && text[i + 1] === '<') {
      HEREDOC_STICKY.lastIndex = i;
      const m = HEREDOC_STICKY.exec(text);
      if (m) {
        pending.push({
          index: i,
          end: i + m[0].length,
          indented: m[1] === '-',
          delimiter: m[2] ?? m[3] ?? m[4],
        });
        emit = m[0];
        i += m[0].length - 1;
      }
    }
    out += emit;
    last = emit[emit.length - 1];
  }
  return out;
}

const HEREDOC_STICKY = new RegExp(HEREDOC_OP.source, 'y');

/** Index hinter der Begrenzerzeile eines Heredocs, dessen Text bei `from` beginnt (Ende des Texts, wenn sie fehlt). */
function heredocEnd(text, from, { delimiter, indented }) {
  let pos = from;
  while (pos < text.length) {
    const nl = text.indexOf('\n', pos);
    const lineEnd = nl < 0 ? text.length : nl;
    const line = text.slice(pos, lineEnd);
    if ((indented ? line.replace(/^\t+/, '') : line) === delimiter)
      return nl < 0 ? text.length : nl + 1;
    pos = lineEnd + 1;
  }
  return text.length;
}

export function checkBash({ command, agentType, currentBranch, cwd }) {
  const raw = String(command ?? '');
  const onMain = currentBranch === 'main' || currentBranch === 'master';

  if (raw.length > MAX_COMMAND_LENGTH) {
    return deny('Der Befehl ist zu lang (über 64 KB). Teile ihn in kleinere Schritte auf.');
  }
  const full = stripGhHeredocBodies(raw);

  // Pipe-Stücke einzeln prüfen (statt `curl[^|]*\|…`): lineare Laufzeit.
  const pipeParts = full.replace(/\|\|/g, ';').split('|');
  if (
    pipeParts.some(
      (part, i) =>
        i > 0 && /^\s*(sudo\s+)?(ba|z)?sh\b/.test(part) && /\b(curl|wget)\b/.test(pipeParts[i - 1]),
    )
  ) {
    return deny('Skripte aus dem Internet direkt auszuführen ist verboten.');
  }

  if (DISCORD_SECRETS.test(full)) {
    return deny('Der Discord-Kanal-Ordner und seine Einstellungen sind für Agenten tabu.');
  }

  if (jqIsRisky(full)) {
    return deny(
      'jq darf weder die Umgebung (env, $ENV) lesen noch Programme aus Dateien (-f) laden.',
    );
  }

  if (/(^|[;&|\n]\s*)(function\s+gh\b|gh\s*\(\s*\))/.test(full)) {
    return deny(
      'Eine Shell-Funktion namens gh ist verboten: sie würde den Text von gh-Aufrufen als Befehle ausführen.',
    );
  }

  const commands = expandShellC(full).map((cmd) => ({
    cmd,
    gits: gitInvocations(cmd),
  }));

  // GIT_DIR, GIT_WORK_TREE & Co. lenken Ganzbaum-Schreiber und Plumbing auf fremde Repositories (auch per env/export).
  if (
    GIT_LOCATION_ENV.test(full.replace(/["'\\]/g, '')) &&
    commands.some(({ gits }) =>
      gits.some(
        (g) => writesWholeTree(g) || GIT_ENV_TARGET_SUBS.has(g.sub) || g.sub === 'checkout-index',
      ),
    )
  ) {
    return deny(
      'GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE und ähnliche Variablen sind bei reset, checkout, pull, update-ref und anderem Plumbing verboten.',
    );
  }

  // Umgebungsvariablen können in einem früheren Teilbefehl gesetzt sein (`export …; git commit`).
  if (
    GIT_ENV_OVERRIDE.test(full) &&
    commands.some(({ gits }) =>
      gits.some((g) => g.sub === 'commit' || g.sub === 'merge' || isPushLike(g)),
    )
  ) {
    return deny(
      'Git-Einstellungen per GIT_*-Variablen, HOME oder XDG_CONFIG_HOME sind bei commit/push/merge verboten.',
    );
  }

  // Der Vault bleibt lokal: kein Push dorthin, auch nicht mit globalen Optionen vor `push`.
  // Geprüft werden nur Verzeichnis-Angaben (-C, --git-dir, --work-tree, cd/pushd, --source) und das
  // Arbeitsverzeichnis, nicht jedes Wort `brain` (Commit-Text, Branch-Name).
  if (
    commands.some(({ cmd, gits }) => gits.some(isPushLike) || isGhRepoCreatePush(cmd)) &&
    pushesVault(commands, cwd)
  ) {
    return deny(
      'Der Vault wird von Agenten nie gepusht. Das entscheidet nur Marc. Verzeichnisse bei Push-Befehlen als feste Pfade angeben (keine Variablen, Platzhalter oder Substitution außer $HOME).',
    );
  }

  if (writesGuardedVault(commands, cwd)) {
    return deny(
      'Im Vault sind Agenten/, .git/, .githooks/ und .gitattributes für Schreibzugriffe per Befehl gesperrt (Agenten/ nur über `node scripts/brain.mjs`).',
    );
  }

  let inSecretDir = false;
  let inProtectedDir = false;
  // Arbeitsverzeichnis der Hook-Eingabe und das nach `cd` mitgeführte (undefined = nicht übergeben).
  const startCwd = cwd === undefined || cwd === '' ? undefined : toSlashes(cwd);
  let virtualCwd = startCwd;
  const realPaths = new Map();
  for (const { cmd, gits } of commands) {
    const clean = cleanCommand(cmd);

    if (
      agentType === 'moderator' &&
      gits.length > 0 &&
      (/\bxargs\b/.test(cmd) || !gits.every(moderatorGitAllowed))
    ) {
      return deny(
        'Der Moderator darf Git nur lesend nutzen (status, log, diff, show, fetch, worktree, pull --ff-only). Delegiere die Umsetzung an einen Spezialisten-Agenten.',
      );
    }

    if (agentType === 'moderator' && /\bgh\s+(alias|extension)\b/.test(clean)) {
      return deny('Der Moderator darf keine gh-Aliase oder -Erweiterungen verwenden.');
    }

    if (
      gits.some(
        (g) =>
          (g.sub === 'commit' || g.sub === 'merge' || isPushLike(g)) &&
          g.globals.some((o) => /^--(git-dir|work-tree)(=|$)/.test(o)),
      )
    ) {
      return deny('--git-dir und --work-tree sind bei commit/push/merge verboten.');
    }

    if (
      gits.some(
        (g) =>
          g.globals.some((o) => ALIAS.test(o)) ||
          (g.sub === 'config' && g.args.some((a) => ALIAS.test(a))),
      )
    ) {
      return deny('Git-Aliase dürfen nicht per Befehlszeile gesetzt werden.');
    }

    if (
      gits.some(
        (g) =>
          g.globals.some((o) => INCLUDE.test(o)) ||
          (g.sub === 'config' && g.args.some((a) => INCLUDE.test(a))),
      )
    ) {
      return deny('include.path und includeIf dürfen nicht per Befehlszeile gesetzt werden.');
    }

    if (gits.some((g) => g.sub === 'config' && !isConfigRead(g.args))) {
      return deny(
        'Schreibendes `git config` ist verboten (gemeinsame Git-Konfiguration, z. B. core.fsmonitor). Lesen geht mit --get, --list oder -l.',
      );
    }

    if (
      gits.some((g) =>
        g.globals.some((o) => RISKY_CONFIG_KEY.test(o.replace(/^(-c|--config-env=)/, ''))),
      )
    ) {
      return deny(
        'git -c mit Schlüsseln, die Programme starten (core.fsmonitor, core.pager, core.sshCommand, core.editor, core.worktree, filter.*, diff.*.textconv, gpg.program, credential.*), ist verboten.',
      );
    }

    const readsConfig = gits.some(
      (g) => g.sub === 'config' && g.args.some((a) => /^(--get\S*|--list|-l)$/.test(a)),
    );
    if (gits.length > 0 && HOOKS_PATH.test(clean) && !readsConfig) {
      return deny('core.hooksPath darf nicht gesetzt werden (Hooks bleiben aktiv).');
    }

    if (
      gits.some(
        (g) =>
          g.args.some((a) => a === '--no-verify' || a.startsWith('--no-v')) ||
          (g.sub === 'commit' && g.args.some((a) => /^-[a-zA-Z]*n/.test(a))),
      )
    ) {
      return deny('Prüfungen dürfen nicht mit --no-verify übersprungen werden.');
    }

    if (gits.some(isPushLike)) {
      if (
        /\s(-f|--force|--force-with-lease|--force-if-includes)(\s|=|$)/.test(clean) ||
        /\s\+\S+/.test(clean)
      ) {
        return deny('Force-Push ist verboten. Neue Commits pushen statt Historie umzuschreiben.');
      }
      if (/(\s|:)(main|master)(\s|$)/.test(clean + ' ')) {
        return deny(
          'Direkte Pushes auf main sind verboten. Arbeite auf einem Feature-Branch und öffne einen PR.',
        );
      }
      if (/\s--(delete|mirror|all)\b/.test(clean) || /\s:\S+/.test(clean)) {
        return deny('Branches löschen oder alles spiegeln per Push ist verboten.');
      }
      if (onMain && pushTargetsCurrentBranch(clean)) {
        return deny('Du bist auf main. Lege zuerst einen Feature-Branch an.');
      }
    }

    if ((GIT_INTERNALS.test(cmd) || GIT_INTERNALS.test(clean)) && WRITES_FILES.test(cmd)) {
      return deny('.git/config und .git/hooks/ dürfen nicht per Befehl geändert werden.');
    }

    if (onMain && gits.some((g) => g.sub === 'commit')) {
      return deny('Commits direkt auf main sind verboten. Lege zuerst einen Feature-Branch an.');
    }

    if (gits.some((g) => g.sub === 'config' && g.args.some((a) => /^--(global|system)$/.test(a)))) {
      return deny('Globale Git-Einstellungen dürfen Agenten nicht ändern.');
    }

    if (/\bgh\s+pr\s+merge\b/.test(cmd)) {
      if (/\s--admin\b/.test(cmd))
        return deny('Merges an den Regeln vorbei (--admin) sind verboten.');
      if (!/\s--auto\b/.test(cmd)) {
        return deny(
          'Agenten mergen nicht direkt. Nutze `gh pr merge --auto --squash`: GitHub merged erst, wenn alle Prüfungen grün sind.',
        );
      }
    }

    if (/\bgh\s+pr\s+review\b/.test(cmd) && /\s(--approve|-a)\b/.test(cmd)) {
      return deny('Agenten geben PRs nicht frei. Die Freigabe kommt aus den Prüfungen in GitHub.');
    }

    if (/\bgh\s+(secret|ruleset|auth|repo\s+(delete|edit|rename|archive))\b/.test(cmd)) {
      return deny(
        'Repo-Einstellungen, Secrets und Anmeldung ändern ist den Agenten nicht erlaubt.',
      );
    }

    if (/\bgh\s+workflow\s+(disable|enable)\b/.test(cmd)) {
      return deny('Workflows an- oder abschalten ist den Agenten nicht erlaubt.');
    }

    if (/\bgh\s+api\b/.test(cmd)) {
      const writes =
        /(\s-X\s*|\s--method[\s=])(PUT|PATCH|DELETE|POST)\b/i.test(cmd) ||
        /\s(-f|-F|--field|--raw-field|--input)\s/.test(cmd);
      const sensitive =
        /(rulesets|\/protection|collaborators|\/hooks|\/keys|actions\/(secrets|permissions|variables)|environments|\/pages|invitations|\/merge\b|vulnerability-alerts|automated-security-fixes|code-scanning\/alerts|secret-scanning|dependabot\/alerts)/.test(
          cmd,
        );
      if (/(\s-X\s*|\s--method[\s=])DELETE\b/i.test(cmd)) {
        return deny('Löschende API-Aufrufe sind den Agenten nicht erlaubt.');
      }
      if (writes && sensitive) {
        return deny(
          'Änderungen an Repo-Schutz, Sicherheits-Einstellungen oder Merges über die API sind verboten.',
        );
      }
      if (/^gh\s+api\s+(?!repos\/)/.test(cmd) && writes) {
        return deny('Schreibende API-Aufrufe sind nur auf repos/… erlaubt.');
      }
    }

    if (
      /\brm\s+-[a-zA-Z]*([rR][a-zA-Z]*f|f[a-zA-Z]*[rR])\b/.test(cmd) &&
      /\s(\/|~|\$HOME|\.\.|\*|\.)(\/?\s|\/?$)/.test(cmd + ' ')
    ) {
      return deny('Rekursives Löschen von Wurzel-, Home- oder Elternverzeichnissen ist verboten.');
    }

    if (touchesSecrets(cmd, inSecretDir)) {
      return deny(
        'Agenten lesen oder schreiben keine Geheimnis-Dateien (.env, Schlüssel, n8n.env, ~/.config/cc-setup).',
      );
    }
    const masked = maskQuotedRedirects(cmd);
    const writeTargets = [...outputTargets(cmd), ...copyTargets(masked), ...sedTargets(masked)];
    const cwds = [...new Set([startCwd, virtualCwd].filter((c) => typeof c === 'string'))];
    if (writeTargets.some((t) => writeTargetProtected(t, cwds, realPaths))) {
      return deny(
        'Umleitungen, tee, cp, mv, ln und sed -i auf geschützte Dateien (.claude/, .github/, CLAUDE.md, SECURITY.md, LICENSE) sind verboten, auch über `..` oder Symlinks aus dem Worktree hinaus.',
      );
    }
    const mutations = mutationTargets(masked);
    if (
      mutations.files.some((t) => writeTargetProtected(t, cwds, realPaths)) ||
      mutations.dirs.some((t) => dirTargetProtected(t, cwds, realPaths))
    ) {
      return deny(
        'rm, mv, touch, truncate, dd, rsync, patch, perl -i, tar, unzip und cp -r/-s auf geschützte Dateien (.claude/, .github/, CLAUDE.md, .git, .git/worktrees/) sind verboten, auch über `..` oder Symlinks aus dem Worktree hinaus.',
      );
    }
    // Nach `cd $VAR` oder `cd ~` ist das Arbeitsverzeichnis unbekannt: `..` im Ziel ist nicht prüfbar.
    const dotDotTargets = [...writeTargets, ...mutations.files, ...mutations.dirs];
    if (virtualCwd === null && dotDotTargets.some((t) => /(^|[\\/])\.\.([\\/]|$)/.test(t))) {
      return deny(
        'Nach `cd` mit Variable oder Platzhalter sind Schreibziele mit `..` nicht prüfbar.',
      );
    }
    if (writeTargets.some(hasUnverifiableTarget)) {
      return deny(
        'Umleitungen, tee, cp und mv brauchen feste Zielpfade (keine Platzhalter, Variablen oder Substitution).',
      );
    }
    if (inProtectedDir && WRITES_FILES.test(cmd)) {
      return deny('Nach `cd` in .claude/, .github/ oder .git/ sind Schreibbefehle verboten.');
    }
    if (isProtectedDirCd(cmd)) inProtectedDir = true;
    if (isSecretDirCd(cmd)) inSecretDir = true;
    if (BARE_CD.test(cmd) || cdTarget(cmd) !== undefined) {
      virtualCwd = nextCwd(virtualCwd, cdTarget(cmd));
      if (
        typeof virtualCwd === 'string' &&
        PROTECTED_DIR.test(normalizePath(`${virtualCwd}/`, ''))
      ) {
        inProtectedDir = true;
      }
    }

    if (/\bsudo\b/.test(cmd)) {
      return deny('sudo ist verboten.');
    }

    if (commandWords(cmd).some(usesFindAction)) {
      return deny(
        'find mit -fprint, -fprintf, -fls, -delete, -exec, -execdir, -ok oder -okdir und fd mit -x/-X/--exec sind verboten (schreiben oder starten Programme). Nutze `grep -r`.',
      );
    }

    if (gits.some(readsPathspecFile)) {
      return deny(
        'git checkout und git restore --source mit --pathspec-from-file sind verboten (die Pfade in der Datei sind nicht prüfbar).',
      );
    }

    if (
      gits.some((g) => {
        const bases = gitBaseDirs(g, cwds);
        return gitRestoreOperands(g).some(
          (p) =>
            pathspecCouldHit(p) ||
            bases.includes(null) ||
            writeTargetProtected(p, bases, realPaths),
        );
      })
    ) {
      return deny(
        'git checkout und git restore --source auf geschützte Dateien (.claude/, .github/, CLAUDE.md, SECURITY.md, LICENSE), auch per Platzhalter, :(magic) oder -C, sind verboten.',
      );
    }

    if (
      gits.some(
        (g) =>
          writesWholeTree(g) &&
          !pullAllowedOutsideWorktree(g, agentType) &&
          (g.globals.some((o) => /^--(git-dir|work-tree)(=|$)/.test(o)) ||
            virtualCwd === null ||
            gitBaseDirs(g, cwds).some((b) => b === null || !WORKTREE_DIR.test(`${b}/`))),
      )
    ) {
      return deny(
        'git reset, checkout, merge, stash pop und ähnliche Befehle, die den ganzen Arbeitsbaum umschreiben, sind nur im eigenen Worktree erlaubt (nicht im Haupt-Checkout, nicht mit -C, --work-tree oder --git-dir).',
      );
    }

    const plumbing = gits.map((g) => plumbingDenial(g, cwds, realPaths)).find(Boolean);
    if (plumbing) {
      return deny(
        `${plumbing} ist verboten: geschützte Dateien ändern Agenten nur mit Edit/Write, main bewegt nur GitHub.`,
      );
    }

    if ([...commandWords(cmd), ...commandWords(cmd, true)].some(startsClaude)) {
      return deny(
        'Agenten starten kein `claude` (auch nicht über pnpm exec, npx oder node): eine Sitzung im Worktree würde dessen geänderte Regeln laden.',
      );
    }
  }
  return null;
}

export function evaluate(input, { currentBranch, dmChannelId } = {}) {
  const toolName = input?.tool_name;
  const toolInput = input?.tool_input ?? {};
  const agentType = input?.agent_type ?? '';
  const projectDir = process.env.CLAUDE_PROJECT_DIR ?? input?.cwd ?? '';

  if (String(toolName ?? '').startsWith(DISCORD_PREFIX)) {
    return checkDiscord({ toolName, toolInput, agentType, dmChannelId });
  }

  if (toolName === 'Bash') {
    return checkBash({ command: toolInput.command, agentType, currentBranch, cwd: input?.cwd });
  }
  return checkEdit({
    toolName,
    filePath: toolInput.file_path ?? toolInput.notebook_path,
    agentType,
    projectDir,
  });
}
