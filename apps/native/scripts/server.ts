// The server's half of `bun dev`: build it and run it, and again each time one of its files is saved.
import { watch } from "node:fs";
import { join } from "node:path";

const cwd = join(import.meta.dir, "../server");
const start = () => Bun.spawn(["cargo", "run"], { cwd, stdout: "inherit", stderr: "inherit" });

let server = start();
let restarted = Promise.resolve();
let saved: Timer | undefined;
watch(join(cwd, "src"), { recursive: true }, () => {
  // An editor can report one save several times.
  clearTimeout(saved);
  saved = setTimeout(() => {
    // One restart at a time: two would both want the port.
    restarted = restarted.then(async () => {
      server.kill();
      await server.exited;
      server = start();
    });
  }, 100);
});
