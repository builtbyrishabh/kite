import type { Provider } from "../core/model.ts";

// Who runs each official CLI, and how to sign in to it.
const accounts: Record<string, { company: string; command: string }> = {
  claude: { company: "Anthropic", command: "claude auth login" },
  codex: { company: "OpenAI", command: "codex login" },
};
export const account = (provider: Provider) => accounts[provider.id];

// The window opens before the first check of the subscriptions has returned.
export const checking = (provider: Provider) => provider.message === "Connection not checked";

export function providerState(provider: Provider, demo: boolean) {
  return demo ? "Simulated" : checking(provider) ? "Checking…" : provider.ready ? "Signed in" : "Not signed in";
}
