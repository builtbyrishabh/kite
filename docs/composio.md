# Gmail through Composio

Digests go to one configured address. A requested draft stays unsent. Kite sends the emails you approve, to companies and to employers, with GMAIL_SEND_EMAIL and checks their threads with GMAIL_FETCH_MESSAGE_BY_THREAD_ID. [Applications by email](outreach.md#gmail) have to be turned on first. Kite also uses GMAIL_FETCH_EMAILS to look for separate Google failure notifications for those recipients. These checks need Gmail read access in addition to compose access. Kite uses labels, timestamps, headers and message text locally. It saves status, recipient and thread ID. For a client it also saves the sender and text of their latest reply, because you and the Writer need it for the answer. It copies no other inbound message to its database.

Kite asks for the address of the connected account with GMAIL_GET_PROFILE and shows it before you approve an email. It asks again when the connection changes and right before each send. Until Gmail names the address, you can’t approve an email, approved ones wait and Kite reads no conversation. It then asks again every 15 minutes, also while a conversation it waits for or still checks for answers belongs to another account. Kite saves the address with each email you approve, because [the approval covers no other sender](outreach.md#one-time-setup).

## Client conversations

Client outreach can go without files. Core still requires both PDFs before sending a job application. For a plain-text reply, Kite sends the thread ID, one recipient and the message text to `GMAIL_REPLY_TO_THREAD`. Composio supplies the reply subject and quotes the latest delivered message. Kite disables automatic signatures. A reply gets one request, a 20-second timeout and no redirects or retries.

The [archived toolkit catalog](https://github.com/ComposioHQ/composio/blob/1ac8d8a66b81c34bafdbce6a00cee05ce04ab79b/docs/public/data/toolkits.json#L17-L244) lists both thread tools in `20261208_00`. The [published tool schemas](https://github.com/ComposioHQ/composio/blob/6ea400b8fea07a4c2d0d5fa0a26142d5eded975e/ts/packages/cli/test/__mocks__/tools.json#L204117) cover `20261125_00`, an earlier version than Kite’s pin. The [reply receipt](https://github.com/ComposioHQ/composio/blob/6ea400b8fea07a4c2d0d5fa0a26142d5eded975e/ts/packages/cli/test/__mocks__/tools.json#L208918) contains a Gmail message ID and thread ID. Kite requires both IDs and a matching thread. Anything else leaves the reply unconfirmed. Check Sent before trying again.

Kite reads `messageText` from thread messages and requests `include_payload: true` for failure notices because metadata alone can omit the body. Kite skips sent messages and drafts, but still checks spam and trash. Kite marks a bounce only when a mail system reports a permanent failure in a delivery status code, action or clear failure subject. Delay warnings and receipts count as acknowledgments. Spam and ambiguous reports stop follow-ups for review and never count as a reply. Kite removes marked quotations and returns up to 8,000 characters of the latest human answer with its sender address. Spam, mail systems and no-reply addresses cannot supply a reply target. Missing or ambiguous sender details, a missing ID or an invalid timestamp also prevent a reply. So do several messages from people at the same newest time, because Kite can’t tell which one is the latest.

Kite recognizes automatic mail by an automatic reply header, a known automatic subject or an application receipt from a no-reply address. Acknowledgments keep job applications under watch. Clear opt-outs still count, except in spam. Spam never blocks an address or company. An opt-out blocks for good, so Kite only recognizes [clear English requests](../src/integrations/composio/replies.ts) in the first line of the message after a greeting, such as “Unsubscribe” or “Do not contact us again.” Quotes count as lines too, so a request below one never blocks. “Stop” only counts if they wrote nothing else. Kite blocks everyone who opted out, even if the same conversation has a failed delivery or a newer message from someone else. Other replies, including a bare “no”, stop follow-ups without blocking the company. For clients, Writer reads them and [prepares no answer](outreach.md) if the person doesn’t want to hear from you. A client opt-out is recorded as a reply in the job pipeline.

Kite checks up to 64,000 characters per message and 512,000 across a thread. It reads only JSON and at most 8 MiB per response, about twice what a thread of that length takes with its encoded parts. If a thread needs a larger response, more text, more than 1,000 inbound messages or more than 50 pages, Kite stops follow-ups at once and asks you to read the conversation in Gmail. It only reports a reply if it has seen one. An opt-out or a failed delivery it has already found still counts, also if a later page can’t be read. Other emails go out as planned. Empty threads and read errors remain unavailable. Kite names the company once per unavailable job thread and keeps checking on later scans.

## Try it offline

`createComposio()` uses an in-memory emulator. Both modes build the same HTTP request, including the pinned Gmail toolkit version, and parse the response through the same code. The emulator checks the request and returns synthetic IDs starting with `demo-`. Reading a demo thread always returns the same fictional inquiry. The emulator never calls Gmail or Composio.

Run `node --test tests/composio.test.ts` after installing dependencies. Tests intercept live-mode requests locally to check their exact JSON, cancellation, recipient restrictions, malformed responses and ambiguous writes. These tests do not verify a specific Gmail account or its permissions.

## Connect your own Gmail account

1. In the [Composio dashboard](https://dashboard.composio.dev/~/project/auth-configs), connect Gmail in your project and confirm the account is active. Review the [Gmail toolkit setup](https://docs.composio.dev/toolkits/gmail) and the permissions you grant. Google lists [`gmail.compose`](https://developers.google.com/workspace/gmail/api/auth/scopes) for managing drafts and sending mail.
2. In Kite, open **You → Accounts and limits**, choose **Connect Gmail** and enter the four values below. The desktop process stores the connection in an encrypted file using the operating system's credential store. The saved key is never returned with a workspace snapshot. Saving the settings does not test delivery.
3. Turn on **Email my shortlist** if you want automatic digests. Changing or removing the connection pauses these emails. Always verify the address first.

For a managed launch, pass all four environment variables to the desktop process instead. If even one is present, the desktop ignores the saved connection. An incomplete configuration disables mail. Keep the project key out of prompts, source files and client bundles.

| Environment variable | Adapter option | Value |
| --- | --- | --- |
| `COMPOSIO_API_KEY` | `apiKey` | Project API key |
| `COMPOSIO_USER_ID` | `userId` | Composio user ID that owns the connection |
| `COMPOSIO_CONNECTED_ACCOUNT_ID` | `connectedAccountId` | ID of the active Gmail account in that project |
| `KITE_DIGEST_RECIPIENT` | `digestRecipient` | Your own email address, exactly as entered for digests |

Live mode forwards the recipient, subject and body to Composio and Gmail. The adapter checks the exact digest address. It cannot verify ownership of that address. Use an account and recipient you control.

For applications and drafts, select a résumé under **You → Accounts and limits**. Kite generates a cover letter from the reviewed note. For each PDF the adapter requests a [Composio upload URL](https://docs.composio.dev/reference/v3/api-reference/files/postFilesUploadRequest), then uploads to S3 over HTTPS without forwarding the API key. For an approved application, Kite uploads both files first, then asks Gmail for the address and sends a single request. If the upload fails, the address has changed or you pause Kite, nothing is sent. The files can stay in provider storage, and Kite uploads them again next time. Digests and emails to companies have no attachments.

## Delivery and recovery

Kite uses the [v3 execute endpoint](https://docs.composio.dev/reference/v3/api-reference/tools/postToolsExecuteByToolSlug) with the [Gmail toolkit](https://docs.composio.dev/toolkits/gmail.md) pinned to `20261208_00`. The outer `user_id` selects the Composio user. The tool argument `user_id: "me"` selects the authenticated mailbox. `GMAIL_SEND_EMAIL` handles digests and approved emails, and `GMAIL_CREATE_EMAIL_DRAFT` handles drafts. Both use a single recipient, plain text and no automatic signature.

Kite requires HTTP 200, a successful tool result without an error, and a [message ID](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages) or [draft ID](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.drafts). A send receipt records Gmail acceptance. It does not prove delivery. If the request times out or the response is unrecognized, check Sent or Drafts before trying again. The adapter never retries writes automatically.
