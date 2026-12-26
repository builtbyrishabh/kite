import assert from "node:assert/strict";
import { test } from "node:test";
import { approach, contactSuggestion } from "../src/core/approach.ts";
import { manualOpening } from "../src/core/manual.ts";
import { matcher } from "../src/core/match.ts";
import { initialSettings } from "../src/core/model.ts";
import { searchPlan } from "../src/core/search-plan.ts";

const job = manualOpening({
  type: "addOpening", company: "Orbit Studio", title: "Full-stack Engineer",
  url: "https://example.test/opening", description: "Build a report dashboard.",
}, [], 1);
const invitation = "apply@example.test";
const applyUrl = "https://example.test/opening/apply";

test("a search excerpt needs an employer, the exact role and a named decision maker", () => {
  const page = { title: "Orbit Studio · Full-stack Engineer", description: "Hiring manager: Jo Silva.", url: "https://example.test/team" };
  assert.equal(contactSuggestion(job, page)?.name, "Jo Silva");
  for (const title of ["Orbit Studio", "Other Studio · Full-stack Engineer", "Orbit Studio · Designer"]) {
    assert.equal(contactSuggestion(job, { ...page, title }), undefined);
  }
  for (const description of ["Jo Silva leads engineering.", "Hiring manager: Ana Coe. Recruiter: Jo Silva."]) {
    assert.equal(contactSuggestion(job, { ...page, description }), undefined);
  }
  for (const description of ["Project owner: Ana Coe.", "Do not contact the team."]) {
    assert.equal(contactSuggestion({ ...job, description }, page), undefined);
  }
});

test("a board without an employment type can still describe an explicit contract or part-time role", () => {
  const settings = initialSettings("demo", true);
  Object.assign(settings.profile, { headline: "Product designer", skills: ["Figma"] });
  settings.searches = searchPlan(settings.profile, "projects").searches;
  const match = matcher(settings, Date.now());
  for (const terms of [
    "This is a six-month contract role.", "This role is part time.", "Employment type: Contract.",
    "Part-time position, 20 hours weekly.", "Work on a freelance basis.", "This is a 3 month contract.",
  ]) {
    const opening = { ...job, title: "Product Designer", description: terms + " Create a new design in Figma.",
      workMode: "remote" as const, location: "Worldwide" };
    assert.ok(Array.isArray(match(opening)), terms);
    assert.equal(approach(opening).project, true);
  }
  for (const [title, description] of [
    ["Contract Manager", "This is a contract manager role. Negotiate contracts with vendors."],
    ["Smart Contract Developer", "Review contracts and manage releases."],
    ["Product Designer", "Build a contract management tool for part-time employees."],
    ["Content Writer", "This is not a contract role."],
  ] as const) assert.equal(approach({ ...job, title, description }).project, false, title);
});

test("the named hiring contact and application instruction come from the listing", () => {
  const quote = "Hiring manager: Mira Patel.";
  const evidence = "Include an example of a similar workflow you have shipped.";
  const result = approach({ ...job, applyUrl, description: "You report to Ravi Singh. " + quote + "\n" + evidence });
  assert.deepEqual(result.person, { name: "Mira Patel", role: "Hiring manager", quote });
  assert.equal(result.route, "form");
  assert.equal(result.project, false);
  assert.equal(result.evidence, evidence);
  assert.equal(result.directAllowed, true);
  assert.equal(approach({ ...job, description: "Your recruiter is Arun Shah." }).person?.name, "Arun Shah");
  assert.equal(approach({ ...job, description: "Jo Silva is the project owner." }).person?.name, "Jo Silva");
  assert.equal(approach({ ...job, description: "Apply through the form below." }).route, "form");
  assert.equal(approach({ ...job, title: "Full-stack Engineer (no DMs)" }).directAllowed, false);
});

test("reporting lines, generic labels, multiple people and unrelated addresses are not contacts", () => {
  for (const description of [
    "You will report to Mira Patel, the CTO.", "Our founder is Mira Patel.",
    "Hiring manager: Hiring Team", "Recruiter: Unassigned", "Hiring manager: Mira Patel and Raj Shah.",
    "Project owner: To Be Confirmed.",
    "Hiring manager: Mira Patel.\nRecruiter: Raj Shah.", "Email the service desk at help@example.test.",
    "Recruiter: https://example.test/mira", "Hiring manager: mira@example.test",
  ]) {
    const result = approach({ ...job, description });
    assert.equal(result.person, undefined, description);
    assert.equal(result.route, "listing");
    assert.doesNotMatch(JSON.stringify(result), /@|https:/);
  }
});

test("a client post and an explicit application invitation use distinct routes", () => {
  const client = { ...job, source: { ...job.source, id: "hn-freelance" }, description: "Seeking freelancer for a remote project." };
  assert.equal(approach(client).route, "post");
  assert.equal(approach(client).project, true);
  assert.equal(approach({ ...job, kind: "contract" }).project, true);
  assert.equal(approach({ ...job, kind: "full-time", description: "You will lead a project with a freelancer." }).project, false);
  const description = "Send your CV to [contact in original post].";
  const result = approach({ ...client, description, invitation });
  assert.equal(result.route, "email");
  assert.equal(result.evidence, description);
  assert.doesNotMatch(JSON.stringify(result), /@/);
});

test("restrictions take precedence over an email invitation or a named recruiter", () => {
  for (const restriction of [
    "Please do not contact the hiring manager.", "No DMs.", "No unsolicited outreach.",
    "Please do not send me a DM.", "Kindly refrain from sending us a direct message.",
    "Please don’t email our team.", "No direct messages.", "No contact please.",
    "Only apply through the form.", "Apply via the careers page only.",
    "Applications must be submitted through our website.", "Online applications only.",
    "Do not send direct messages.", "We don't accept unsolicited emails.", "Email applications will not be considered.",
    "Please do not send applications by email.", "We don’t accept CVs via e-mail.", "Do not apply by email.",
    "No applications by email.", "Please refrain from submitting your application via email.",
    "We accept applications through our careers page exclusively.",
  ]) {
    const result = approach({ ...job, invitation, applyUrl, description: "Recruiter: Mira Patel. Share a portfolio. " + restriction });
    assert.equal(result.directAllowed, false, restriction);
    assert.equal(result.evidence, restriction);
    assert.equal(result.route, "form");
  }
});

test("conditional requirements alone do not prohibit the invited contact route", () => {
  for (const condition of ["Only apply if you are available in June.", "Please apply only if you live in India."]) {
    const result = approach({ ...job, invitation, description: condition });
    assert.equal(result.directAllowed, true, condition);
    assert.equal(result.route, "email");
  }
});

test("a pasted portal-only listing directs the applicant to the form without an application URL", () => {
  for (const description of [
    "Please do not send applications by email. We only accept applications through our portal.",
    "We only accept applications through our portal.", "We exclusively consider proposals submitted via the form.",
    "All applications must go through our careers page.", "We only accept online applications via our website.",
  ]) {
    const plan = approach({ ...job, description });
    assert.equal(plan.directAllowed, false, description);
    assert.equal(plan.route, "form", description);
  }
  const description = "We only accept applications from India. Apply using the form or send an email.";
  assert.equal(approach({ ...job, description }).directAllowed, true);
  assert.equal(approach({ ...job, description: "Build our mobile application and customer portal." }).route, "listing");
});
