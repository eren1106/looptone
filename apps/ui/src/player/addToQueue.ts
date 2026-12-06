import type { Track } from "@looptone/core";
import { createContext } from "react";

/** Where song rows offer "Add to queue": on a phone that drives the computer's player. */
export const AddToQueueContext = createContext<((tracks: Track[]) => void) | null>(null);
