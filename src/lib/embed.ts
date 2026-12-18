/**
 * Embedded somewhere that doesn't let this site use the microphone (Wix, Google Sites, most site
 * builders — they can't add allow="microphone; geolocation" to their iframes): the site then runs
 * "listen only" — the map and the archive, no recording, no location; recording opens full screen.
 *
 * ?listen=1 forces it (to check the look), ?listen=0 turns it off.
 */
export function detectListenOnly(): boolean {
  if (typeof window === "undefined") return false;
  const q = new URLSearchParams(window.location.search).get("listen");
  if (q === "1") return true;
  if (q === "0") return false;
  let embedded: boolean;
  try {
    embedded = window.self !== window.top;
  } catch {
    embedded = true;
  }
  if (!embedded) return false;
  // Chrome / Edge can say whether the parent granted the microphone to this frame
  const d = document as Document & {
    permissionsPolicy?: { allowsFeature(f: string): boolean };
    featurePolicy?: { allowsFeature(f: string): boolean };
  };
  const pol = d.permissionsPolicy ?? d.featurePolicy;
  if (pol?.allowsFeature) return !pol.allowsFeature("microphone");
  // no way to ask (Safari, Firefox): a parent on another site is assumed not to grant it
  try {
    void window.top!.location.href; // readable only when the parent is this same site
    return false;
  } catch {
    return true;
  }
}

/** this page without the embed (opens in a new tab to record) */
export function fullScreenUrl(): string {
  if (typeof window === "undefined") return "/";
  const u = new URL(window.location.href);
  u.searchParams.delete("listen");
  return u.toString();
}
