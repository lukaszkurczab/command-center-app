import { accessSync, constants, existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, isAbsolute, join, sep } from "node:path";
import { AppError, type DirectoryInspector, type ExecutableInspector } from "@command-center/core";

const invalid = (reason: string, message: string) => new AppError("VALIDATION", message, { reason });

export const directoryInspector: DirectoryInspector = {
  inspectGitDirectory(path) {
    if (!isAbsolute(path)) throw invalid("not_absolute", "Path must be absolute");
    let realPath: string;
    try {
      realPath = realpathSync.native(path); // native: also normalises letter case on APFS
      if (!statSync(realPath).isDirectory()) throw invalid("not_a_directory", "Path is not a directory");
    } catch (error) {
      if (error instanceof AppError) throw error;
      const denied = error instanceof Error && "code" in error && ["EACCES", "EPERM"].includes(String(error.code));
      throw denied
        ? invalid("access_denied", "No permission to read the directory")
        : invalid("not_found", "Directory does not exist");
    }
    const home = realpathSync.native(homedir());
    if (home === realPath || home.startsWith(realPath === sep ? sep : realPath + sep)) {
      throw invalid("too_broad", "The home directory and its parents cannot be a working directory");
    }
    // `.git` is a directory in a normal clone and a file in a worktree or submodule.
    if (!existsSync(join(realPath, ".git"))) throw invalid("not_a_git_repository", "Directory is not a git repository");
    return { realPath, name: basename(realPath) };
  },
};

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export const executableInspector: ExecutableInspector = {
  assertExecutable(path) {
    if (!isAbsolute(path)) throw invalid("not_absolute", "Path must be absolute");
    if (!isExecutable(path)) throw invalid("not_executable", "Path is not an executable file");
  },
  findClaude() {
    const fixed = [
      join(homedir(), ".local/bin/claude"),
      join(homedir(), ".claude/local/claude"),
      "/opt/homebrew/bin/claude",
      "/usr/local/bin/claude",
    ];
    const onPath = (process.env["PATH"] ?? "").split(delimiter).filter(isAbsolute).map((d) => join(d, "claude"));
    return [...new Set([...fixed, ...onPath])].filter(isExecutable);
  },
};
