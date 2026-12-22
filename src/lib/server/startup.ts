/**
 * Settings the server must have before it serves anything. A missing value stops the process,
 * so a wrong deploy fails at once instead of running with a weak setup.
 */
export function startupProblems(env: Record<string, string | undefined>): string[] {
  const p: string[] = [];
  if (!env.APP_PASSWORD) p.push("APP_PASSWORD is not set");
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) p.push("SESSION_SECRET must be at least 32 characters");
  try {
    if (!env.APP_ORIGIN || new URL(env.APP_ORIGIN).origin !== env.APP_ORIGIN.replace(/\/$/, "")) p.push("APP_ORIGIN must be an origin like https://safe.example.org");
  } catch {
    p.push("APP_ORIGIN must be an origin like https://safe.example.org");
  }
  if (env.NODE_ENV === "production" && !env.TRUSTED_IP_HEADER && env.ALLOW_SHARED_LIMIT !== "1")
    p.push("TRUSTED_IP_HEADER is not set: all clients would share one login limit. Set it, or set ALLOW_SHARED_LIMIT=1 to accept that");
  return p;
}

/** Stops the process when startupProblems finds a problem. */
export function enforceStartup(env = process.env): void {
  const problems = startupProblems(env);
  if (problems.length === 0) return;
  console.error(`smol-safe will not start:\n- ${problems.join("\n- ")}`);
  process.exit(1);
}
