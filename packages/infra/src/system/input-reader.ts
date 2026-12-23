import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { basename, isAbsolute } from "node:path";
import { maxInputChars } from "@command-center/contracts";
import { AppError, type InputReader } from "@command-center/core";

const invalid = (reason: string, message: string) => new AppError("VALIDATION", message, { reason });
const maxTitle = 80;

export const inputReader: InputReader = {
  read(source) {
    if (source.kind === "text") {
      const first = source.text.trim().split(/\r?\n/, 1)[0]!.trim();
      return { text: source.text, title: first.length > maxTitle ? `${first.slice(0, maxTitle - 1)}…` : first };
    }
    return { text: readText(source.path), title: basename(source.path) };
  },
};

function readText(path: string): string {
  if (!isAbsolute(path)) throw invalid("not_absolute", "Path must be absolute");
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK); // a named pipe must not block the runtime
  } catch (error) {
    const denied = error instanceof Error && "code" in error && ["EACCES", "EPERM"].includes(String(error.code));
    throw denied ? invalid("access_denied", "No permission to read the file") : invalid("file_not_found", "File does not exist");
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw invalid("not_a_file", "Path is not a file");
    if (stat.size > maxInputChars * 4) throw invalid("too_large", "File is too large");
    const bytes = readFileSync(fd);
    if (bytes.includes(0)) throw invalid("not_text", "File is not a text file");
    const text = bytes.toString("utf8");
    if (text.length > maxInputChars) throw invalid("too_large", "File is too large");
    if (text.trim() === "") throw invalid("empty", "File is empty");
    return text;
  } finally {
    closeSync(fd);
  }
}
