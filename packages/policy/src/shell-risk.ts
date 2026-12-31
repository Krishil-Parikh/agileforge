// Which shell commands need a person: the ones that destroy something, and the ones that reach outside the agent's own
// folder. Everything else runs without asking. Like the rest of this package it decides when to ask; it is not a
// security boundary (a script can still do anything the sandbox lets it).
import { isAbsolute, relative, resolve } from "node:path";
import { shellSegments } from "./evaluate.ts";

export interface ShellScope {
  /** The agent's own folder: where commands start. */
  root: string;
  /** Other folders that belong to the agent (its spill files and private notes). */
  own?: string[];
  /** Folders it may read but not change (skills). */
  readable?: string[];
  /** The project's main checkout. Work done there is lost to the task, so the agent is sent back, not the human asked. */
  mainCheckout?: string;
}

export interface ShellRisk {
  effect: "ask" | "deny";
  reason: string;
}

const DESTRUCTIVE: Array<[RegExp, string]> = [
  [/\brm\s+(?:\S+\s+)*?(?:-\w*[rR]|--recursive|(?:\S*\/)?\*)/, "deletes files for good"],
  [/\b(?:rmdir|rd|del|erase)\s+(?:\S+\s+)*?\/[sq]\b/i, "deletes files for good"],
  [/\b(?:remove-item|ri)\b.*-(?:recurse|force|r|fo)\b/i, "deletes files for good"],
  [/\bfind\b.*\s-(?:delete\b|exec(?:dir)?\s+rm\b)/, "deletes files for good"],
  [/\bxargs\b.*\brm\b/, "deletes files for good"],
  [/\bshred\b|\brmtree\b|\brimraf\b/, "deletes files for good"],
  [/\bgit\b.*\breset\b.*--hard\b/, "throws away uncommitted work"],
  [/\bgit\b.*\bclean\b.*\s-\w*[fdx]/, "deletes untracked files"],
  [/\bgit\b.*\b(?:checkout|restore)\b\s+(?:--\s+)?\.(?:\s|$)/, "throws away uncommitted work"],
  [/\bgit\b.*\bbranch\b.*\s(?:-D|--delete)\b/, "deletes a branch"],
  [/\bgit\b.*\bworktree\b.*\b(?:remove|prune)\b/, "removes a worktree"],
  [/\bgit\s+(?:-\S+\s+\S+\s+)*push\b/, "sends code to a server"],
  [/\b(?:sudo|doas|runas)\b/, "runs with administrator rights"],
  [/\b(?:mkfs\S*|diskpart|fdisk)\b|\bdd\b.*\bof=|\bformat\s+[a-z]:/i, "writes to a disk directly"],
  [/\b(?:shutdown|reboot|halt|poweroff)\b/, "stops the computer"],
  [/\b(?:pkill|killall|taskkill|stop-process)\b/i, "stops other programs"],
  [/\bch(?:mod|own)\s+(?:\S+\s+)*?-\w*R/, "changes permissions on a whole folder"],
  [/\breg(?:\.exe)?\s+(?:add|delete|import)\b|\bschtasks\b|\bcrontab\b/i, "changes system settings"],
  [/\b(?:npm|bun|yarn|pnpm|twine|cargo)\s+(?:publish|upload)\b/, "publishes a package"],
  [/\bdrop\s+(?:database|schema)\b/i, "deletes a database"],
];
/** Reads the whole line, because the pipe is the point. */
const PIPED_TO_SHELL = /\b(?:curl|wget|iwr|invoke-webrequest)\b[^;\n]*\|\s*(?:sudo\s+)?(?:ba|z|da)?sh\b/i;

/** Top-level folders that exist on real machines; `/api/v1` in an argument is a URL path, not a file. */
const SYSTEM_ROOT =
  /^\/(?:$|[a-z](?:\/|$)|(?:users|home|root|etc|usr|var|tmp|opt|bin|sbin|lib|proc|sys|mnt|media|srv|private|volumes|applications|library|cygdrive)(?:\/|$))/i;
