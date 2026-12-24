import { type Address, getAddress } from "viem";

import { isSupportedChain } from "./chains";

/** A known Safe from the SAFES env var, shown as a link on the home page. */
export interface SafePreset {
  chainId: number;
  address: Address;
  label: string;
}

/** Most entries kept; the rest are reported and dropped. */
export const MAX_PRESETS = 50;
const MAX_LABEL_LENGTH = 64;
const HEX_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/** One entry to a preset, or the reason it is bad. A mixed-case address must have a valid checksum. */
function parseEntry(entry: string): SafePreset | string {
  const parts = entry.split(":").map((p) => p.trim());
  if (parts.length !== 3) return "expected chainId:address:label";
  const [chain, addr, label] = parts;
  if (!/^\d{1,10}$/.test(chain) || !isSupportedChain(Number(chain))) return "unsupported chain id";
  if (!HEX_ADDRESS.test(addr)) return "bad address";
  const lower = addr.toLowerCase();
  const address = getAddress(lower);
  const mixed = addr !== lower && addr !== `0x${addr.slice(2).toUpperCase()}`;
  if (mixed && addr !== address) return "bad address checksum";
  if (!label || label.length > MAX_LABEL_LENGTH || CONTROL_CHARS.test(label)) return `label must be 1 to ${MAX_LABEL_LENGTH} characters`;
  return { chainId: Number(chain), address, label };
}

/**
 * Parses SAFES: comma-separated `chainId:address:label` entries, for example
 * `964:0x...:SECURE,945:0x...:TEST`. A bad or duplicate entry is skipped and reported by its
 * 1-based position; it never throws.
 */
export function parseSafePresets(raw: string | undefined): { presets: SafePreset[]; errors: string[] } {
  const presets: SafePreset[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  const entries = (raw ?? "").split(",").map((e) => e.trim());
  for (let i = 0; i < entries.length; i++) {
    if (!entries[i]) continue;
    if (presets.length >= MAX_PRESETS) {
      errors.push(`SAFES has more than ${MAX_PRESETS} entries; the rest are skipped`);
      break;
    }
    const r = parseEntry(entries[i]);
    const key = typeof r === "string" ? "" : `${r.chainId}:${r.address}`;
    if (typeof r === "string") errors.push(`SAFES entry ${i + 1}: ${r}`);
    else if (seen.has(key)) errors.push(`SAFES entry ${i + 1}: duplicate Safe`);
    else {
      seen.add(key);
      presets.push(r);
    }
  }
  return { presets, errors };
}
