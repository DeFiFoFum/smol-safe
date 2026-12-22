import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { ProposalRow, Repository, SignatureRow } from "./repository";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS proposals (
  safe_tx_hash TEXT PRIMARY KEY,
  chain_id INTEGER NOT NULL,
  safe TEXT NOT NULL,
  nonce TEXT NOT NULL,
  tx_to TEXT NOT NULL,
  tx_value TEXT NOT NULL,
  tx_data TEXT NOT NULL,
  tx_operation INTEGER NOT NULL,
  tx_safe_tx_gas TEXT NOT NULL,
  tx_base_gas TEXT NOT NULL,
  tx_gas_price TEXT NOT NULL,
  tx_gas_token TEXT NOT NULL,
  tx_refund_receiver TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL,
  creator_signature TEXT,
  created_at INTEGER NOT NULL,
  created_block TEXT NOT NULL,
  executed_tx_hash TEXT,
  executed_block TEXT
);
CREATE INDEX IF NOT EXISTS proposals_safe ON proposals (chain_id, safe, nonce);
CREATE TABLE IF NOT EXISTS signatures (
  safe_tx_hash TEXT NOT NULL REFERENCES proposals (safe_tx_hash),
  signer TEXT NOT NULL,
  signature TEXT NOT NULL,
  kind TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (safe_tx_hash, signer)
);
`;

type Row = Record<string, unknown>;

function toProposal(r: Row): ProposalRow {
  return {
    safeTxHash: r.safe_tx_hash as string,
    chainId: Number(r.chain_id),
    safe: r.safe as string,
    nonce: r.nonce as string,
    tx: {
      to: r.tx_to as string,
      value: r.tx_value as string,
      data: r.tx_data as string,
      operation: Number(r.tx_operation),
      safeTxGas: r.tx_safe_tx_gas as string,
      baseGas: r.tx_base_gas as string,
      gasPrice: r.tx_gas_price as string,
      gasToken: r.tx_gas_token as string,
      refundReceiver: r.tx_refund_receiver as string,
      nonce: r.nonce as string,
    },
    title: r.title as string,
    createdBy: r.created_by as string,
    creatorSignature: (r.creator_signature as string | null) ?? null,
    createdAt: Number(r.created_at),
    createdBlock: r.created_block as string,
    executedTxHash: (r.executed_tx_hash as string | null) ?? null,
    executedBlock: (r.executed_block as string | null) ?? null,
  };
}

export class SqliteRepository implements Repository {
  private db: DatabaseSync;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    this.db.exec(SCHEMA);
    const cols = (this.db.prepare("PRAGMA table_info(proposals)").all() as Row[]).map((c) => c.name);
    if (!cols.includes("creator_signature")) this.db.exec("ALTER TABLE proposals ADD COLUMN creator_signature TEXT");
  }

  async insertProposal(p: ProposalRow): Promise<"inserted" | "exists"> {
    const r = this.db
      .prepare(
        `INSERT OR IGNORE INTO proposals (safe_tx_hash, chain_id, safe, nonce, tx_to, tx_value, tx_data, tx_operation,
          tx_safe_tx_gas, tx_base_gas, tx_gas_price, tx_gas_token, tx_refund_receiver, title, created_by, creator_signature, created_at, created_block)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        p.safeTxHash, p.chainId, p.safe, p.nonce, p.tx.to, p.tx.value, p.tx.data, p.tx.operation,
        p.tx.safeTxGas, p.tx.baseGas, p.tx.gasPrice, p.tx.gasToken, p.tx.refundReceiver, p.title, p.createdBy, p.creatorSignature, p.createdAt, p.createdBlock,
      );
    return Number(r.changes) === 1 ? "inserted" : "exists";
  }

  async getProposal(safeTxHash: string): Promise<ProposalRow | null> {
    const r = this.db.prepare("SELECT * FROM proposals WHERE safe_tx_hash = ?").get(safeTxHash) as Row | undefined;
    return r ? toProposal(r) : null;
  }

  async listProposals(chainId: number, safe: string, limit: number, offset: number): Promise<ProposalRow[]> {
    const rows = this.db
      .prepare("SELECT * FROM proposals WHERE chain_id = ? AND safe = ? ORDER BY CAST(nonce AS INTEGER) DESC, created_at DESC LIMIT ? OFFSET ?")
      .all(chainId, safe, limit, offset) as Row[];
    return rows.map(toProposal);
  }

  async countOpenProposals(chainId: number, safe: string, minNonce: bigint): Promise<number> {
    const r = this.db
      .prepare("SELECT COUNT(*) AS n FROM proposals WHERE chain_id = ? AND safe = ? AND executed_tx_hash IS NULL AND CAST(nonce AS INTEGER) >= ?")
      .get(chainId, safe, Number(minNonce)) as Row;
    return Number(r.n);
  }

  async markExecuted(safeTxHash: string, txHash: string, block: string): Promise<void> {
    this.db.prepare("UPDATE proposals SET executed_tx_hash = ?, executed_block = ? WHERE safe_tx_hash = ?").run(txHash, block, safeTxHash);
  }

  async insertSignature(s: SignatureRow): Promise<"inserted" | "duplicate"> {
    const r = this.db
      .prepare("INSERT OR IGNORE INTO signatures (safe_tx_hash, signer, signature, kind, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(s.safeTxHash, s.signer, s.signature, s.kind, s.createdAt);
    return Number(r.changes) === 1 ? "inserted" : "duplicate";
  }

  async listSignatures(safeTxHash: string): Promise<SignatureRow[]> {
    const rows = this.db
      .prepare("SELECT * FROM signatures WHERE safe_tx_hash = ? ORDER BY created_at ASC")
      .all(safeTxHash) as Row[];
    return rows.map((r) => ({
      safeTxHash: r.safe_tx_hash as string,
      signer: r.signer as string,
      signature: r.signature as string,
      kind: r.kind as "eip712" | "eth_sign",
      createdAt: Number(r.created_at),
    }));
  }
}
