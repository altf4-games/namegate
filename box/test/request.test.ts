import { test } from "node:test";
import assert from "node:assert/strict";
import { validateCompletionRequest, MAX_PROMPT_CHARS, MAX_TOKENS } from "../service/request.js";

test("a plain prompt is accepted with the default token cap", () => {
  const r = validateCompletionRequest({ prompt: "What is a bond coupon?" });
  assert.deepEqual(r, { ok: true, prompt: "What is a bond coupon?", maxTokens: 64 });
});

test("max_tokens is honoured up to the cap and refused beyond it", () => {
  assert.deepEqual(validateCompletionRequest({ prompt: "hi", max_tokens: 10 }), { ok: true, prompt: "hi", maxTokens: 10 });
  assert.equal(validateCompletionRequest({ prompt: "hi", max_tokens: MAX_TOKENS }).ok, true);
  assert.equal(validateCompletionRequest({ prompt: "hi", max_tokens: MAX_TOKENS + 1 }).ok, false);
  assert.equal(validateCompletionRequest({ prompt: "hi", max_tokens: 0 }).ok, false);
  assert.equal(validateCompletionRequest({ prompt: "hi", max_tokens: 1.5 }).ok, false);
});

test("the prompt must be a non-empty string within the length cap", () => {
  assert.equal(validateCompletionRequest({ prompt: "" }).ok, false);
  assert.equal(validateCompletionRequest({ prompt: "   " }).ok, false);
  assert.equal(validateCompletionRequest({ prompt: 5 }).ok, false);
  assert.equal(validateCompletionRequest({}).ok, false);
  assert.equal(validateCompletionRequest(null).ok, false);
  assert.equal(validateCompletionRequest({ prompt: "x".repeat(MAX_PROMPT_CHARS) }).ok, true);
  assert.equal(validateCompletionRequest({ prompt: "x".repeat(MAX_PROMPT_CHARS + 1) }).ok, false);
});

test("a refusal says why", () => {
  const r = validateCompletionRequest({ prompt: "x".repeat(MAX_PROMPT_CHARS + 1) });
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.error, /prompt/i);
});
