# Using Kite

The sample workspace is the easiest place to start. Run `pnpm demo`. All names, companies, openings and replies in it are fictional. It stays offline, and every email and reply is simulated.

## The pages

- **Today** shows what waits for you, most urgent first: emails and answers to approve, replies, messages you send yourself, questions and WhatsApp requests. Below that you see what your team did in the last 24 hours and what happened since you were away. **Pause everything** stops searching, writing and sending.
- **Clients** lists the companies Kite found and projects that clients posted, by stage. A held company shows the reason.
- **Jobs** lists openings. **Strong** passed every check. **Worth checking** has an open question about eligibility, pay, skills or experience. **Drafts** and **Pipeline** hold your own work.
- **Team** shows what each of the six specialists does now, did last and does next. Here you change their subscription, model, instructions and permissions. **Activity** lists every scan, why openings were left out and which sources failed.
- **You**, at the bottom left, has three tabs: **Business** for your details, **Searches and sources**, and **Accounts and limits**.

![Clients in the sample workspace, with fictional companies that are ready, held or have replied](clients.png)

Press **⌘J** to talk to the Recruiter and **⌘K** to find a job or client. On Linux, use Ctrl.

## A tour of the sample

1. On **Today**, read an email under **Emails to approve**. Tick only this one and choose **Approve and send 1 email**. Kite simulates sending it, and a reply comes in. Kite then drafts an answer, which waits for your approval too.
2. Press **⌘J** and ask `Prepare a CV and cover letter for Cirrus Studio and answer “What similar workflow have you shipped?” within 200 characters.` Choose **Check brief for Cirrus Studio**, check the question and its limit, then choose **Prepare documents**. Read the letter, the CV, the answer and the review. Download one PDF or the bundle.
3. Ask `Shorten this cover letter.` Check the brief, keep the CV and the answers, and confirm the rewrite. Then add an invented number to the letter, choose **Save edits** and **Review documents**. The download stays locked until the edited version passes.
4. In **Jobs**, open Northstar Labs and choose **Prepare application**, then **Prepare documents**. When writing pauses, enter a fictional example of checking an answer against its source. Kite uses this fact for that opening only. You can also save the brief and come back through **Jobs → Drafts**.

More to try:

- **Find a job.** Ask `Find more jobs for my profile.` Choose **Find openings → Search the web → Follow board → Follow and scan**, then open Cedar Works. In **Application**, choose **Add employer questions** and tick **Also draft an introduction**. The introduction appears under **Contact**.
- **Pitch a posted project.** Under **Clients → Projects**, choose **Plan pitch** for Cirrus Studio. Draft a pitch, edit it, save it and have the new version reviewed. **Mark pitch sent** only records what you did yourself. After six days without a new stage, Kite reminds you to follow up.
- **Search by keyword.** Under **You → Searches and sources → Boards and feeds**, add `TypeScript` to **Jobicy keyword search**. Then choose **Scan now** on Jobs. Fieldstone Studio offers contract work, so it appears under **Clients → Projects**.
- **Bring in results.** Under **You → Searches and sources → Bring in results**, choose **Use sample results** to see how listings from [another agent](agent-workflow.md) are checked.

Quit the sample and run `pnpm start` for your own workspace. From there you can open the sample again under **You**. While the sample is open, your own workspace does nothing.

## Tell Kite what you do

The first start asks what you do. Drop a résumé (PDF, DOCX, TXT or Markdown, up to 5 MB), describe your business, or both. Kite opens the file on your device.

Then choose who reads it:

- **Claude Code or Codex**, on your own subscription. The screen shows exactly the text that will be sent, and you can change it. Kite has already taken out the email addresses, phone numbers and links it recognised, and what stands after “Address:” on the same line. Check the text for others, such as your street address or profile names. Nothing is sent before you press the button that names the subscription.
- **Kite on this device.** This uses your original text and sends nothing. It goes by the layout and finds less.

Check the summary. Complete an example that a line break cut short, tick the examples Kite may quote, choose clients, jobs or both, and start.

![The summary after the first start, filled in for a fictional designer](first-run.png)

