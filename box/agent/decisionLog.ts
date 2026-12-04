import { gunzipSync, gzipSync } from "node:zlib";

/**
 * The agent's public record on an HCS topic, written BEFORE it acts: first the facts it was shown, then its decision with
 * the reasoning; after a bid (or a decision not to bid) an outcome message points back at the decision. A message over the
 * 1,024-byte chunk size is split by the Hedera SDK into up to 20 chunks that consensus orders together, so a record is
 * limited to just under 20 KB; a bigger one is refused before anything is sent (and, in the runner, before any bid).
 */
export interface LogSink {
  submit(message: string): Promise<{ sequence: string }>;
}

export const MAX_RECORD_BYTES = 19_000;
const PLAIN_LIMIT = 12_000;

export interface EncodedFacts {
  encoding: "json" | "gzip+base64";
  payload: string;
}

/** Facts go out as plain JSON when small, otherwise gzip+base64; either way `decodeFacts` returns the exact JSON string. */
export function encodeFacts(factsJson: string): EncodedFacts {
  if (Buffer.byteLength(factsJson) <= PLAIN_LIMIT) return { encoding: "json", payload: factsJson };
  return { encoding: "gzip+base64", payload: gzipSync(Buffer.from(factsJson)).toString("base64") };
}

export function decodeFacts(e: EncodedFacts): string {
  return e.encoding === "json" ? e.payload : gunzipSync(Buffer.from(e.payload, "base64")).toString("utf8");
}

export class DecisionLog {
  constructor(private readonly sink: LogSink) {}

  async post(record: Record<string, unknown>): Promise<{ sequence: string; bytes: number }> {
    const message = JSON.stringify(record);
    const bytes = Buffer.byteLength(message);
    if (bytes > MAX_RECORD_BYTES) throw new Error(`the ${String(record.type)} record is ${bytes} bytes; the limit is ${MAX_RECORD_BYTES}`);
    const { sequence } = await this.sink.submit(message);
    return { sequence, bytes };
  }
}
