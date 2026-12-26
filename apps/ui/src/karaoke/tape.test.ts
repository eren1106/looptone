import { describe, expect, test } from "bun:test";
import { newTape, record, TapePlayer, toInt16 } from "./tape";

const SONG_RATE = 44_100;
const RATE = 48_000;
const BLOCK = 128;
const SECONDS = 4;
const wave = (hz: number, level: number) =>
  Float32Array.from(
    { length: SONG_RATE * SECONDS },
    (_, i) => level * Math.sin((2 * Math.PI * hz * i) / SONG_RATE),
  );

/** A mock song: music at 200 Hz, with a singer at 1000 Hz on top. */
const music = wave(200, 0.4);
const singer = wave(1000, 0.3);
const song = music.map((x, i) => x + (singer[i] as number));

/** A player with the mock song, and its instrumental from `from` up to `to` seconds. */
function setUp(from: number, to: number) {
  const player = new TapePlayer(SONG_RATE, RATE, BLOCK);
  player.load(newTape(0, song, song), 0);
  const made = toInt16(music.subarray(from * SONG_RATE, to * SONG_RATE));
  player.add(from * SONG_RATE, made, made.slice());
  return player;
}

/** The next `seconds` of a player, both sides checked to be the same. */
function listen(player: TapePlayer, seconds: number): Float32Array {
  const out = new Float32Array(Math.ceil((seconds * RATE) / BLOCK) * BLOCK);
  for (let at = 0; at < out.length; at += BLOCK) {
    const left = out.subarray(at, at + BLOCK);
    const right = new Float32Array(BLOCK);
    player.render(left, right);
    expect(right).toEqual(left);
  }
  return out;
}

/** How loud a pitch is in the sound, from 0 to 1. */
function level(sound: Float32Array, hz: number): number {
  let re = 0;
  let im = 0;
  for (const [i, x] of sound.entries()) {
    re += x * Math.cos((2 * Math.PI * hz * i) / RATE);
    im += x * Math.sin((2 * Math.PI * hz * i) / RATE);
  }
  return (2 * Math.hypot(re, im)) / sound.length;
}

/** The biggest step from one sample to the next: a click is a big one. */
const jump = (sound: Float32Array) =>
  sound.reduce((most, x, i) => Math.max(most, Math.abs(x - (sound[i - 1] ?? x))), 0);

describe("playing a song with its singer turned down", () => {
  test("the slider takes out as much of the singer as it says", () => {
    for (const share of [0, 0.25, 1]) {
      const player = setUp(0, SECONDS);
      player.setSinger(share);
      player.play(1);
      listen(player, 0.1);
      const sound = listen(player, 1);
      expect(level(sound, 200)).toBeCloseTo(0.4, 2);
      expect(level(sound, 1000)).toBeCloseTo(0.3 * share, 2);
    }
  });

  test("the singer is back before the part that is made runs out, with no click", () => {
    const player = setUp(1, 2);
    player.setSinger(0);
    player.play(1.2);
    listen(player, 0.1);
    expect(level(listen(player, 0.4), 1000)).toBeLessThan(0.01);
    const rest = listen(player, 1);
    expect(level(rest.subarray(RATE * 0.5), 1000)).toBeCloseTo(0.3, 1);
    expect(jump(rest)).toBeLessThan(0.08);
  });

  test("the singer fades out once the part being heard is made", () => {
    const player = new TapePlayer(SONG_RATE, RATE, BLOCK);
    player.load(newTape(0, song, song), 0);
    player.play(1);
    listen(player, 0.1);
    expect(level(listen(player, 0.2), 1000)).toBeCloseTo(0.3, 1);
    const made = toInt16(music);
    player.add(0, made, made.slice());
    const sound = listen(player, 0.6);
    expect(level(sound.subarray(RATE * 0.3), 1000)).toBeLessThan(0.01);
    expect(jump(sound)).toBeLessThan(0.08);
  });

  test("starts, jumps and stops without a click", () => {
    const player = setUp(0, SECONDS);
    player.play(1.0003);
    const start = listen(player, 0.3);
    player.play(2.6);
    const jumped = listen(player, 0.3);
    player.pause();
    const stopped = listen(player, 0.3);
    for (const sound of [start, jumped, stopped]) expect(jump(sound)).toBeLessThan(0.08);
    expect(level(stopped.subarray(RATE * 0.1), 200)).toBe(0);
  });

  test("plays on when told about where it already is", () => {
    const [told, left] = [setUp(0, SECONDS), setUp(0, SECONDS)];
    for (const player of [told, left]) {
      player.play(1);
      listen(player, 0.5);
    }
    told.play(1.52);
    expect(listen(told, 0.2)).toEqual(listen(left, 0.2));
  });

  test("moves to the whole song from a part of it without a click", () => {
    const [from, length] = [SONG_RATE, SONG_RATE * 2];
    const player = new TapePlayer(SONG_RATE, RATE, BLOCK);
    // The part is 22 samples off, as a part read on its own can be.
    const heard = song.slice(from + 22, from + 22 + length);
    player.load(newTape(from, heard, heard), 0);
    player.play(1.5);
    listen(player, 0.2);
    const whole = newTape(0, song, song);
    const made = toInt16(music);
    record(whole, 0, made, made);
    player.load(whole, 22);
    expect(jump(listen(player, 0.5))).toBeLessThan(0.08);
    expect(level(listen(player, 0.5), 1000)).toBeLessThan(0.01);
  });

  test("is silent before the song and after its end", () => {
    const player = setUp(0, SECONDS);
    player.play(SECONDS + 1);
    expect(level(listen(player, 0.2), 200)).toBe(0);
  });
});
