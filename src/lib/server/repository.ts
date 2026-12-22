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
  createdBy: string;
  createdAt: number;
  createdBlock: string;
  executedTxHash: string | null;
  executedBlock: string | null;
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
  listProposals(chainId: number, safe: string): Promise<ProposalRow[]>;
  markExecuted(safeTxHash: string, txHash: string, block: string): Promise<void>;
  insertSignature(s: SignatureRow): Promise<"inserted" | "duplicate">;
  listSignatures(safeTxHash: string): Promise<SignatureRow[]>;
}
