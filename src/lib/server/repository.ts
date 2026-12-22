/**
 * Storage interface. The SQLite implementation is in sqlite.ts; a Postgres one can replace it
 * behind the same interface. Every method is async for that reason.
 */
import type { SafeTxJson } from "../serialize";

export interface ProposalRow {
  safeTxHash: string;
  chainId: number;
  safe: string;
  nonce: string;
  tx: SafeTxJson;
  title: string;
  /** The claimed creator address, or "unknown". Verified only if creatorSignature recovers to it. */
  createdBy: string;
  creatorSignature: string | null;
  createdAt: number;
  createdBlock: string;
  executedTxHash: string | null;
  executedBlock: string | null;
  cancelledAt: number | null;
  cancelledBy: string | null;
}

export interface SignatureRow {
  safeTxHash: string;
  signer: string;
  signature: string;
  kind: "eip712" | "eth_sign";
  createdAt: number;
}

export interface Repository {
  insertProposal(p: ProposalRow): Promise<"inserted" | "exists">;
  getProposal(safeTxHash: string): Promise<ProposalRow | null>;
  /** Newest nonce first. */
  listProposals(chainId: number, safe: string, limit: number, offset: number): Promise<ProposalRow[]>;
  /**
   * Inserts unless the Safe already has `max` open proposals (nonce >= minNonce, not executed,
   * not cancelled, not expired). The count and the insert are one transaction.
   */
  insertProposalWithQuota(p: ProposalRow, q: { minNonce: bigint; max: number; expiredBefore: number }): Promise<"inserted" | "exists" | "quota">;
  markCancelled(safeTxHash: string, by: string, at: number): Promise<void>;
  markExecuted(safeTxHash: string, txHash: string, block: string): Promise<void>;
  insertSignature(s: SignatureRow): Promise<"inserted" | "duplicate">;
  listSignatures(safeTxHash: string): Promise<SignatureRow[]>;
}
