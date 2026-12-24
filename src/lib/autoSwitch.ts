/** What the auto chain switch looks at. */
export interface AutoSwitchInput {
  account: string | null;
  walletChain: number | null;
  pageChain: number;
  /** Wallet signature or transaction requests not yet answered. */
  openRequests: number;
  /** An auto switch already ran for this page load and account. */
  tried: boolean;
}

/**
 * Switch on its own only for a connected wallet on another chain, once, and never while a
 * signature or transaction request is open (a switch then could change what the wallet sends).
 */
export function shouldAutoSwitch(s: AutoSwitchInput): boolean {
  return !!s.account && s.walletChain !== null && s.walletChain !== s.pageChain && s.openRequests === 0 && !s.tried;
}
