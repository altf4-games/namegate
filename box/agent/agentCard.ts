// The ERC-8004 registration file ("agent card") for an agent, and the data: URI that carries it fully on chain.
// Source: https://eips.ethereum.org/EIPS/eip-8004 (a draft; field names as of the text read 2026-12-04).
// Nothing is invented here: no supportedTrust (absent means the registration is for discovery only), no image.

export const ERC8004_TYPE = "https://eips.ethereum.org/EIPS/eip-8004#registration-v1";
export const HEDERA_TESTNET_CHAIN_ID = 296;

export interface Service {
  name: string;
  endpoint: string;
  version?: string;
}

export interface CardInput {
  name: string;
  description: string;
  agentId: bigint;
  registry: string;
  services: Service[];
  x402Support: boolean;
}

export interface AgentCard {
  type: string;
  name: string;
  description: string;
  services: Service[];
  x402Support: boolean;
  active: boolean;
  registrations: Array<{ agentId: number; agentRegistry: string }>;
}

export function registryCaip(registry: string, chainId: number = HEDERA_TESTNET_CHAIN_ID): string {
  if (!/^0x[0-9a-fA-F]{40}$/.test(registry)) throw new Error(`the registry must be an address, got ${registry}`);
  return `eip155:${chainId}:${registry}`;
}

export function agentCard(i: CardInput): AgentCard {
  if (i.agentId < 0n || i.agentId > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(`agent id ${i.agentId} does not fit a JSON number`);
  for (const s of i.services) if (!s.name || !s.endpoint) throw new Error(`a service needs a name and an endpoint: ${JSON.stringify(s)}`);
  return {
    type: ERC8004_TYPE,
    name: i.name,
    description: i.description,
    services: i.services,
    x402Support: i.x402Support,
    active: true,
    registrations: [{ agentId: Number(i.agentId), agentRegistry: registryCaip(i.registry) }],
  };
}

const PREFIX = "data:application/json;base64,";

export const dataUri = (card: AgentCard): string => PREFIX + Buffer.from(JSON.stringify(card), "utf8").toString("base64");

export function parseDataUri(uri: string): AgentCard {
  if (!uri.startsWith(PREFIX)) throw new Error("not a base64 JSON data URI");
  try {
    return JSON.parse(Buffer.from(uri.slice(PREFIX.length), "base64").toString("utf8")) as AgentCard;
  } catch {
    throw new Error("the data URI does not hold JSON");
  }
}
