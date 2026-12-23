import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";

export const toolchainEnv = {
  ...process.env,
  PATH: [dirname(process.execPath), join(homedir(), ".cargo/bin"), process.env["PATH"]].join(delimiter),
};
