import { type Chain, numberToHex } from "viem";

/** What to do after wallet_switchEthereumChain fails. */
export type SwitchErrorKind = "add" | "cancel" | "other";

/** EIP-1193 request function, as on window.ethereum. */
export type RequestFn = (args: { method: string; params?: unknown }) => Promise<unknown>;

const UNKNOWN_CHAIN = [/unrecognized chain id/i, /wallet_addEthereumChain/i];

/** The error and its nested errors (data.originalError, data, cause), without revisiting one. */
function errorChain(e: unknown): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const queue = [e];
  while (queue.length && out.length < 16) {
    const cur = queue.shift();
    if (!cur || typeof cur !== "object" || out.includes(cur as Record<string, unknown>)) continue;
    const o = cur as Record<string, unknown>;
    out.push(o);
    const data = o.data as Record<string, unknown> | undefined;
    queue.push(data?.originalError, data, o.cause);
  }
  return out;
}

/**
 * Classifies a wallet_switchEthereumChain error. 4001 (the user rejected) is a cancel. 4902, or
 * a message that names an unknown chain, means the wallet lacks the chain: some wallets send no
 * 4902 and only say "Unrecognized chain ID ... wallet_addEthereumChain".
 */
export function classifySwitchError(e: unknown): SwitchErrorKind {
  const chain = errorChain(e);
  if (chain.some((o) => o.code === 4001)) return "cancel";
  if (chain.some((o) => o.code === 4902)) return "add";
  if (chain.some((o) => typeof o.message === "string" && UNKNOWN_CHAIN.some((r) => r.test(o.message as string)))) return "add";
  return "other";
}

/**
 * Switches the wallet to `chain`, adding the chain first if the wallet lacks it. After an add it
 * switches once more, because some wallets add a chain without switching to it. A user rejection
 * at any step returns "cancelled"; any other error is thrown. It never retries more than once.
 * `mayProceed` is checked before each request; when it says no, the result is "blocked".
 */
export async function switchOrAddChain(
  request: RequestFn,
  chain: Chain,
  mayProceed: () => boolean = () => true,
): Promise<"switched" | "cancelled" | "blocked"> {
  const chainId = numberToHex(chain.id);
  const switchTo = () => request({ method: "wallet_switchEthereumChain", params: [{ chainId }] });
  if (!mayProceed()) return "blocked";
  try {
    await switchTo();
    return "switched";
  } catch (e) {
    const kind = classifySwitchError(e);
    if (kind === "cancel") return "cancelled";
    if (kind === "other") throw e;
  }
  if (!mayProceed()) return "blocked";
  try {
    await request({
      method: "wallet_addEthereumChain",
      params: [
        {
          chainId,
          chainName: chain.name,
          nativeCurrency: chain.nativeCurrency,
          rpcUrls: [...chain.rpcUrls.default.http],
          ...(chain.blockExplorers ? { blockExplorerUrls: [chain.blockExplorers.default.url] } : {}),
        },
      ],
    });
    if (!mayProceed()) return "blocked";
    await switchTo();
  } catch (e) {
    if (classifySwitchError(e) === "cancel") return "cancelled";
    throw e;
  }
  return "switched";
}
