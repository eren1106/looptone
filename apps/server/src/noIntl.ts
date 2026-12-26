// The Android app's Node (nodejs-mobile) is built without ICU, so it has no `Intl` at all.
// youtubei.js asks Intl.DateTimeFormat for the time zone each time it opens a session; this
// answers from TZ, which the app sets to the phone's time zone. Elsewhere Intl exists and this
// does nothing.
if (typeof Intl === "undefined") {
  const timeZone = process.env.TZ || "UTC";
  Object.defineProperty(globalThis, "Intl", {
    value: { DateTimeFormat: () => ({ resolvedOptions: () => ({ timeZone }) }) },
    configurable: true,
    writable: true,
  });
}
