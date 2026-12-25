import { z } from "zod";
import { clientsSchema } from "./clients/model.ts";
import { cvSchema, profileSchema } from "./model.ts";

export const proposalSchema = z.strictObject({
  ...profileSchema.pick({ headline: true, years: true, skills: true }).shape,
  evidence: profileSchema.shape.evidence.max(10),
  ...clientsSchema.pick({ offer: true, keywords: true }).shape,
  cv: cvSchema.omit({ contact: true }),
  dropped: z.int().nonnegative(),
});
export type Proposal = z.infer<typeof proposalSchema>;
