import { decodeHTML } from "entities";
import { z } from "zod";
import { personalDeclaration } from "../../core/brief.ts";
import type { Listing } from "../../core/ports.ts";
import type { Feed } from "./http.ts";
import { description, field, isoDate, link, plainText, readJobs } from "./normalize.ts";

const timestamp = z.iso.datetime({ offset: true });
const job = z.object({
  id: z.int().positive(), internal_job_id: z.int().positive().nullable(),
  title: field, company_name: field.nullish(), location: z.object({ name: field }),
  absolute_url: link, content: description,
  first_published: timestamp.nullish(), updated_at: timestamp, application_deadline: timestamp.nullish(),
});

const question = z.object({
  label: z.string().optional(), required: z.boolean().optional(),
  fields: z.array(z.object({ name: z.string().optional(), type: z.string() })).max(20),
});
const groups = z.array(z.unknown()).max(200);
const details = z.object({
  questions: groups, location_questions: groups.nullish(), compliance: groups.nullish(),
  demographic_questions: z.object({ questions: z.array(z.object({ type: z.string() })).max(200) }).nullish(),
});

// Only open-ended work prompts can be offered to a writer. Leave ambiguous fields on the form.
function workPrompt(label: string, company: string) {
  if (!label || label.length > 1000 || /[\p{Cc}\p{Cf}<>@]|https?:|www\.|\b(?:ignore|instructions|prompt|system message)\b/iu.test(label)) return false;
  const text = label.replace(/\s+/g, " ").replace(/^(?:(?:please|briefly) )+/i, "");
  if (personalDeclaration(text)
    || /\b(?:e-?mail|phone|contact|address|names?|pronouns?|links?|urls?|website|linkedin|github|portfolio|references?|referrals?|hear about)\b/i.test(text)
    || /\b(?:salary|compensation|pay|rates?|fees?|wages?|ctc|annual package|expectations?|visa|sponsorship|citizen\w*|immigration|eligib\w*|work permit|clearance)\b/i.test(text)
    || /\b(?:consent|signature|certify|agree|accommodations?|age|birth|race|ethnic\w*|religion|gender|veteran|disabilit\w*|nationality|criminal|identity|demographic\w*|personal|yourself)\b/i.test(text)
    || /\b(?:locat\w*|relocat\w*|city|country|home|zip code|post ?code|time ?zone|residen\w*|based in|travel|available|availability|notice period|start date|graduation|employer)\b/i.test(text)
    || /\b(?:how many|how much|how soon|how long|how did you find|years? of experience|enter a number)\b/i.test(text)) return false;
  if (text.toLowerCase().replace(/\?$/, "") === "why " + company.toLowerCase()) return true;
  if (/^why (?:this (?:role|position|job|company)|us|should we hire you|are you (?:applying|interested)|(?:do you want|would you like) to (?:join|work|apply))\b/i.test(text)
    || /^(?:what (?:interests|excites|attracts|motivates) you|what makes you .*fit for|how would you contribute to)\b/i.test(text)) return true;
  if (!/^(?:describe|explain|outline|share|tell us|walk us through|give an example|summarize|how (?:did|would|do|have)|what|which)\b/i.test(text)) return false;
  return /\b(?:projects?|workflows?|challenges?|problems?|solutions?|achievements?|accomplishments?|impact|built|build|ship(?:ped)?|design(?:ed)?|solv(?:e|ed)|implement(?:ed)?|improv(?:e|ed)|experience with|proud of)\b/i.test(text);
}

function characterLimit(text: string) {
  // Word counts, minimum lengths and unspecified limits are not character caps.
  const match = /\b(?:max(?:imum)?(?: of)?|up to|no more than|limit(?:ed)? to)[:. ]+([\d,]+)[ -]+char(?:acter)?s?\b|\b([\d,]+)[ -]+char(?:acter)?s?\s+(?:max(?:imum)?|limit|or (?:less|fewer))\b/i.exec(text);
  const number = match?.[1] ?? match?.[2];
  if (!number || !/^(?:\d+|\d{1,3},\d{3})$/.test(number)) return;
  const limit = Number(number.replace(",", ""));
  if (limit > 0 && limit <= 5000) return limit;
}

