/** The screen in the main area. The app keeps it in state; there are no URLs. */
export type Route =
  | { name: "home" }
  | { name: "search" }
  | { name: "artist"; id: string }
  | { name: "album"; id: string };
