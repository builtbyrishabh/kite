# Running outreach in Kite

Keep the desktop app running. Closing the window on macOS keeps the scheduler alive. On Linux, closing the window quits Kite. Quitting, sleeping or switching to the sample workspace suspends it. No live channel is active by default.

## At a glance

| | What Kite does | What you do |
| --- | --- | --- |
| Email to a company | Finds the company, writes and checks one email with up to two follow-ups. Sends them after your approval. | Approve on **Today** |
| Company Kite may not email | Prepares one short message if it doesn’t know the address or the country. Otherwise it says why it holds the company. | Send the message yourself |
| Application by email | Prepares and sends it, if the posting invites applications by email. | Turn it on, approve each one |
| Application on a website | Prepares the documents and answers. | Submit them yourself |
| WhatsApp group | Shows requests with a prepared reply. | Choose **Send reply** for each one |
| LinkedIn posts | Writes, checks and publishes them **without asking again**. | Tick the examples it may use |
| Reddit | Shows matching requests. | Answer yourself |

- **Five sends in 24 hours**, on all channels together.
- **Email only to general addresses** such as hello@, and only in the countries listed [below](#finding-clients).
- **Any answer ends the follow-ups**, also an automatic one.
- **Posts are read up to 600 characters.** Kite doesn’t see what a company writes further down.

## One-time setup

1. Confirm your profile, evidence, locations and pay filters. Mark previous submissions on existing openings. Under **Jobs → Pipeline → Track an application**, log any applications found elsewhere. Enter a public listing URL. Keep private invitation links out of this field. Kite holds automatic emails when the same company and title are already in the pipeline. Treat different titles and different employer names as separate leads when checking for duplicates.
2. Under Team, enable automatic Scout, Writer and Reviewer. Give Writer and Reviewer listing and evidence access. Set a daily writing budget above zero. Public posts share that budget with applications. A failed attempt still uses a slot.
3. Under **You → Accounts and limits**, enable the channels you want. Each has its own permission, so changing one never touches another. You can always switch email and the group off, also without a connection. Email permission lets Kite prepare applications. You approve each application, pitch sequence, answer and WhatsApp reply before it goes out. An approval covers the exact text, the recipient and the Gmail address shown when you approve. Kite asks Gmail for the address right before each send. If it is another one, the email waits for a new approval. If Gmail doesn’t name it, approved email waits and Kite asks again every 15 minutes. You have ten minutes to undo the approval of an email. A WhatsApp reply leaves at once. LinkedIn posts go out without a per-message prompt.
4. Check Activity for source results and agent decisions. **You → Accounts and limits** shows deliveries. A provider receipt confirms acceptance only. Unknown attempts are never replayed. Check them at the provider. An unconfirmed email stops the sequence and keeps the recipient claimed. Kite never writes a second answer to the same message after an unconfirmed one. Look under Sent, and answer in Gmail if it isn’t there. Check your Sent folder in Gmail before approving a repost with a previous delivery warning. If the application was sent, mark the opening as applied.

## Client work and follow-ups

Open **Contact** to see the original application route, any explicit hiring contact and the evidence behind it. Use **Find team pages** to look for a public source. Include the role title for a narrower search if you want to share it. Verify the person’s role in this opening before saving them. A founder title alone is insufficient. Kite never constructs an email address from a name or domain. When an updated listing names someone else, check the warning on **Contact** before using an earlier saved contact.

For a project, offer a specific first deliverable and ask about scope. For a job, introduce one relevant contribution. **Draft pitch** and **Draft introduction** start separate, reviewable drafts. Copy appears after a pass. Use the invited channel yourself. If a post restricts direct contact, follow the listed route. When a follow-up is due, check for a reply first. Drafting and recording a follow-up are separate actions.

Select **Client pitch** when recording a proposal to an agency or a prospective customer. It starts as **Pitch sent**. Offers, replies and screenings show up on Today. Applications and pitches awaiting a reply surface after six days. Use **Filter by stage → Delivery failed** to investigate bounced addresses separately. Dismissed roles also block automatic emails to matching company and title pairs.

Mark **Payment received** yourself when the money arrives. Kite counts paid records by source. It does not infer payment from an offer or a message.

## Finding clients

Under **You → Business**, turn on client finding, describe your offer and add keywords. Kite then looks for companies when you ask. While Researcher, Writer and Reviewer are on automatic, it also looks on its own, as often as it scans for jobs. This works without a job search too. Every sales email has to show your postal address. Without one, Kite only prepares messages to send yourself, for companies it may not email. The other companies wait and cost no start. Once you fill in the address, Kite writes to them too.

Under Team, Researcher needs access to public pages and your profile. Writer and Reviewer also need your confirmed examples. If access is missing, Kite names it and stops before the first request.

1. Kite reads [public launch and hiring posts](sources.md#where-companies-come-from) on Hacker News, up to 600 characters of each. A company needs one of your keywords in that part of a post from the last 45 days. Kite skips excluded companies and companies in your pipeline. One domain is one company, so the app, the documentation and the jobs page of a company never lead to a second email.
2. It reads the home page and up to four more pages of the company’s own website. No model is used up to this point. Kite holds a company if one of these is true:
   - The website may not be theirs. Its domain has to be the company’s name, or the name has to stand alone in the title or the copyright line. The domain can’t be parked or for sale.
   - A page that Kite read, or the first 600 characters of a post, asks senders to leave out sales messages. If a later post says so, Kite also stops the emails to them that haven’t left.
   - A page points to a country that Kite doesn’t write to, or to more than one country.
   - Somebody there already got a message or refused one.
3. Kite may email a company that passes if both of these are true. If not, it prepares a message to send yourself.
   - The website lists a general address such as hello@ on its own domain. An address doesn’t count if its page, its heading or its own line gives it to somebody else, such as applicants, existing clients, press, support or billing.
   - A line says where the company itself is, such as its address, its register entry or “We are based in Austin, Texas”. Customers, investors, owners, parent companies, events and open roles don’t count.
4. Researcher describes one likely need. The quote for the need must appear word for word on the website, and the quote for the country must be about the company’s own address or register. Writer drafts one email and up to two follow-ups from one confirmed example. Each follow-up adds something new, such as an open question or a smaller first step. Reviewer checks every text. One rewrite is allowed.
5. Each email waits for your approval. Kite adds your name, headline and postal address, and tells the company how to say no. Once the first email is out, you can only edit or remove the follow-ups that haven’t left, and one of them stays. To send none, choose **Skip**.

A message to send yourself passes the same checks. It has at most 80 words, no follow-ups, and ends with your name and headline. Copy it, open their contact page and send it. Then choose **I sent it**, so that Kite never emails them as well. Kite never opens a page by itself or submits a form. A message that waits for more than 14 days is written again, or closed if the company’s post is more than 45 days old.

Kite starts up to five companies in 24 hours, three by default, and looks at no more than twelve per search. At equal score, companies that Kite can email come first. A failed attempt counts. A company held before the research does not. Kite starts no further company while five or more messages are unsent. This counts emails and answers that wait for your approval, approved emails, follow-ups that are due and messages to send yourself. A held company shows the reason and a page to open, so you can write to them yourself.

If the home, contact or legal page can’t be read or a specialist fails, Kite tries again a day later. After a second failure it holds the company. **Try again** starts over at any time, unless Kite is working on the company or its email waits for you. Kite closes a company it hasn’t started when its post is more than 45 days old.

Kite emails companies in the United States, Canada, New Zealand, Ireland, France and Norway. In the United Kingdom, the website must show that the company is Ltd, PLC or LLP. The [rules and their sources](../src/core/clients/qualify.ts) are not legal advice. Check the law that applies to you.

Any reply, including an automatic acknowledgment, ends the follow-ups. Kite keeps checking the thread for 30 days after the last email it sent. It only reads while Gmail names the address that the email went out from. Otherwise it asks again every 15 minutes and goes on when that address is back. When a person replies, Writer drafts an answer and lists prices, dates and other decisions for you. The answer goes to the person who replied and waits for your approval. If they don’t want to hear from you, in any words or language, Writer prepares no answer and Kite asks you to read their reply. This is a guess, so it doesn’t block the address or close the company. A clear request to stop blocks the address and every address at the same company, including those on parts of its domain such as `jobs.`. At a public provider such as gmail.com, it blocks that one address. If the sender uses another company’s domain or a different public mailbox, check both addresses in the warning. A newer message from a person stops the queued answer. An automatic acknowledgment leaves it in place. Spam or an unclear delivery report also ends the follow-ups. It doesn’t count as a reply. Activity asks you to check it in Gmail. If they ask when you are available, the answer says that you will confirm it. If Kite can’t draft one, it tries again an hour later and then leaves the answer to you in Gmail. Mark a company as won or closed to stop every email that hasn’t left.

## Gmail

[Connect Composio](composio.md) and choose a searchable résumé PDF under **You → Accounts and limits**. Check the file, then tick **Prepare applications by email for my approval**. Replacing or removing the PDF turns this off until you turn it on again. The profile importer never selects a file for employers.

Every scan checks for a strong match first seen after activation. The listing must be from Hacker News or Himalayas, published or updated within seven days and confirmed through its detail endpoint. Only one explicit invitation to email an application qualifies. The address stays out of the agent request. Special subject lines, additional materials, web forms and any mention of PDFs or attachments need manual handling. If Kite detects a ban on automated submissions, the opening goes to **Worth checking** and you can still request a draft. If the instructions require your own words or reject AI-written applications, Kite also pauses the application writers. Always check the original wording because the rules recognize only common phrases.

Writer drafts against one confirmed example. Reviewer must pass the exact draft. Kite signs the note with the profile name and renders the same text as a cover letter in a hidden view. Both the résumé and cover letter go with each live draft or application. Each application waits until you approve its exact text, then leaves ten minutes later unless you undo it. Kite attempts each address once and records Applied when Gmail accepts a send. Changing accounts clears permission.

With the same mailbox connected, Kite checks threads for 30 days after the last email, including stopped sequences. Automatic receipts leave an application open. A screening request can surface later. Likely declines and failed deliveries have their own stages. Kite also searches for separate Google failure notices naming the recipient after the attempt. These checks use message metadata and text. Verify the result in Gmail, especially for archived replies, other languages, new threads or missing thread IDs. Only approved pitch sequences include follow-ups. Kite never submits a web form automatically.

## Employer forms

On supported Greenhouse openings, Kite reads the public form details. Check the listed résumé and letter requirements. **Add employer questions** copies eligible work prompts and known character limits into the editable brief. Unspecified limits start at 500. If a prompt disappears or a cap gets shorter, review the latest form and choose **Update employer questions**. Kite keeps your own questions and instructions. The live form is authoritative. Names, contact details, compensation, authorization and other declarations belong on the employer’s form.

Use **Add opening** for a posting you found elsewhere. A pending handoff from Recruiter, a manual brief or existing application documents hold automatic email for the opening and recognized reposts. A failed or cancelled request stays on hold. Use **Jobs → Drafts** to resume.

On **Application**, choose a cover letter, tailored CV, form answers or a combination. After review, download individual PDFs or choose **Download PDF bundle** for a ZIP that includes both files and a combined copy in either order. Paste the answers separately. The short email path still offers **Download application PDFs** using the PDF from **You → Accounts and limits** and the reviewed note, with the résumé first. Neither download needs Gmail or changes the stage.

Check every answer and handle declarations yourself. Set the stage after you see the employer’s confirmation. Use **Talent network** when a recruiter is collecting profiles for future work. **Screening** is for an action such as recording a video. Notes and existing drafts stay available when the listing expires.

## WhatsApp

Kite uses the optional third-party [wacli](https://github.com/openclaw/wacli) linked-device client. Check its account and storage implications before linking. Its local sync can contain other chats. Kite requests the selected group only and does not forward conversations to a model.

1. Install a compatible wacli on the desktop PATH. Run `wacli auth` and link the intended account. Keep `wacli sync --follow` running independently.
2. Use `wacli groups list --json` to find the group. Paste its numeric ID ending in `@g.us` under **You → Accounts and limits**. This lets Kite watch the group and prepare replies. It doesn’t let Kite write there by itself.
3. Each minute when idle Kite checks the latest 100 messages. It looks for messages from the last day that name a skill in your profile and someone for the work or money for it. It skips your own messages, forwards, deleted messages, common job-seeking posts, unpaid work and posts that say not to reply. The rules are wide on purpose, so some cards won’t be real requests.
4. A request appears once under **Needs you** on Today, with its text and the exact reply. What the person writes afterwards appears on the same card. The reply says that Kite is an automated assistant and asks about scope. Everyone in the group can see it. Choose **Send reply** or **Not relevant**. Nothing is sent until you choose.
5. Your click covers exactly the card on screen, also while Kite scans or writes. Before sending, Kite checks that it isn’t paused, that the group and the linked account are the same, that the daily limit has room and that you haven’t answered this person before. It also reads what this person wrote since the request. If that includes a message the card didn’t show, Kite adds it and sends nothing. Read it and decide again. Kite doesn’t judge by itself whether they still want an answer. If they sent something that Kite can’t show completely, such as a voice note, a picture or a very long text, nothing is sent either. Check the group then. If the request was changed or deleted, Kite closes the card and sends nothing. Kite sends once. If WhatsApp doesn’t confirm the reply, check the group. Kite won’t send it again.
6. If someone quotes Kite’s reply, Kite tells you once per message, also for a voice note, a picture or a long text that it can’t read. Read and answer it in WhatsApp, then choose **Done**. Everything else in the group stays silent.
7. Kite writes to a person once, also if you choose another group or link another account later. It shows no new requests from people who asked an earlier version for no replies. It knows people by their WhatsApp sender ID.

Kite stores the text of a request, what the person wrote since and their sender ID only while the request waits for you. It removes them from the workspace when you send the reply or choose **Not relevant**, and when the message is a day old. If Kite is closed then, that happens at the next start. After that the workspace keeps the group ID, hashed participant and message identifiers, the time, the matched skill, the ID of Kite’s reply and the state. If Kite can’t read the group, it says so once, keeps the open requests and tries again. It turns the group off when another account is linked. wacli can’t tie a message to an account, so don’t link another one while a reply is on its way. Clear the group ID to stop.

## LinkedIn

Launch with `KITE_LINKEDIN_MEMBER` set to the member ID without the URN prefix and `KITE_LINKEDIN_TOKEN` set to a [Share on LinkedIn](https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/share-on-linkedin) OAuth token with `w_member_social`. Do not put tokens in source files or agent instructions. The app reads these at launch.

Under **You → Accounts and limits → LinkedIn posts**, tick only examples that may become public and choose **Save publishing settings**. After a job scan, Kite writes, checks and publishes one post per ticked example, with at least 72 hours between attempts. This needs **Automatic drafts per 24 hours** above zero, and Writer and Reviewer on automatic. Writer and Reviewer work from that example only. Posts go to the public feed. Untick everything and save to stop. Each example gets one attempt. It is used up even if the check fails or the daily limit is full at that moment. Changing the member clears the grant. An example that you change or remove loses its permission, even if you add the same sentence again.

## Limits

All channels together allow at most five sends in any 24 hours: emails, follow-ups, answers, applications, WhatsApp replies and LinkedIn posts. An attempt counts unless Kite knows that nothing was sent. The shortlist to your own address and Gmail drafts don’t count. When the limit is reached, approved email waits, and Today shows when the next one can go. Kite retries a failed connection after 15 minutes and an unavailable job board after one hour. A failed document upload needs your approval again. Pausing an upload keeps the approval. After an unconfirmed send, all other email waits an hour. An unreadable thread waits an hour without delaying other mail. After 30 days without a successful read, Kite stops that message. WhatsApp replies are a fixed text and don’t use the writing budget. The group, mail and publishing adapters have offline contract tests. A real account is required to verify live permissions and delivery.
