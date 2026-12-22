"use client";

import { usePathname } from "next/navigation";

export function LogoutButton() {
  const path = usePathname();
  if (path === "/login") return null;
  return (
    <button
      className="secondary"
      onClick={async () => {
        await fetch("/api/logout", { method: "POST" });
        window.location.href = "/login";
      }}
    >
      Log out
    </button>
  );
}
