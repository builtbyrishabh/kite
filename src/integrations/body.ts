// A Gmail page repeats each message as text and as encoded plain text and HTML, about eight bytes per character.
// Kite reads at most 512,000 characters of a thread, so this leaves room for twice that. Job feeds need less.
const byteLimit = 8 * 1024 * 1024;

export class ResponseTooLarge extends Error {}

// Count decoded bytes too, since Content-Length may refer to compressed data.
export async function readBoundedText(body: NonNullable<Response["body"]>) {
  const decoder = new TextDecoder();
  const reader = body.getReader();
  let size = 0;
  let text = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > byteLimit) {
      await reader.cancel();
      throw new ResponseTooLarge("The response exceeded the download limit.");
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

export async function readJson(response: Response): Promise<unknown> {
  if (!response.body || !response.headers.get("content-type")?.toLowerCase().includes("application/json")) {
    await response.body?.cancel();
    throw new Error("Expected a JSON response.");
  }
  const text = await readBoundedText(response.body);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("The response contained malformed JSON.");
  }
}
