# Gmail through Composio

Digests go to one configured address. A requested draft stays unsent. A separate [outreach permission](outreach.md) enables sending new reviewed applications with GMAIL_SEND_EMAIL and checking their threads with GMAIL_FETCH_MESSAGE_BY_THREAD_ID. Kite also uses GMAIL_FETCH_EMAILS to look for separate Google failure notifications for those recipients. These checks need Gmail read access in addition to compose access. Kite uses labels, timestamps, headers and snippets locally. It saves status, recipient and thread ID without copying inbound messages to its database.

## Try it offline

`createComposio()` uses an in-memory emulator. Both modes build the same HTTP request, including the pinned Gmail toolkit version, and parse the response through the same code. The emulator checks the request and returns synthetic IDs starting with `demo-`. It never calls Gmail or Composio.

Run `node --test tests/composio.test.ts` after installing dependencies. Tests intercept live-mode requests locally to check their exact JSON, cancellation, recipient restrictions, malformed responses and ambiguous writes. These tests do not verify a specific Gmail account or its permissions.

## Connect your own Gmail account

1. In the [Composio dashboard](https://dashboard.composio.dev/~/project/auth-configs), connect Gmail in your project and confirm the account is active. Review the [Gmail toolkit setup](https://docs.composio.dev/toolkits/gmail) and the permissions you grant. Google lists [`gmail.compose`](https://developers.google.com/workspace/gmail/api/auth/scopes) for managing drafts and sending mail.
2. In Kite, open **Connections** and enter the four values below. The desktop process stores the connection in an encrypted file using the operating system's credential store. The saved key is never returned with a workspace snapshot. Saving the settings does not test delivery.
3. Turn on **Email my shortlist** if you want automatic digests. Changing or removing the connection pauses these emails. Always verify the address first.

For a managed launch, pass all four environment variables to the desktop process instead. If even one is present, the desktop ignores the saved connection. An incomplete configuration disables mail. Keep the project key out of prompts, source files and client bundles.

| Environment variable | Adapter option | Value |
| --- | --- | --- |
| `COMPOSIO_API_KEY` | `apiKey` | Project API key |
| `COMPOSIO_USER_ID` | `userId` | Composio user ID that owns the connection |
| `COMPOSIO_CONNECTED_ACCOUNT_ID` | `connectedAccountId` | ID of the active Gmail account in that project |
| `KITE_DIGEST_RECIPIENT` | `digestRecipient` | Your own email address, exactly as entered for digests |

Live mode forwards the recipient, subject and body to Composio and Gmail. The adapter checks the exact digest address. It cannot verify ownership of that address. Use an account and recipient you control.

For applications and drafts, select a résumé under Connections. Kite generates a cover letter from the reviewed note. For each PDF the adapter requests a [Composio upload URL](https://docs.composio.dev/reference/v3/api-reference/files/postFilesUploadRequest), then uploads to S3 over HTTPS without forwarding the API key. A failed upload can leave a file in provider storage, but Kite submits the Gmail request only after both uploads succeed. Digests have no attachments.

## Delivery and recovery

Kite uses the [v3 execute endpoint](https://docs.composio.dev/reference/v3/api-reference/tools/postToolsExecuteByToolSlug) with the [Gmail toolkit](https://docs.composio.dev/toolkits/gmail.md) pinned to `20261208_00`. The outer `user_id` selects the Composio user. The tool argument `user_id: "me"` selects the authenticated mailbox. `GMAIL_SEND_EMAIL` handles digests and `GMAIL_CREATE_EMAIL_DRAFT` handles drafts. Both use a single recipient, plain text and no automatic signature.

Kite requires HTTP 200, a successful tool result without an error, and a [message ID](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages) or [draft ID](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.drafts). A send receipt records Gmail acceptance. It does not prove delivery. If the request times out or the response is unrecognized, check Sent or Drafts before trying again. The adapter never retries writes automatically.
