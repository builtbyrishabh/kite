import { z } from "zod";
import type { AgentProvider } from "../../core/ports.ts";

const packet = z.object({
  role: z.string().optional(),
  listing: z.object({ company: z.string(), title: z.string(), description: z.string() }).optional(),
  evidence: z.array(z.string()).optional(),
  openings: z.array(z.object({ company: z.string(), title: z.string() })).optional(),
  work: z.string().optional(),
});

// This offline fixture provider only runs in the isolated demo workspace.
export function demoAgent(): AgentProvider {
  return {
    id: "demo", name: "Demo",
    async status() { return { ready: true, message: "Simulated responses. No account used." }; },
    async run(request, signal, onEvent) {
      signal.throwIfAborted();
      onEvent?.("started");
      const { role, listing, evidence, openings, work } = packet.parse(request.input);
      const quote = listing?.description.slice(0, 140).trim() ?? "";
      const index = listing?.company === "Cirrus Studio" && evidence?.[1] ? 1 : 0;
      const proof = work ? evidence?.[1] : evidence?.[index];
      onEvent?.("completed");
      if (role === "writer" && listing) {
        return { subject: `${listing.title} at ${listing.company}`,
          body: `I’m interested in the ${listing.title} role at ${listing.company}. ${proof}\n\nWould a short walkthrough of that project help you assess the fit?`,
          quote, proofIndex: index };
      }
      if (role === "recruiter") {
        const job = openings?.[0];
        return { answer: job ? `I’d start with the ${job.title} opening at ${job.company}. Review the listing, then prepare a note using one concrete example from your profile.`
          : "Run a search to see the sample openings." };
      }
      if (role === "researcher" || role === "scout") {
        return { summary: `Compare the requirements for ${listing?.title} to a project you can demonstrate.`, quote,
          questions: ["What does the team want to ship in the first month?", "How does the team evaluate quality?"] };
      }
      if (work && proof && JSON.parse(work).body.includes(proof)) {
        return { verdict: "pass", summary: "The sample note uses the selected example.", findings: [] };
      }
      return { verdict: "needs_context", summary: "Check the edited sample against your evidence.", findings: [] };
    },
  };
}
