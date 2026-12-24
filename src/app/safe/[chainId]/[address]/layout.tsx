import { ChainGuard } from "@/components/ChainGuard";
import { isSupportedChain } from "@/lib/chains";

/** Every Safe page (overview, new proposal, proposal) switches the wallet to the Safe's chain. */
export default async function SafeLayout({ children, params }: { children: React.ReactNode; params: Promise<{ chainId: string }> }) {
  const chainId = Number((await params).chainId);
  return (
    <>
      {isSupportedChain(chainId) && <ChainGuard chainId={chainId} />}
      {children}
    </>
  );
}
