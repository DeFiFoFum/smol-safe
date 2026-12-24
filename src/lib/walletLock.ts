/**
 * One wallet, one thing at a time: a chain switch and a signature or transaction request never
 * overlap. A request while a switch is pending is refused (the chain could change under it); a
 * switch while a request is open, or while another switch is pending, is blocked.
 */
export function createWalletLock() {
  let open = 0;
  let switching = false;
  return {
    async runRequest<T>(fn: () => Promise<T>): Promise<T> {
      if (switching) throw new Error("a chain switch is pending in the wallet; finish it, then try again");
      open++;
      try {
        return await fn();
      } finally {
        open--;
      }
    },
    async runSwitch<T>(fn: () => Promise<T>): Promise<T | "blocked"> {
      if (switching || open > 0) return "blocked";
      switching = true;
      try {
        return await fn();
      } finally {
        switching = false;
      }
    },
    busy: () => switching,
    openRequests: () => open,
    idle: () => !switching && open === 0,
  };
}
