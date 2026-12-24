# Karaoke

Karaoke turns the singer of any song down, or off, while the song plays. The technique is
**music source separation**, done live in small chunks: an AI model splits the song into music and
singer, and the app plays as much of the singer as the listener wants.

It all happens in the page, on the listener's own graphics card. The server only stores the model
and the finished songs.

## How the singer is removed

1. **Cut.** The song is cut into chunks of about 6 seconds, the size the model takes. A new chunk
   starts every 4.4 seconds, so they overlap.
2. **Sound to picture.** Each chunk becomes a **spectrogram**, a picture of how loud each pitch is
   at each moment. Voices and instruments leave different patterns in it. The maths is a
   **short-time Fourier transform (STFT)**.
3. **Erase.** The model has learned what voices look like in that picture. It draws the picture
   again without them. This is the heavy step, and the only one on the graphics card.
4. **Picture to sound.** An inverse STFT gives back a chunk of music with no singer. Overlapping
   chunks fade into each other, so the joins can't be heard.

The model is **UVR-MDX-NET-Inst_HQ_4**, 56 MB, run by ONNX Runtime Web through **WebGPU**.

## Why it starts fast

The first version made the whole song before any of it played without the singer. Now the part
being heard is made first, with the same model.

```mermaid
flowchart LR
  spot["Where the<br/>song is now"] --> part["Fetch only the<br/>seconds around it"]
  part --> first["Remove the singer<br/>from that chunk"]
  first --> play["Singer<br/>fades out"]
  play --> rest["Make the chunks<br/>that come next"]
  rest --> skipped["Then the ones<br/>before it"]
  skipped --> save["Save the whole<br/>instrumental"]
```

- **Only the needed part is fetched first.** YouTube's WebM files have an index of where each part
  of the song is, so the page asks for those bytes with an **HTTP range request**. The whole song
  is fetched at the same time and takes over when it is here.
- **The next chunk to be heard is always made next.** A jump in the song changes the order.
- **The first chunk aims a little ahead**, at where the song will be once the chunk is made.
- **Two steps run at once.** The next chunk's picture is drawn while the graphics card works on
  this one.
- **Hovering the button starts early.** The model loads and the first seconds are made before the
  click.

Until a part is made, the song plays as it is. If the song catches up with what is made, the singer
fades back in and the song never stops.

## How the slider works

The singer is found by subtraction:

```text
singer = song − instrumental
heard  = song − (1 − slider) × singer
```

At 0% all of the singer is taken away, at 50% half, and at 100% nothing. The song and its
instrumental play together, sample for sample, so moving the slider doesn't need the model again.

An **AudioWorklet** does this on the browser's audio thread, where a busy page can't make it
stutter. The normal player keeps running unheard, so the song's time, its end, the queue and
crossfade work as they always do.

## Songs made before

A finished instrumental is encoded as **Opus** and stored by the server. Next time it plays from
that file, with no work for the graphics card.

The file has no singer at all, so it can't play with a little of one. If the slider is above 0, the
singer is removed live again, and the file plays on until that is ready.

## How long it takes

Measured on 2026-12-23 on one Windows 11 PC with an RTX 3050 Ti, in Chrome, with a made-up
4-minute song:

| Case | Until the singer is gone |
| --- | --- |
| New song, model loaded | 1.2 to 1.3 s |
| First karaoke since opening the app | about 2 s (estimated from its parts) |
| Song made before, slider at 0 | about 0.2 s |
| New song, before this design | about 40 s |

The whole song took 36 s to make in the background, about 6 times faster than it plays.

The output matches the first version's: the largest difference in any sample was 0.0000002, where
full volume is 1.

## Limits

- **The model guesses.** Backing vocals, heavy echo, or an instrument that sounds like a voice can
  leave a faint singer behind, or take a little music away.
- **It needs WebGPU.** Without it the button says why karaoke can't run. There is no fallback to
  the processor.
- **The Android app doesn't have it.**
- **Memory.** The loaded model holds over 1 GB, so it is dropped 5 minutes after the last karaoke
  song.
- **Songs over 20 minutes** are refused, because they would fill too much memory.
- **M4A and MP3 files start slower in the middle of a song.** Only WebM files are read from the
  middle; others wait for the whole file to be decoded.
- **All vocals go.** Removing only the lead singer and keeping the backing vocals needs a second
  model, and isn't built.

## Where the code is

| Part | File |
| --- | --- |
| Chunks, spectrograms and blending | `packages/core/src/mdx.ts`, `fft.ts` |
| Fetching the part around a spot | `apps/ui/src/karaoke/song.ts`, `webm.ts` |
| Running the model, chunk by chunk | `apps/ui/src/karaoke/worker.ts` |
| Mixing the song and its instrumental | `apps/ui/src/karaoke/tape.ts`, `player.worklet.ts` |
| One song's karaoke, start to end | `apps/ui/src/karaoke/live.ts` |
| Turning it on, the slider, saved songs | `apps/ui/src/player/karaokeStore.ts` |
| Switching between the player and karaoke | `apps/ui/src/player/output.ts` |
| Storing the model and the songs | `apps/server/src/karaoke.ts`, `apps/native/server/src/karaoke.rs` |
