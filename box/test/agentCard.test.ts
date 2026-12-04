import { test } from "node:test";
import assert from "node:assert/strict";
import { agentCard, dataUri, parseDataUri, registryCaip, ERC8004_TYPE } from "../agent/agentCard.js";

const REG = "0x8004A818BFB912233c491871b3d84c89A494BD9e";
const base = { name: "Box Bond treasury", description: "d", agentId: 7n, registry: REG, services: [{ name: "web", endpoint: "https://box-bond.vercel.app/" }], x402Support: true };

test("the card has the fields the ERC requires, with the agent's own id and registry", () => {
  const c = agentCard(base);
  assert.equal(c.type, "https://eips.ethereum.org/EIPS/eip-8004#registration-v1");
  assert.equal(ERC8004_TYPE, c.type);
  assert.equal(c.name, "Box Bond treasury");
  assert.equal(c.description, "d");
  assert.equal(c.active, true);
  assert.equal(c.x402Support, true);
  assert.deepEqual(c.registrations, [{ agentId: 7, agentRegistry: `eip155:296:${REG}` }]);
  assert.deepEqual(c.services, [{ name: "web", endpoint: "https://box-bond.vercel.app/" }]);
});

test("the registry is written as namespace:chainId:address with Hedera testnet's chain id", () => {
  assert.equal(registryCaip(REG), `eip155:296:${REG}`);
  assert.equal(registryCaip(REG, 295), `eip155:295:${REG}`);
});

test("an agent with no x402 service says so", () => {
  assert.equal(agentCard({ ...base, x402Support: false }).x402Support, false);
});

test("no supportedTrust and no image are invented", () => {
  const c = agentCard(base) as unknown as Record<string, unknown>;
  assert.equal("supportedTrust" in c, false);
  assert.equal("image" in c, false);
});

test("an agent id that is not a safe integer is refused rather than rounded", () => {
  assert.throws(() => agentCard({ ...base, agentId: 2n ** 60n }), /agent id/);
  assert.throws(() => agentCard({ ...base, agentId: -1n }), /agent id/);
});

test("a service without a name or endpoint is refused", () => {
  assert.throws(() => agentCard({ ...base, services: [{ name: "", endpoint: "x" }] }), /service/);
  assert.throws(() => agentCard({ ...base, services: [{ name: "web", endpoint: "" }] }), /service/);
});

test("a registry that is not an address is refused", () => {
  assert.throws(() => registryCaip("0x1234"), /address/);
});

test("the data URI round-trips the card byte for byte", () => {
  const c = agentCard(base);
  const uri = dataUri(c);
  assert.ok(uri.startsWith("data:application/json;base64,"));
  assert.deepEqual(parseDataUri(uri), c);
});

test("a data URI that is not base64 JSON is refused", () => {
  assert.throws(() => parseDataUri("https://example.com/a.json"), /not a base64 JSON data URI/);
  assert.throws(() => parseDataUri("data:application/json;base64,bm90IGpzb24="), /does not hold JSON/);
});
