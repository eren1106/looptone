// Show a song's file in the file manager of the computer that runs Looptone, with the file picked
// out where the system can do that.
import { spawn } from "node:child_process";
import { dirname } from "node:path";

/** The command that opens the file manager at `path`. */
export function revealCommand(
  path: string,
  platform: NodeJS.Platform = process.platform,
): string[] {
  // "/select," and the path go as two arguments, so a path with a space gets quoted on its own.
  if (platform === "win32") return ["explorer.exe", "/select,", path];
  if (platform === "darwin") return ["open", "-R", path];
  // Linux has no common way to pick out a file: open its folder.
  return ["xdg-open", dirname(path)];
}

export type Reveal = (path: string) => void;

/** Open the file manager at `path`. Explorer exits 1 even when it worked, so the result is ignored. */
export const reveal: Reveal = (path) => {
  const [bin = "", ...args] = revealCommand(path);
  spawn(bin, args, { stdio: "ignore", detached: true })
    .on("error", (e) => console.warn(`reveal ${path}:`, e.message))
    .unref();
};
