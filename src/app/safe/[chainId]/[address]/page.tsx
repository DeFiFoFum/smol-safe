"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { getAddress } from "viem";

import { SafeInfo } from "@/components/SafeInfo";
import { api, useSafeState } from "@/components/useSafe";
import { isSupportedChain } from "@/lib/chains";

interface ListItem {
  safeTxHash: string;
  nonce: string;
  title: string;
  createdBy: string;
  createdAt: number;
  signatures: number;
  state: string;
}

export default function SafePage() {
  const params = useParams<{ chainId: string; address: string }>();
  const chainId = Number(params.chainId);
  if (!isSupportedChain(chainId)) return <div className="box-red">Unsupported chain {params.chainId}</div>;
  return <SafeView chainId={chainId} address={params.address} />;
}

function SafeView({ chainId, address }: { chainId: number; address: string }) {
  const safe = getAddress(address);
  const { state, error } = useSafeState(chainId, safe);
  const [items, setItems] = useState<ListItem[] | null>(null);
  const [listErr, setListErr] = useState<string | null>(null);

  useEffect(() => {
    api<ListItem[]>(`/api/proposals?chainId=${chainId}&safe=${safe}`)
      .then(setItems)
      .catch((e) => setListErr((e as Error).message));
  }, [chainId, safe]);

  return (
    <>
      <SafeInfo chainId={chainId} safe={safe} state={state} error={error} />
      <p className="row">
        <Link href={`/safe/${chainId}/${safe}/new`}>
          <button>New proposal</button>
        </Link>
        <Link href={`/safe/${chainId}/${safe}/new?signers=1`}>
          <button className="secondary">Edit signers</button>
        </Link>
      </p>
      <section>
        <h2>Proposals</h2>
        {listErr && <div className="box-red">{listErr}</div>}
        {items && items.length === 0 && <p className="muted">No proposals yet.</p>}
        {items && items.length > 0 && (
          <table>
            <thead>
              <tr>
                <th>Nonce</th>
                <th>State</th>
                <th>Title</th>
                <th>Signatures</th>
                <th>safeTxHash</th>
              </tr>
            </thead>
            <tbody>
              {items.map((p) => (
                <tr key={p.safeTxHash}>
                  <td className="mono">{p.nonce}</td>
                  <td>
                    <span className={`badge state-${p.state}`}>{p.state}</span>
                  </td>
                  <td>{p.title || <span className="muted">(no title)</span>}</td>
                  <td>{p.signatures}</td>
                  <td className="mono small">
                    <Link href={`/safe/${chainId}/${safe}/tx/${p.safeTxHash}`}>{p.safeTxHash}</Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="small muted">
          The list state uses off-chain signatures only. Open a proposal for the full check with on-chain approvals.
        </p>
      </section>
    </>
  );
}
