import { expect, test } from "bun:test";
import { type KaraokeModel, type KaraokeSetup, karaokeVoices } from "./karaoke";

const setup = (all: KaraokeModel["state"], lead: KaraokeModel["state"]): KaraokeSetup => {
  const part = (state: KaraokeModel["state"]) => ({
    model: { state, percent: 0, reason: "" } as KaraokeModel,
    songs: 0,
    bytes: 0,
  });
  return { all: part(all), lead: part(lead) };
};

test("karaoke takes out the voices asked for once their model is here, and until then the others", () => {
  expect(karaokeVoices(null, "all")).toBeNull();
  expect(karaokeVoices(setup("missing", "missing"), "lead")).toBeNull();
  expect(karaokeVoices(setup("ready", "downloading"), "lead")).toBe("all");
  expect(karaokeVoices(setup("ready", "ready"), "lead")).toBe("lead");
  expect(karaokeVoices(setup("ready", "ready"), "all")).toBe("all");
  expect(karaokeVoices(setup("missing", "ready"), "all")).toBe("lead");
});