const HOME =
  /^(?:~(?:[/\\]|$)|\$\{?(?:HOME|USERPROFILE|APPDATA|LOCALAPPDATA)\b|%(?:USERPROFILE|HOMEPATH|APPDATA|LOCALAPPDATA)%)/i;
const DRIVE = /^[a-z]:(?:[/\\]|$)/i;
const READS = /^(?:cat|ls|head|tail|less|wc|grep|rg|find|python3?|node|bun|bash|sh)\b/;

const win = process.platform === "win32";
/** Git Bash's `/c/x` is `C:/x`. */
const native = (p: string) => (win ? p.replace(/^\/(?:cygdrive\/)?([a-z])(?=\/|$)/i, "$1:/") : p);

function inside(folder: string, path: string): boolean {
  const r = relative(resolve(folder), path);
  return r === "" || (!/^\.\.(?:[/\\]|$)/.test(r) && !isAbsolute(r));
}

/** Heredoc text is file content, not commands, unless a shell reads it. */
function withoutHeredocs(command: string): string {
  return command.replace(
    /^(.*)<<-?\s*(["']?)(\w+)\2(.*)\n[\s\S]*?\n\s*\3[ \t]*$/gm,
    (all, before: string, _q, _tag, after: string) => (/\b(?:ba|z|da)?sh\b/.test(before) ? all : `${before}${after}`),
  );
}

/** Words of one command, unquoted, with `>file` and `--opt=path` reduced to the path. */
function words(segment: string): string[] {
  const raw = segment.match(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g) ?? [];
  return raw
    .flatMap((w) => w.replace(/["']/g, "").split(/\d?>>?&?|</))
    .map((w) =>
      w
        .replace(/^-{1,2}[\w-]+=/, "")
        .replace(/^[A-Za-z_]\w*=/, "")
        .replace(/[)}]+$/, "")
        .replace(/^[({]+/, ""),
    )
    .filter(Boolean);
}

/** The absolute path a word points at, "home" for the user's folder, or null when it is not a path that can leave. */
function target(word: string, cwd: string): string | null {
  if (word.includes("://") || /^\/dev\/(?:null|stdin|stdout|stderr|tty)$/.test(word)) return null;
  if (HOME.test(word)) return "home";
  if (DRIVE.test(word) || SYSTEM_ROOT.test(word)) return resolve(native(word));
  if (/(?:^|[/\\])\.\.(?:[/\\]|$)/.test(word) && !/\s/.test(word)) return resolve(cwd, word);
  return null;
}

const clip = (s: string) => (s.length > 140 ? `${s.slice(0, 137)}…` : s);

/** null = run it. */
export function shellRisk(command: string, scope: ShellScope): ShellRisk | null {
  const text = withoutHeredocs(command);
  if (PIPED_TO_SHELL.test(text)) return { effect: "ask", reason: `runs a script from the internet: ${clip(command)}` };
  let ask: ShellRisk | null = null;
  let cwd = scope.root;
  for (const segment of shellSegments(text)) {
    const why = DESTRUCTIVE.find(([re]) => re.test(segment))?.[1];
    if (why) ask ??= { effect: "ask", reason: `${why}: ${clip(segment)}` };
    const all = words(segment);
    // A program's own location (/usr/bin/python) is not a file it works on.
    const args = /^(?:\/usr|\/bin|\/mingw)/.test(all[0] ?? "") ? all.slice(1) : all;
    for (const word of args) {
      const to = target(word, cwd);
      if (!to) continue;
      if (to !== "home") {
        if ([scope.root, ...(scope.own ?? [])].some((f) => inside(f, to))) continue;
        if (READS.test(segment) && !segment.includes(">") && scope.readable?.some((f) => inside(f, to))) continue;
        if (scope.mainCheckout && inside(scope.mainCheckout, to))
          return {
            effect: "deny",
            reason:
              `${word} is not your workspace. Commands already start in your own worktree (${scope.root}), and only ` +
              "work done there counts. Run the command again without `cd`, using relative paths.",
          };
      }
      ask ??= { effect: "ask", reason: `reaches outside its own folder (${clip(word)}): ${clip(segment)}` };
    }
    const cd = /^(?:cd|pushd|set-location)$/i.test(all[0] ?? "") ? all[1] : undefined;
    if (cd && !HOME.test(cd)) cwd = resolve(cwd, native(cd));
  }
  return ask;
}
