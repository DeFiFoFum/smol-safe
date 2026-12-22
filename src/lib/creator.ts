/**
 * Proposal creator proof: a personal_sign message that binds the creator address to one
 * chain, Safe and safeTxHash. Without it the creator field is an unverified claim.
 */
import { type Address, type Hex, getAddress, recoverMessageAddress } from "viem";

export function creatorMessage(chainId: number, safe: Address, safeTxHash: Hex): string {
  return `smol-safe proposal\nchain: ${chainId}\nsafe: ${getAddress(safe)}\nsafeTxHash: ${safeTxHash.toLowerCase()}`;
}

/** The message an owner or the verified creator signs to cancel a proposal in this app. */
export function cancelMessage(chainId: number, safe: Address, safeTxHash: Hex): string {
  return `smol-safe cancel proposal\nchain: ${chainId}\nsafe: ${getAddress(safe)}\nsafeTxHash: ${safeTxHash.toLowerCase()}`;
}

/** The address that signed the creator message, or null if the signature does not parse. */
export async function recoverCreator(chainId: number, safe: Address, safeTxHash: Hex, signature: Hex): Promise<Address | null> {
  try {
    return getAddress(await recoverMessageAddress({ message: creatorMessage(chainId, safe, safeTxHash), signature }));
  } catch {
    return null;
  }
}
