/**
 * Owner signatures over a safeTxHash, in the two ECDSA forms Safe.checkNSignatures accepts:
 *   eip712:  v 27 or 28, ecrecover(safeTxHash)
 *   eth_sign: v 31 or 32, ecrecover(keccak256("\x19Ethereum Signed Message:\n32" || safeTxHash), v - 4)
 * eth_sign here means personal_sign over the 32 raw hash bytes, which gives the same prefix.
 */
import { type Address, type Hex, concatHex, getAddress, hashMessage, isHex, recoverAddress, size, sliceHex, toHex } from "viem";

export type SignatureKind = "eip712" | "eth_sign";

function split(sig: Hex): { rs: Hex; v: number } {
  if (!isHex(sig) || size(sig) !== 65) throw new Error("a signature must be 65 bytes");
  return { rs: sliceHex(sig, 0, 64), v: Number(BigInt(sliceHex(sig, 64, 65))) };
}

/**
 * The 65-byte signature as the Safe contract wants it. A wallet returns v 27/28, and some
 * hardware wallet paths return v 0/1. For eth_sign the stored v is the ECDSA v + 4.
 */
export function normalizeSignature(sig: Hex, kind: SignatureKind): Hex {
  const { rs, v } = split(sig);
  let ecdsaV: number;
  if (v === 0 || v === 1) ecdsaV = v + 27;
  else if (v === 27 || v === 28) ecdsaV = v;
  else if (kind === "eth_sign" && (v === 31 || v === 32)) ecdsaV = v - 4;
  else throw new Error(`unsupported signature v ${v} for ${kind}`);
  const outV = kind === "eth_sign" ? ecdsaV + 4 : ecdsaV;
  return concatHex([rs, toHex(outV, { size: 1 })]).toLowerCase() as Hex;
}

/** The signer of a Safe-form signature (v 27/28 or 31/32), as the Safe contract recovers it. */
export async function recoverSafeSigner(safeTxHash: Hex, sig: Hex): Promise<Address> {
  const { rs, v } = split(sig);
  if (v === 27 || v === 28) return getAddress(await recoverAddress({ hash: safeTxHash, signature: sig }));
  if (v === 31 || v === 32) {
    const ecdsa = concatHex([rs, toHex(v - 4, { size: 1 })]);
    return getAddress(await recoverAddress({ hash: hashMessage({ raw: safeTxHash }), signature: ecdsa }));
  }
  throw new Error(`signature v ${v} is not an ECDSA owner signature`);
}
