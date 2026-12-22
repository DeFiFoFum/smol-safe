/**
 * Foundry `cast` commands that recompute the hashes of a proposal on chain, without this app.
 * A Ledger in blind EIP-712 mode shows the domain hash and the message hash; the message hash
 * is the last 32 bytes of Safe.encodeTransactionData.
 */
import type { Address } from "viem";

import { chainConfig } from "./chains";
import type { SafeTx } from "./safe";

const ARGS_SIG = "address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256";

function args(tx: SafeTx): string {
  return [tx.to, tx.value, tx.data, tx.operation, tx.safeTxGas, tx.baseGas, tx.gasPrice, tx.gasToken, tx.refundReceiver, tx.nonce]
    .map(String)
    .join(" ");
}

export function castCommands(chainId: number, safe: Address, tx: SafeTx) {
  const rpc = chainConfig(chainId).chain.rpcUrls.default.http[0];
  return {
    safeTxHash: `cast call --rpc-url ${rpc} ${safe} "getTransactionHash(${ARGS_SIG})(bytes32)" ${args(tx)}`,
    domainHash: `cast call --rpc-url ${rpc} ${safe} "domainSeparator()(bytes32)"`,
    messageHash: `cast call --rpc-url ${rpc} ${safe} "encodeTransactionData(${ARGS_SIG})(bytes)" ${args(tx)} | tail -c 65`,
  };
}
