/** Client for a local llama.cpp server (OpenAI-compatible chat endpoint). Bounded by a timeout; never retries a paid request. */
export interface Completion {
  text: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
}

export interface Llm {
  complete(prompt: string, maxTokens: number): Promise<Completion>;
}

export function llamaClient(baseUrl: string, timeoutMs = 90_000, fetchImpl: typeof fetch = fetch): Llm {
  return {
    async complete(prompt, maxTokens) {
      const res = await fetchImpl(`${baseUrl}/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messages: [{ role: "user", content: prompt }], max_tokens: maxTokens, temperature: 0.2 }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error(`model server answered ${res.status}`);
      const j = (await res.json()) as {
        model?: string;
        choices?: { message?: { content?: string } }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const text = j.choices?.[0]?.message?.content;
      if (typeof text !== "string") throw new Error("model server returned no completion");
      return { text, model: j.model ?? "unknown", promptTokens: j.usage?.prompt_tokens ?? 0, completionTokens: j.usage?.completion_tokens ?? 0 };
    },
  };
}
