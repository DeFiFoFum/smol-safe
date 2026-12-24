"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { getAddress } from "viem";

import { GasHint } from "@/components/GasHint";
import { SafeInfo } from "@/components/SafeInfo";
import { api, useSafeState } from "@/components/useSafe";
import { isSupportedChain } from "@/lib/chains";

interface ListItem {
  safeTxHash: string;
  nonce: string;
  title: string;
  createdBy: string;
  creatorSigned: boolean;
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
  const [next, setNext] = useState<number | null>(null);
  const [listErr, setListErr] = useState<string | null>(null);

  const loadPage = (offset: number) =>
    api<{ items: ListItem[]; nextOffset: number | null }>(`/api/proposals?chainId=${chainId}&safe=${safe}&limit=25&offset=${offset}`)
      .then((r) => {
        setItems((prev) => (offset === 0 ? r.items : [...(prev ?? []), ...r.items]));
        setNext(r.nextOffset);
      })
      .catch((e) => setListErr((e as Error).message));

  useEffect(() => {
    setItems(null);
    loadPage(0);
  }, [chainId, safe]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      <SafeInfo chainId={chainId} safe={safe} state={state} error={error} />
      <GasHint chainId={chainId} />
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
                <th>Creator</th>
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
                  <td className="mono small">
                    {p.createdBy}
                    {!p.creatorSigned && <div className="error">unverified claim</div>}
                  </td>
                  <td>{p.signatures}</td>
                  <td className="mono small">
                    <Link href={`/safe/${chainId}/${safe}/tx/${p.safeTxHash}`}>{p.safeTxHash}</Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {next !== null && (
          <p>
            <button className="secondary" onClick={() => loadPage(next)}>
              Load more
            </button>
          </p>
        )}
        <p className="small muted">
          The list state uses off-chain signatures only. Open a proposal for the full check with on-chain approvals.
        </p>
      </section>
    </>
  );
}