**You → Business** holds the same details later, also companies per day and companies to skip. **Update from a résumé** lists what is new and keeps what you confirmed. New examples wait until you tick them. New skills, words, education and lines of work wait at their place until you add them. **Add everything new** does all of it at once, as far as there is room, except for examples you have already ticked, unticked or corrected. You can still take single things out before you save. Only empty fields are filled in. When you untick or correct an example, the same line in your work history follows. What you change in your work history never changes an example. If a ticked example loses its line there, Kite asks you to correct or untick it.

**Work history for tailored CVs** takes your roles with the most recent first, and education. The contact line is added to the PDF on your device, and no specialist sees it.

## Set up searches

After the first start, **You → Searches and sources** has a search for each kind of work you chose. These searches are remote only and have no minimum pay. Change titles, skills, focus areas, words to skip and pay there. Your country is under **Business**. If your work changes later, your searches stay as they are. **Suggest from profile** adds new ones.

The optional **Extra board search** phrase goes to Himalayas with your country. A [Jobicy keyword](sources.md#search-jobicy-through-mcp) is separate. [Sources](sources.md) lists what Kite reads and what each service receives.

For clients, Kite uses your offer and the words that show a company may need you. [Finding clients](outreach.md#finding-clients) explains how it picks companies and when it may email them.

## Prepare an application

Open a match or use **Add opening** to paste the company, title, public link and text of a posting. Kite saves a pasted opening outside the ranked matches and doesn’t visit the link. Check yourself that it is still open and that you may apply. If you have already applied, use **Jobs → Pipeline → Track an application** instead.

On **Application**, choose a cover letter, a tailored CV, form answers or a combination. For answers alone, clear both document boxes and add the exact questions with their character limits. **Instructions for this job** is for tone and focus. Facts belong under **Add a fact for this job** or, to use them again, under **You → Business**. Keep private data out of these texts.

The Writer writes letters and answers. The CV writer picks from your confirmed experience, skills and examples. The Reviewer reads the result separately. If it asks for changes, add the ones you agree with to the instructions and confirm a rewrite. You can keep the other parts unchanged. Every new version needs a new review.

After a pass, **Download PDF bundle** gives you single PDFs and a combined one in the order you choose. Copy form answers separately. Check every field, answer personal declarations yourself, submit on the employer’s site and then update the stage. Kite never submits the form.

If you already work in an agent, choose **Preview brief for another agent**. See [Use Kite with another agent](agent-workflow.md).

Some postings ask for applications by email. Kite can prepare those for your approval when you turn it on. See [Gmail](outreach.md#gmail).

## What runs automatically

Kite checks every minute, at the start and on wake whether a scan is due. By default one runs every six hours. Kite works only while it is open. On macOS it keeps working when you close the window, and stops when you quit. On Linux, closing the window quits it.

A scan ranks openings with rules on your device. It sends one silent desktop alert for up to five new strong matches. If your system mutes notifications, look at **Today**. Openings can close quickly, so check the employer’s page before you apply.

If client finding is on, Kite looks for companies as often as it scans for jobs. This needs Researcher, Writer and Reviewer on automatic, which is the default.

Automatic drafts for jobs start at **zero**. To turn them on, confirm examples of your work, keep Writer and Reviewer on automatic and set a number under **Team → Writer**. The limit counts all automatic attempts in the last 24 hours, also failed ones. Each draft uses up to one writing request and one review. What you ask for yourself doesn’t count.

If more openings qualify than the limit allows, Kite comes back to them in rank order on later scans, as long as they still appear as new, strong matches. Where the board supports it, Kite first checks that the opening is still there. A withdrawn one doesn’t use the limit. Each opening gets one alert and at most one automatic draft. Kite prepares no automatic email for an opening that you work on yourself, for example with a brief, a message, a confirmed contact or documents, even if you cancel that work. The CV writer runs only when you ask.

## Your data

Kite keeps your profile, the résumé PDF for applications, openings, notes, chat and drafts in SQLite files on your computer. Kite doesn’t encrypt them, so use a protected account on your computer. Saved keys for Composio, Reddit and Firecrawl are encrypted through the key store of your system. On Linux this needs a keyring such as GNOME Keyring or KWallet.

Reddit matches, web searches and results from another agent stay in memory for at most an hour unless you save one. [How Kite works](architecture.md) lists every table and what each service receives.
