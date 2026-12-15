import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const electron: string = createRequire(import.meta.url)("electron");
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, [".", ...process.argv.slice(2)], { stdio: "inherit", env });
child.on("exit", code => { process.exitCode = code ?? 1; });
