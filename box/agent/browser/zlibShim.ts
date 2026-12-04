// `gunzipSync` for the browser bundle of the replay. Browsers only decompress asynchronously (DecompressionStream), while the
// agent code decodes facts synchronously; so the page decompresses every gzip payload first (`preload`), and this returns the
// bytes it already has. A payload that was not preloaded is an error, never a guess.
const ready = new Map<string, Uint8Array>();
const keyOf = (b: Uint8Array) => Array.from(b.subarray(0, 64)).join(",") + `/${b.length}`;

export async function preload(gzipped: Uint8Array): Promise<void> {
  const stream = new Blob([gzipped as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip"));
  ready.set(keyOf(gzipped), new Uint8Array(await new Response(stream).arrayBuffer()));
}

export function gunzipSync(b: Uint8Array): { toString(enc?: string): string } {
  const out = ready.get(keyOf(b));
  if (!out) throw new Error("gzip payload was not preloaded");
  return { toString: () => new TextDecoder().decode(out) };
}

export function gzipSync(): never {
  throw new Error("the browser replay never compresses");
}
