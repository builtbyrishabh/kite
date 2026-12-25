import { spawn } from "node:child_process";
import { homedir, tmpdir, userInfo } from "node:os";

const errors = {
  unavailable: "CLI unavailable. Install the official CLI and restart Kite.",
  outdated: "This version does not work with Kite. Update the official CLI.",
  managed: "An administrator's MCP settings on this computer block Kite.",
  authentication: "Sign in with a subscription in the official CLI.",
  limited: "Usage limit reached. Try again after it resets.",
  timeout: "The request timed out. Try a smaller task.",
  cancelled: "Request cancelled.",
  invalid_request: "Check the model, input size and output schema.",
  invalid_output: "The CLI did not return the requested structured result.",
  failed: "The CLI failed. Check the installed version and connection.",
};

export class AgentError extends Error {
  readonly code: keyof typeof errors;

  constructor(provider: string, code: keyof typeof errors) {
    super(`${provider} · ${errors[code]}`);
    this.name = "AgentError";
    this.code = code;
  }
}

export interface Command {
  id: string;
  name: string;
  args: string[];
  cwd?: string;
  signal?: AbortSignal;
  timeout: number;
  input?: string;
  limit?: number; // Characters on each output channel
}

export interface Output {
  status: number | null;
  stdout: string;
  stderr: string;
}

// Neither credentials nor the parent agent's settings belong in a child process.
export function environment(): NodeJS.ProcessEnv {
  return {
    HOME: homedir(),
    PATH: process.env.PATH,
    USER: process.env.USER || userInfo().username,
    LANG: "en_US.UTF-8",
    TMPDIR: tmpdir(),
    NO_COLOR: "1",
  };
}

// Settles at most a second after the signal or the timeout, whatever the program does.
export function execute({ id, name, args, cwd, signal, timeout, input, limit = 1_048_576 }: Command) {
  return new Promise<Output>((resolve, reject) => {
    if (signal?.aborted) return reject(new AgentError(name, "cancelled"));
    const group = process.platform !== "win32";
    const child = spawn(id, args, {
      cwd,
      detached: group,
      windowsHide: true,
      env: environment(),
    });

    const output: Output = { status: null, stdout: "", stderr: "" };
    let error: AgentError | undefined;
    let grace: NodeJS.Timeout | undefined;
    const stop = (code: AgentError["code"]) => {
      if (error) return;
      error = new AgentError(name, code);
      // A CLI installed via npm can launch its native executable as a child.
      if (child.pid) {
        try {
          process.kill(group ? -child.pid : child.pid, "SIGKILL");
        } catch {
          // The process may already have exited.
        }
        // A descendant in another session survives and can hold the pipes open, so "close" may never come.
        grace = setTimeout(() => {
          for (const pipe of [child.stdin, child.stdout, child.stderr]) pipe.destroy();
          settle(null);
        }, 1_000);
      }
    };

    const cancel = () => stop("cancelled");
    signal?.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(() => stop("timeout"), timeout);
    child.once("error", () => stop("unavailable"));
    for (const channel of ["stdout", "stderr"] as const) {
      child[channel].setEncoding("utf8");
      child[channel].on("data", (text: string) => {
        if (error) return;
        // An answer must be complete. For diagnostics, the start is enough.
        const room = limit - output[channel].length;
        if (channel === "stdout" && text.length > room) return stop("invalid_output");
        output[channel] += text.slice(0, room);
      });
      child[channel].on("error", () => stop("failed"));
    }
    // A CLI can reject a flag or hit a usage limit before reading stdin.
    let inputError = false;
    child.stdin.on("error", () => { inputError = true; });
    const settle = (status: number | null) => {
      clearTimeout(timer);
      clearTimeout(grace);
      signal?.removeEventListener("abort", cancel);
      child.off("close", settle);
      if (error) return reject(error);
      if (inputError && status === 0) return reject(new AgentError(name, "failed"));
      resolve({ ...output, status });
    };
    child.once("close", settle);
    child.stdin.end(input);
  });
}
