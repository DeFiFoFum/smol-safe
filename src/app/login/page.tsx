"use client";

import { useState } from "react";

export default function LoginPage() {
  const [password, setPassword] = useState("");
  const [err, setErr] = useState<string | null>(null);
  return (
    <section style={{ maxWidth: 380 }}>
      <h2>Log in</h2>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setErr(null);
          const r = await fetch("/api/login", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ password }),
          });
          if (r.ok) window.location.href = "/";
          else setErr((await r.json().catch(() => ({}))).error ?? "login failed");
        }}
      >
        <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Password" />
        <p className="row">
          <button type="submit">Log in</button>
          {err && <span className="error">{err}</span>}
        </p>
      </form>
    </section>
  );
}
