# Karaoke

Karaoke turns the singer of any song down, or off, while the song plays. The technique is
**music source separation**, done live in small chunks: an AI model splits the song into music and
singer, and the app plays as much of the singer as the listener wants.

It all happens in the page, on the listener's own graphics card, or on the processor where there is
no graphics card to use. The server only stores the models and the finished songs.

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

## Keeping the backing vocals

"Keep backing vocals" uses a second model, **UVR_MDXNET_KARA_2** (53 MB), which was trained to take
out the lead singer only. It is downloaded the first time the switch is turned on, and karaoke goes
on with the first model until it is here.

Both models work the same way, on the same chunks. The second one sees pitches up to 17.6 kHz
instead of 22 kHz, and its answers come back about 6% too quiet, so they are turned up.

Only one model is loaded at a time. A song is saved separately for each, so switching back and
forth on a song that was made both ways takes under a second.

Measured on a made-up song with a voice in the middle and a quieter one spread to the sides:

| Left in the song | Music | Lead voice | Backing voice |
| --- | --- | --- | --- |
| All vocals out | 98% | 2% | 15% |
| Lead singer out | 99% | 2% | 89% |

Real recordings weren't measured. A lead voice that is doubled or spread wide may be taken for
backing vocals, and the other way round.

## The light model

The two models above can be slower than the song on an old computer, and by estimate on a phone. **Settings › Karaoke**
offers a third one, Deezer's **Spleeter** (20 MB), and the Android app has only that. It always runs
on the processor.

Spleeter comes as two halves, one that finds the voice and one that finds the music. Only the voice
half is used: it is half the work, and in the test below it left less of the singer than both did.
The song is then turned down, pitch by pitch, by the share of it that is voice. The model hears up to
11 kHz, so everything above that is turned down by the average. Its chunks are about 12 seconds
long, and a new one starts every 8.9 seconds.

**The cost:** more of the singer stays. Measured on 11 clips of 7 seconds from MUSDB, a set of songs
with their voices recorded apart:

| Model | Singer left in the song |
| --- | --- |
| UVR-MDX-NET-Inst_HQ_4 | About 13% |
| Spleeter, voice half | About 25% |

On a Redmi Note 13, in Android's webview, a chunk takes about 3.8 s, so it stays ahead of the song. A
page there isn't cross-origin isolated, so it gets one core.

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

## Without a graphics card

Some computers have no graphics card a browser can use. There the same model runs on the processor,
through **WebAssembly** with threads, one for each core up to 8. The page also changes over by
itself when a graphics card fails.

A processor can be slower than the song. Making the part being heard would then switch the singer
off and on again every few seconds. So the chunks are planned backwards from the song's end, as in
**deadline scheduling**: each must be made before the song gets to it.

```text
fast enough:  |--singer--|------------- no singer --------------|
too slow:     |----------- singer -----------|--- no singer ----|
                                             ^ from here on it stays ahead
```

- **The singer leaves once and doesn't come back.** The button says at what time that will be. The
  plan is made again after every chunk, so it moves when the computer turns out faster or slower.
- **The song's last chunk is made first**, to find out how fast the computer is. It is needed
  anyway, and nobody is waiting for it.
- **Chunks overlap less**: a new one starts every 5.8 seconds, not every 4.4, which is a quarter
  less work. Only the poor edges of a chunk are covered twice.
- **The rest is made after the song ends**, if most of the song was heard, so the next time it plays
  without its singer from the start.
- **Hovering the button only loads the model.** Making chunks would keep every core busy for
  nothing.

Threads need memory they share, and a browser only gives that to a **cross-origin isolated** page.
The server sends the page with the two headers that ask for it: `Cross-Origin-Opener-Policy:
same-origin` and `Cross-Origin-Embedder-Policy: credentialless`. Without them karaoke still works,
on one core.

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

On an iPhone the page can't play the sound, because iOS stops a page when the screen locks. There the
page still removes the singer, and sends the song and each finished chunk to the app, which mixes the
two in the same way.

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

On the processor, measured on 2026-12-25 on a laptop with 8 cores (Ryzen 7 5800H), plugged in, and a
made-up 1-minute song: the singer was gone 15 s after the click, and the whole song took 52 s to
make. Held to 2 threads, as a stand-in for a slow computer, the singer left at 0:46 and stayed away
to the end. On battery each chunk took about a fifth longer.

The output matches the first version's: the largest difference in any sample was 0.0000002, where
full volume is 1.

## Limits

- **The model guesses.** Backing vocals, heavy echo, or an instrument that sounds like a voice can
  leave a faint singer behind, or take a little music away.
- **A slow computer without a graphics card can't start at once.** The first time a song plays, its
  singer may stay for much of it.
- **The iPhone app keeps no finished songs.** Its player can't play Opus in an Ogg file, so a song is
  made again each time. Nothing was measured on a real iPhone yet.
- **The phone apps have the light model only,** without "Keep backing vocals". Long songs and the
  phone's heat weren't measured.
- **Memory.** The loaded model holds over 1 GB, so it is dropped 5 minutes after the last karaoke
  song.
- **Songs over 20 minutes** are refused, because they would fill too much memory.
- **M4A and MP3 files start slower in the middle of a song.** Only WebM files are read from the
  middle; others wait for the whole file to be decoded.

## Where the code is

| Part | File |
| --- | --- |
| Chunks, spectrograms and blending | `packages/core/src/mdx.ts`, `fft.ts` |
| Fetching the part around a spot | `apps/ui/src/karaoke/song.ts`, `webm.ts` |
| Running the model, chunk by chunk | `apps/ui/src/karaoke/worker.ts` |
| Mixing the song and its instrumental | `apps/ui/src/karaoke/tape.ts`, `player.worklet.ts` |
| The same in the iPhone app | `apps/native/player/src/mixer.rs` |
| One song's karaoke, start to end | `apps/ui/src/karaoke/live.ts` |
| Turning it on, the slider, saved songs | `apps/ui/src/player/karaokeStore.ts` |
| Switching between the player and karaoke | `apps/ui/src/player/output.ts` |
| Storing the models and the songs | `apps/native/server/src/karaoke.rs` |
