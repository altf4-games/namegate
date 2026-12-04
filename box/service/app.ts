import { createHash } from "node:crypto";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { ExactHederaScheme as ServerScheme } from "@x402/hedera/exact/server";
import type { Llm } from "./llm.js";
import { Ledger, type Receipt } from "./receipts.js";
import { MAX_PROMPT_CHARS, MAX_TOKENS, validateCompletionRequest } from "./request.js";

export interface AppConfig {
  ledger: Ledger;
  llm: Llm;
  /** Account id that receives the payments: the servicer contract's account (0.0.x). */
  payTo: string;
  /** Price per request in tinybar: a fixed amount, or a function (the real server prices in US cents from the exchange-rate system contract). */
  priceTinybar: string | (() => Promise<{ tinybar: bigint; basis: string; rescue?: Record<string, unknown> }>);
  facilitatorUrl?: string;
  network?: `${string}:${string}`;
  maxConcurrent?: number;
  /** Shown by /info so other agents can find the endpoint and the contracts behind it. */
  info?: Record<string, unknown>;
  log?: (line: string) => void;
  /** The batch job's status, shown by /health so a stall is visible from outside. */
  settlement?: () => unknown;
  /** Where / sends a browser. Default /info. */
  rootRedirect?: string;
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export function createApp(cfg: AppConfig): Express {
  const network = cfg.network ?? "hedera:testnet";
  const log = cfg.log ?? ((l) => console.log(l));
  const limit = cfg.maxConcurrent ?? 1;
  let inFlight = 0;

  const facilitator = new HTTPFacilitatorClient({ url: cfg.facilitatorUrl ?? "https://api.testnet.blocky402.com" });
  const resourceServer = new x402ResourceServer(facilitator).register(network, new ServerScheme());

  // The receipt is written only after the facilitator reports a settled payment; the handler's answer is read back from
  // the buffered response so the receipt hashes exactly what the buyer received.
  resourceServer.onAfterSettle(async (ctx) => {
    try {
      const body = JSON.parse(Buffer.from((ctx.transportContext as { responseBody: Buffer }).responseBody).toString("utf8")) as {
        model: string; promptSha256: string; outputSha256: string; promptTokens: number; completionTokens: number;
      };
      const receipt: Receipt = {
        v: 1,
        ts: Math.floor(Date.now() / 1000),
        payer: String(ctx.result.payer ?? ""),
        txId: String(ctx.result.transaction),
        network: String(ctx.result.network),
        amountTinybar: String(ctx.requirements.amount),
        model: body.model,
        promptSha256: body.promptSha256,
        outputSha256: body.outputSha256,
        promptTokens: body.promptTokens,
        completionTokens: body.completionTokens,
      };
      const id = cfg.ledger.append(receipt);
      log(`receipt ${id} payer ${receipt.payer} tx ${receipt.txId} ${receipt.amountTinybar} tinybar`);
    } catch (e) {
      // The money has landed; without a receipt it stays unattested cash in the servicer rather than revenue.
      log(`could not record a receipt: ${(e as Error).message}`);
    }
  });

  const currentPrice = async (): Promise<{ tinybar: bigint; basis: string; rescue?: Record<string, unknown> }> => {
    if (typeof cfg.priceTinybar === "string") return { tinybar: BigInt(cfg.priceTinybar), basis: "fixed" };
    return cfg.priceTinybar();
  };

  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "8kb" }));
  // The public dashboard may be served from another origin and reads /info and /health from the browser. Reading is all
  // other origins get: the paid route answers no preflight and sends no CORS header.
  app.use((req, res, next) => {
    const readOnly = req.path === "/info" || req.path === "/health";
    if (readOnly && (req.method === "GET" || req.method === "OPTIONS")) {
      res.set({ "access-control-allow-origin": "*", "access-control-allow-methods": "GET, OPTIONS", "access-control-allow-headers": "ngrok-skip-browser-warning, content-type" });
      if (req.method === "OPTIONS") return void res.sendStatus(204);
    }
    next();
  });

  app.get("/", (_req, res) => res.redirect(302, cfg.rootRedirect ?? "/info"));
  app.get("/health", (_req, res) => res.json({ ok: true, inFlight, pending: cfg.ledger.pending().length, ...(cfg.settlement ? { settlement: cfg.settlement() } : {}) }));
  app.get("/info", async (_req, res) => {
    const price = await currentPrice();
    res.json({
      service: "box-bond compute",
      route: "POST /v1/complete",
      payment: { scheme: "exact", network, asset: "0.0.0", amountTinybar: price.tinybar.toString(), priceBasis: price.basis, payTo: cfg.payTo },
      ...(price.rescue ? { rescue: price.rescue } : {}),
      limits: { maxPromptChars: MAX_PROMPT_CHARS, maxTokens: MAX_TOKENS },
      receipts: cfg.ledger.all().length,
      ...cfg.info,
    });
  });

  // Order matters: a bad request and a busy box are both refused before the payment middleware can charge anything.
  const refuse = (req: Request, res: Response, next: NextFunction) => {
    const v = validateCompletionRequest(req.body);
    if (!v.ok) return void res.status(400).json({ error: v.error });
    if (inFlight >= limit) return void res.status(503).set("Retry-After", "10").json({ error: "the box is busy, try again shortly" });
    inFlight++;
    let released = false;
    const release = () => { if (!released) { released = true; inFlight--; } };
    res.on("close", release);
    res.on("finish", release);
    res.locals.request = v;
    next();
  };

  const pay = paymentMiddleware(
    {
      "POST /v1/complete": {
        accepts: [{ scheme: "exact", network, payTo: cfg.payTo, price: async () => ({ asset: "0.0.0", amount: (await currentPrice()).tinybar.toString() }) }],
        description: "One completion from a local model on a TPM-attested box",
      },
    },
    resourceServer,
  );

  app.post("/v1/complete", refuse, pay, async (_req, res) => {
    const { prompt, maxTokens } = res.locals.request as { prompt: string; maxTokens: number };
    try {
      const c = await cfg.llm.complete(prompt, maxTokens);
      res.json({
        output: c.text,
        model: c.model,
        promptSha256: sha256(prompt),
        outputSha256: sha256(c.text),
        promptTokens: c.promptTokens,
        completionTokens: c.completionTokens,
      });
    } catch (e) {
      // A failed model call returns an error status so the middleware does not settle the payment.
      log(`model call failed: ${(e as Error).message}`);
      res.status(502).json({ error: "the model did not answer" });
    }
  });

  return app;
}
