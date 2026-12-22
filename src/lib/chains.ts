import { defineChain, type Address, type Chain } from "viem";

/** Safe v1.4.1 canonical deployment addresses (same on every chain that has them). */
export interface SafeContracts {
  safeL2Singleton: Address;
  /** The non-L2 singleton. It has no code on Bittensor testnet (945). */
  safeSingleton: Address | null;
  proxyFactory: Address;
  multiSend: Address;
  multiSendCallOnly: Address;
  fallbackHandler: Address;
  signMessageLib: Address;
  createCall: Address;
  simulateTxAccessor: Address;
}

const SAFE_141: SafeContracts = {
  safeL2Singleton: "0x29fcB43b46531BcA003ddC8FCB67FFE91900C762",
  safeSingleton: "0x41675C099F32341bf84BFc5382aF534df5C7461a",
  proxyFactory: "0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67",
  multiSend: "0x38869bf66a61cF6bDB996A6aE40D5853Fd43B526",
  multiSendCallOnly: "0x9641d764fc13c8B624c04430C7356C1C7C8102e2",
  fallbackHandler: "0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99",
  signMessageLib: "0xd53cd0aB83D845Ac265BE939c57F53AD838012c9",
  createCall: "0x9b35Af71d77eaf8d7e40252370304687390A1A52",
  simulateTxAccessor: "0x3d4BA2E0884aa488718476ca2FB8Efc291A46199",
};

export const bittensor = defineChain({
  id: 964,
  name: "Bittensor EVM",
  nativeCurrency: { name: "TAO", symbol: "TAO", decimals: 18 },
  rpcUrls: { default: { http: ["https://lite.chain.opentensor.ai"] } },
});

export const bittensorTestnet = defineChain({
  id: 945,
  name: "Bittensor EVM Testnet",
  nativeCurrency: { name: "TAO", symbol: "TAO", decimals: 18 },
  rpcUrls: { default: { http: ["https://test.chain.opentensor.ai"] } },
  testnet: true,
});

export interface ChainConfig {
  chain: Chain;
  safe: SafeContracts;
}

export const CHAINS: Record<number, ChainConfig> = {
  [bittensor.id]: { chain: bittensor, safe: SAFE_141 },
  [bittensorTestnet.id]: { chain: bittensorTestnet, safe: { ...SAFE_141, safeSingleton: null } },
};

export function chainConfig(chainId: number): ChainConfig {
  const c = CHAINS[chainId];
  if (!c) throw new Error(`unsupported chain ${chainId}`);
  return c;
}

export function isSupportedChain(chainId: number): boolean {
  return chainId in CHAINS;
}
