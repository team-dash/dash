import { useEffect, useState } from "react";
import { linkTokenFromHash } from "./invitation.ts";

/**
 * The token of an emailed link. It is `undefined` until mounted: the fragment
 * exists only in the browser, never in the SSR request. Editing only the
 * fragment does not reload the page, so a second link opened in the same tab
 * arrives as a `hashchange`.
 */
export function useLinkToken(): string | null | undefined {
  const [token, setToken] = useState<string | null>();
  useEffect(() => {
    const update = () => setToken(linkTokenFromHash(window.location.hash));
    update();
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  return token;
}