function checklist(response: unknown, company: string) {
  const data = details.safeParse(response).data;
  if (!data) return;
  const form: NonNullable<Listing["form"]> = {
    questions: [], manual: data.demographic_questions?.questions.filter(q => q.type !== "input_hidden").length ?? 0,
  };
  // A file and pasted text can represent one document. Count the group once.
  for (const group of [data.questions, data.location_questions ?? [], data.compliance ?? []]) {
    for (const row of group) {
      const item = question.safeParse(row).data;
      if (!item) continue;
      const fields = item.fields.filter(f => f.type !== "input_hidden");
      if (!fields.length) continue;
      const { required } = item;
      if (group !== data.questions || required === undefined) { form.manual++; continue; }
      const document = ["resume", "cover_letter"].find(key => fields.every(f =>
        (f.name === key && f.type === "input_file") || (f.name === key + "_text" && f.type === "textarea")));
      if (document) {
        form[document === "resume" ? "cv" : "letter"] = required ? "required" : "optional";
        continue;
      }
      const input = fields[0]!;
      const text = item.label?.trim() ?? "";
      if (fields.length !== 1 || !/^question_\d+$/.test(input.name ?? "")
        || !["input_text", "textarea"].includes(input.type) || !workPrompt(text, company)) {
        form.manual++;
        continue;
      }
      const limit = characterLimit(text);
      form.questions.push({ text, required, ...(limit ? { limit } : {}) });
    }
  }
  return form;
}

function workMode(location: string): Listing["workMode"] {
  if (/\bhybrid\b/i.test(location)) return "hybrid";
  if (/\bon[- ]?site\b/i.test(location)) return "onsite";
  if (/^(?:fully |100% )?remote\b/i.test(location)) return "remote";
  return "unknown";
}

export function greenhouse(board: string, company = board): Feed {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(board)) throw new Error("Invalid Greenhouse board token.");
  const api = "https://boards-api.greenhouse.io/v1/boards/" + board + "/jobs";
  const website = "https://job-boards.greenhouse.io/" + board;

  function listing(row: z.infer<typeof job>): Listing | undefined {
    // A null internal ID denotes a prospect pool. Only open hosted posts for this board.
    if (row.internal_job_id === null) return;
    const url = new URL(row.absolute_url);
    const path = "/" + board + "/jobs/" + row.id;
    if (!["boards.greenhouse.io", "job-boards.greenhouse.io"].includes(url.hostname)
      || url.pathname.replace(/\/$/, "").toLowerCase() !== path.toLowerCase()) return;
    const location = row.location.name;
    return {
      // List and detail may use different Greenhouse aliases. Keep one origin for identity.
      externalId: String(row.id), url: website + "/jobs/" + row.id, company: row.company_name ?? company,
      title: row.title, location, workMode: workMode(location), kind: "unknown", skills: [],
      description: plainText(decodeHTML(row.content)).replace(/\S+@\S+/g, "[contact in original post]"),
      publishedAt: isoDate(row.first_published), updatedAt: isoDate(row.updated_at),
      expiresAt: isoDate(row.application_deadline),
    };
  }

  return {
    id: "greenhouse-" + board.toLowerCase(), name: company + " · Greenhouse", website,
    complete(summary, previous) {
      // Greenhouse lists can omit fields present on the individual post.
      if (!previous.updatedAt || !summary.updatedAt || summary.updatedAt > previous.updatedAt) return summary;
      return {
        ...summary, company: summary.company === company ? previous.company : summary.company,
        publishedAt: summary.publishedAt ?? previous.publishedAt, expiresAt: summary.expiresAt ?? previous.expiresAt,
        form: summary.form ?? previous.form,
      };
    },
    async read(get) {
      return readJobs(await get(api + "?content=true"), job, listing);
    },
    async lookup(id, get) {
      if (!/^[1-9]\d{0,15}$/.test(id)) throw new Error("Invalid Greenhouse job identifier.");
      const response = await get(api + "/" + id + "?questions=true");
      if (response === null) return null;
      const current = listing(job.parse(response));
      if (!current?.description || current.externalId !== id) throw new Error("Could not confirm the same job.");
      const form = checklist(response, current.company);
      if (form) current.form = form;
      return current;
    },
  };
}
