/** The commands of a line, each a pipeline of stages, each stage its words with quotes removed and variables filled in. */
export type ShellSteps = string[][][];

const plainChar = /[\w./@=:+,%^~-]/;
/** Output thrown away or merged, the only redirects that change nothing. */
const quietRedirect = /^(?:2>\/dev\/null|>\/dev\/null|2>&1)(?=[\s;|&]|$)/;
/** Only names that mean nothing to the shell or to a program: `path=` in zsh, or `PATH=`, would change what the next word runs. */
const assignment = /^([a-z]|file|log|dir|out)=/;
const variable = /^\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})/;

/**
 * Splits a command line the way the shell would, or returns null as soon as it contains something this does not follow:
 * substitution, unquoted globs, brackets or backslashes, any other redirect, `&`, `||`, or a variable not set to a plain
 * text at the start of the same line. A variable may only be set before the first command.
 */
export function splitLine(command: string): ShellSteps | null {
  const steps: ShellSteps = [];
  const values = new Map<string, string>();
  let stages: string[][] = [];
  let words: string[] = [];
  let word: string | null = null;
  let start = 0; // where the current word begins in the command
  let assigned: [string, string] | null = null;

  const add = (text: string, at: number) => {
    if (word === null) [word, start] = ["", at];
    word += text;
  };
  const endWord = () => {
    if (word === null) return;
    const name = stages.length === 0 && words.length === 0 ? assignment.exec(command.slice(start))?.[1] : undefined;
    if (name) assigned = [name, word.slice(name.length + 1)];
    words.push(word);
    word = null;
  };
  /** Closes a command at `;`, a line end, `&&` or the end of the line. False when what stands there cannot be followed. */
  const endStep = (): boolean => {
    endWord();
    if (words.length === 0) return stages.length === 0; // nothing may follow a `|`
    if (assigned) {
      const [name, value] = assigned;
      if (steps.length > 0 || stages.length > 0 || words.length > 1 || !/^[\w./@:+,%-]+$/.test(value)) return false;
      values.set(name, value);
    } else steps.push([...stages, words]);
    [stages, words, assigned] = [[], [], null];
    return true;
  };
  /** The value of the variable at `i` and the length of its spelling. zsh reads `$f:t` and `$f[1]` as more than `$f`. */
  const expand = (i: number): [string, number] | null => {
    const found = variable.exec(command.slice(i));
    const value = found && values.get(found[1] ?? found[2]!);
    if (!found || value === undefined || value === null || /^[[:]/.test(command.slice(i + found[0].length))) return null;
    return [value, found[0].length];
  };

  let needsCommand = false; // after `&&`
  for (let i = 0; i < command.length; i++) {
    const char = command[i]!;
    const quiet = word === null ? quietRedirect.exec(command.slice(i)) : null;
    if (quiet) i += quiet[0].length - 1;
    else if (char === " ") endWord();
    else if (char === ";" || char === "\n") {
      if (char === ";" && needsCommand && word === null && words.length === 0) return null; // `a && ;`
      if (!endStep()) return null;
    } else if (char === "&") {
      endWord();
      if (command[++i] !== "&" || words.length === 0 || !endStep()) return null;
      needsCommand = true;
      continue;
    } else if (char === "|") {
      endWord();
      if (command[i + 1] === "|" || words.length === 0 || assigned) return null;
      stages.push(words);
      words = [];
    } else if (char === "'") {
      const end = command.indexOf("'", i + 1);
      if (end < 0) return null;
      add(command.slice(i + 1, end), i);
      i = end;
    } else if (char === '"') {
      add("", i);
      for (i++; command[i] !== '"'; i++) {
        const inner = command[i];
        if (inner === undefined || inner === "`") return null;
        if (inner === "\\" && /["\\$`]/.test(command[i + 1] ?? "")) add(command[++i]!, i);
        else if (inner === "$" && !/^["\s|)\\/]/.test(command.slice(i + 1))) {
          const value = expand(i);
          if (!value) return null;
          add(value[0], i);
          i += value[1] - 1;
        } else add(inner, i);
      }
    } else if (char === "$") {
      const value = expand(i);
      if (!value) return null;
      add(value[0], i);
      i += value[1] - 1;
    } else if (plainChar.test(char) && !(char === "=" && word === null)) add(char, i);
    else return null;
    if (char !== " " && char !== "\n" && char !== ";" && !quiet) needsCommand = false;
  }
  if (needsCommand || !endStep()) return null;
  return steps.length > 0 ? steps : null;
}
