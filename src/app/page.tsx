import Link from "next/link";
import { connection } from "next/server";

import { OpenSafeForm } from "@/components/OpenSafeForm";
import { chainConfig } from "@/lib/chains";
import { knownSafes } from "@/lib/server/presets";

// SAFES comes from env at request time, so a restart changes the list without a rebuild.
export default async function Home() {
  await connection();
  const safes = knownSafes();
  return (
    <>
      {safes.length > 0 && (
        <section style={{ maxWidth: 560 }}>
          <h2>Known Safes</h2>
          <ul>
            {safes.map((s) => (
              <li key={`${s.chainId}:${s.address}`}>
                <Link href={`/safe/${s.chainId}/${s.address}`}>{s.label}</Link>{" "}
                <span className="muted">
                  {chainConfig(s.chainId).chain.name} ({s.chainId})
                </span>
                <div className="mono muted">{s.address}</div>
              </li>
            ))}
          </ul>
        </section>
      )}
      <OpenSafeForm />
    </>
  );
}
