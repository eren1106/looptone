/** The page came from this computer's own server, not over the home network. */
export const onThisComputer = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);

/** Narrow enough to be a phone: over the home network, such a screen drives the computer. */
export const phoneSized = matchMedia("(max-width: 700px)").matches;

/** What the other devices call this one: "iPhone", "Windows PC". There are no accounts. */
export function deviceName(ua = navigator.userAgent): string {
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return "iPad";
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? "Android phone" : "Android tablet";
  if (/Windows/.test(ua)) return "Windows PC";
  if (/Macintosh/.test(ua)) return "Mac";
  if (/Linux|CrOS/.test(ua)) return "Computer";
  return "Browser";
}
