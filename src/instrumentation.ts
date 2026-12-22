/** Runs once when the server starts. It stops the process if a required setting is missing. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { enforceStartup } = await import("./lib/server/startup");
  enforceStartup();
}
