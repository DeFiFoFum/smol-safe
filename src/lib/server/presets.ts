import { type SafePreset, parseSafePresets } from "../presets";

let cached: { raw: string | undefined; presets: SafePreset[] } | null = null;

/**
 * The known Safes from SAFES, read on the server at request time. Bad entries are skipped and
 * logged once for each value of SAFES; only the parsed presets reach the page.
 */
export function knownSafes(): SafePreset[] {
  const raw = process.env.SAFES;
  if (cached && cached.raw === raw) return cached.presets;
  const { presets, errors } = parseSafePresets(raw);
  for (const e of errors) console.warn(e);
  cached = { raw, presets };
  return presets;
}
