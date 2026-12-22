import { describe, expect, it } from "vitest";

import type { ProposalRow } from "../src/lib/server/repository";
import { SqliteRepository } from "../src/lib/server/sqlite";

const SAFE = "0xE6219A7EbD0bF03e06991e5dc52385135A2dD14E";
const DAY = 24 * 60 * 60 * 1000;

function row(i: number, nonce: number, createdAt: number): ProposalRow {
  const h = `0x${i.toString(16).padStart(64, "0")}`;
  return {
    safeTxHash: h,
    chainId: 964,
    safe: SAFE,
    nonce: String(nonce),
    tx: {
      to: SAFE, value: "0", data: "0x", operation: 0, safeTxGas: "0", baseGas: "0", gasPrice: "0",
      gasToken: "0x0000000000000000000000000000000000000000", refundReceiver: "0x0000000000000000000000000000000000000000", nonce: String(nonce),
    },
    title: "", createdBy: SAFE, creatorSignature: null, createdAt, createdBlock: "1",
    executedTxHash: null, executedBlock: null, cancelledAt: null, cancelledBy: null,
  };
}

describe("proposal quota", () => {
  const now = 100 * DAY;
  const q = { minNonce: 21n, max: 3, expiredBefore: now - 7 * DAY };

  it("counts open proposals and the insert in one step", async () => {
    const repo = new SqliteRepository(":memory:");
    const results = await Promise.all([1, 2, 3, 4, 5].map((i) => repo.insertProposalWithQuota(row(i, 21, now), q)));
    expect(results.filter((r) => r === "inserted").length).toBe(3);
    expect(results.filter((r) => r === "quota").length).toBe(2);
    expect(await repo.insertProposalWithQuota(row(1, 21, now), q)).toBe("exists");
  });

  it("does not count cancelled, executed, used-nonce or expired unsigned proposals", async () => {
    const repo = new SqliteRepository(":memory:");
    await repo.insertProposal(row(1, 21, now));
    await repo.insertProposal(row(2, 21, now));
    await repo.insertProposal(row(3, 20, now));
    await repo.insertProposal(row(4, 22, now - 8 * DAY));
    await repo.insertProposal(row(5, 22, now - 8 * DAY));
    await repo.insertSignature({ safeTxHash: row(5, 0, 0).safeTxHash, signer: SAFE, signature: "0x", kind: "eip712", createdAt: now });
    // open: 1, 2, 5 (signed, so it does not expire). 3 has a used nonce, 4 expired.
    expect(await repo.insertProposalWithQuota(row(6, 21, now), q)).toBe("quota");
    await repo.markCancelled(row(1, 0, 0).safeTxHash, SAFE, now);
    expect(await repo.insertProposalWithQuota(row(6, 21, now), q)).toBe("inserted");
    expect((await repo.getProposal(row(1, 0, 0).safeTxHash))?.cancelledBy).toBe(SAFE);
  });
});
