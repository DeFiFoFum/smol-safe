"use client";

/**
 * Injected browser wallet (Rabby, MetaMask, or any EIP-1193 provider). Hardware wallets sign
 * through it. The app holds no key.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  type Address,
  type EIP1193Provider,
  type PublicClient,
  type WalletClient,
  createPublicClient,
  createWalletClient,
  custom,
  getAddress,
  http,
} from "viem";

import { chainConfig } from "@/lib/chains";
import { type RequestFn, switchOrAddChain } from "@/lib/walletChain";
import { createWalletLock } from "@/lib/walletLock";

declare global {
  interface Window {
    ethereum?: EIP1193Provider;
  }
}

/** Optional browser RPC overrides. Next.js inlines only literal NEXT_PUBLIC_ names. */
const PUBLIC_RPC: Record<number, string | undefined> = {
  964: process.env.NEXT_PUBLIC_RPC_URL_964,
  945: process.env.NEXT_PUBLIC_RPC_URL_945,
};

interface WalletState {
  account: Address | null;
  chainId: number | null;
  /** Signature or transaction requests sent through walletClient and not yet answered. */
  openRequests: number;
  connect: () => Promise<void>;
  /** "blocked" while a signature or transaction request is open, or another switch is pending. */
  switchChain: (chainId: number) => Promise<"switched" | "cancelled" | "blocked">;
  walletClient: (chainId: number) => WalletClient;
  /** Reads through the wallet when it is on `chainId`, else through the chain's public RPC. */
  publicClient: (chainId: number) => PublicClient;
}

const Ctx = createContext<WalletState | null>(null);

export function useWallet(): WalletState {
  const v = useContext(Ctx);
  if (!v) throw new Error("WalletProvider missing");
  return v;
}

/** A client on the chain's own RPC, never the wallet: its chain cannot change under a read. */
export function chainRpcClient(id: number): PublicClient {
  const chain = chainConfig(id).chain;
  return createPublicClient({ chain, transport: http(PUBLIC_RPC[id] || chain.rpcUrls.default.http[0]) });
}

function provider(): EIP1193Provider {
  if (typeof window === "undefined" || !window.ethereum) throw new Error("no browser wallet found (install Rabby or MetaMask)");
  return window.ethereum;
}

export function WalletProvider({ children }: { children: React.ReactNode }) {
  const [account, setAccount] = useState<Address | null>(null);
  const [chainId, setChainId] = useState<number | null>(null);
  const [openRequests, setOpenRequests] = useState(0);
  /** A switch and a signature or transaction request never overlap (see walletLock). */
  const lock = useRef(createWalletLock());
  /** Bumped by each accountsChanged event, so a slower connect result cannot overwrite it. */
  const accountEvents = useRef(0);
  /** Bumped by each chainChanged event, so a slower startup snapshot cannot overwrite it. */
  const chainEvents = useRef(0);

  useEffect(() => {
    const eth = typeof window !== "undefined" ? window.ethereum : undefined;
    if (!eth) return;
    const setAccounts = (a: string[]) => setAccount(a[0] ? getAddress(a[0]) : null);
    const onAccounts = (a: string[]) => {
      accountEvents.current++;
      setAccounts(a);
    };
    const onChain = (c: string) => {
      chainEvents.current++;
      setChainId(Number(c));
    };
    // Startup snapshots apply only if no event came while they were pending: the event is newer.
    const acc0 = accountEvents.current;
    const chain0 = chainEvents.current;
    eth
      .request({ method: "eth_accounts" })
      .then((a) => accountEvents.current === acc0 && setAccounts(a as string[]))
      .catch(() => {});
    eth
      .request({ method: "eth_chainId" })
      .then((c) => chainEvents.current === chain0 && setChainId(Number(c)))
      .catch(() => {});
    eth.on?.("accountsChanged", onAccounts);
    eth.on?.("chainChanged", onChain);
    return () => {
      eth.removeListener?.("accountsChanged", onAccounts);
      eth.removeListener?.("chainChanged", onChain);
    };
  }, []);

  const connect = useCallback(async () => {
    const a = (await provider().request({ method: "eth_requestAccounts" })) as string[];
    const seen = accountEvents.current;
    const seenChain = chainEvents.current;
    const c = Number(await provider().request({ method: "eth_chainId" }));
    // Account and chain change in one render, so the auto switch sees a connect once. An event
    // that came while eth_chainId was pending is newer: keep it.
    if (accountEvents.current === seen) setAccount(a[0] ? getAddress(a[0]) : null);
    if (chainEvents.current === seenChain) setChainId(c);
  }, []);

  /** Wallet requests from walletClient: counted while they wait, refused while a switch is pending. */
  const tracked = useCallback(
    (args: { method: string; params?: unknown }) =>
      lock.current.runRequest(async () => {
        setOpenRequests(lock.current.openRequests());
        try {
          return await provider().request(args as Parameters<EIP1193Provider["request"]>[0]);
        } finally {
          // runRequest decrements after this returns; show the count without this request.
          setOpenRequests(lock.current.openRequests() - 1);
        }
      }),
    [],
  );

  const switchChain = useCallback(async (id: number) => {
    const eth = provider();
    // A rejection in the wallet is a cancel: nothing to show, the chain stays as it is.
    // Called through eth: injected providers read `this` in request.
    const request: RequestFn = (args) => eth.request(args as Parameters<typeof eth.request>[0]);
    // The lock, not the rendered count: a request can open between a render and its effect, and
    // no signature or transaction can start until the switch settles.
    const result = await lock.current.runSwitch(() => switchOrAddChain(request, chainConfig(id).chain, () => lock.current.openRequests() === 0));
    const seenChain = chainEvents.current;
    const c = Number(await eth.request({ method: "eth_chainId" }));
    if (chainEvents.current === seenChain) setChainId(c);
    return result;
  }, []);

  const value = useMemo<WalletState>(
    () => ({
      account,
      chainId,
      openRequests,
      connect,
      switchChain,
      walletClient: (id) => {
        if (chainId !== id) throw new Error(`switch the wallet to chain ${id} first`);
        return createWalletClient({ chain: chainConfig(id).chain, transport: custom({ request: tracked }) });
      },
      publicClient: (id) => {
        const chain = chainConfig(id).chain;
        if (chainId === id && typeof window !== "undefined" && window.ethereum)
          return createPublicClient({ chain, transport: custom(window.ethereum) });
        return chainRpcClient(id);
      },
    }),
    [account, chainId, openRequests, connect, switchChain, tracked],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function WalletButton() {
  const { account, chainId, connect } = useWallet();
  const [err, setErr] = useState<string | null>(null);
  if (account)
    return (
      <span className="mono small">
        {account} on chain {chainId ?? "?"}
      </span>
    );
  return (
    <span>
      <button onClick={() => connect().catch((e) => setErr((e as Error).message))}>Connect wallet</button>
      {err && <span className="error small"> {err}</span>}
    </span>
  );
}
