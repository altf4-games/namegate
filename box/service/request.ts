/** Bounds on what a buyer may ask for: the box is a small CPU machine, so every request is capped before payment. */
export const MAX_PROMPT_CHARS = 1000;
export const MAX_TOKENS = 128;
export const DEFAULT_MAX_TOKENS = 64;

export type CompletionRequest = { ok: true; prompt: string; maxTokens: number } | { ok: false; error: string };

export function validateCompletionRequest(body: unknown): CompletionRequest {
  if (typeof body !== "object" || body === null) return { ok: false, error: "body must be a JSON object with a prompt" };
  const { prompt, max_tokens: maxTokens } = body as { prompt?: unknown; max_tokens?: unknown };
  if (typeof prompt !== "string" || prompt.trim() === "") return { ok: false, error: "prompt must be a non-empty string" };
  if (prompt.length > MAX_PROMPT_CHARS) return { ok: false, error: `prompt must be at most ${MAX_PROMPT_CHARS} characters` };
  if (maxTokens === undefined) return { ok: true, prompt, maxTokens: DEFAULT_MAX_TOKENS };
  if (typeof maxTokens !== "number" || !Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > MAX_TOKENS) {
    return { ok: false, error: `max_tokens must be an integer from 1 to ${MAX_TOKENS}` };
  }
  return { ok: true, prompt, maxTokens };
}
