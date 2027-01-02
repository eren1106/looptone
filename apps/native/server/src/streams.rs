//! Links to a song's sound, or to its picture for Now Playing's video. They come straight from
//! YouTube's player in about 0.1 s. yt-dlp, which takes seconds to start, is the backup for the songs
//! and networks that doesn't work on. Links are kept in memory until shortly before they expire.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};

use tokio::fs::{self, File};
use tokio::io::AsyncWriteExt;
use url::Url;

use crate::db::now_ms;
use crate::error::{Error, Result};
use crate::jobs::{lock, Jobs};
use crate::link::watch_url;
use crate::types::VideoId;
use crate::youtube::{unreachable, Format, Offer, Youtube};
use crate::ytdlp::YtDlp;

/// A song's sound, or its picture alone.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum StreamKind {
    Audio,
    Video,
}

/// Stop using a link this long before it expires, so that a song never starts on a dying one.
const EXPIRY_MARGIN_MS: i64 = 5 * 60_000;
/// Visitor ids tried for a song before yt-dlp gets its turn. YouTube refused 11 of 40.
const MAX_VISITORS: usize = 5;
/// Songs looked up at once on a guess.
const MAX_GUESSING: usize = 2;
/// Guesses kept waiting. The user has moved on from older ones.
const MAX_GUESSES: usize = 3;

/// The first of the best: like max_by_key, but the earliest wins a tie.
fn first_best<'a, K: Ord>(
    formats: impl DoubleEndedIterator<Item = &'a Format>,
    score: impl Fn(&Format) -> K,
) -> Option<&'a Format> {
    formats.rev().max_by_key(|f| score(f))
}

/// The kinds of sound to play, the best last: Opus at about 130 kbps, then AAC at about 130 kbps,
/// which is what yt-dlp's "bestaudio" picks as well. An iPhone's player knows AAC only.
const SOUNDS: [u32; 2] = if cfg!(target_os = "ios") { [251, 140] } else { [140, 251] };

/// The file to play. For sound, the original one, never a dub or an evened-out copy. For the
/// picture, at most 720p, in MP4 if there is one, and in H.264 above all: every computer and phone
/// has a chip that decodes it.
fn pick(formats: &[Format], kind: StreamKind) -> Option<&Format> {
    let mime = if kind == StreamKind::Audio { "audio/" } else { "video/" };
    let usable = formats.iter().filter(|f| !f.url.is_empty() && f.mime_type.starts_with(mime));
    match kind {
        StreamKind::Audio => {
            let dub = |f: &Format| {
                f.audio_track.as_ref().is_some_and(|t| t.audio_is_default == Some(false))
            };
            let score = |f: &Format| (SOUNDS.iter().position(|itag| *itag == f.itag), f.bitrate);
            first_best(usable.filter(|f| !f.is_drc && !dub(f)), score)
        }
        StreamKind::Video => {
            let score = |f: &Format| {
                (f.mime_type.starts_with("video/mp4"), f.height, f.mime_type.contains("avc1"))
            };
            first_best(usable.filter(|f| f.height.is_some_and(|h| h <= 720)), score)
        }
    }
}

fn value_in(url: &str, name: &str) -> Option<String> {
    let url = Url::parse(url).ok()?;
    let value = url.query_pairs().find(|(key, _)| key == name)?.1.into_owned();
    Some(value)
}

/// When a link stops working, from its `expire` value. A link without one counts as good for an hour.
fn expires_at(url: &str, now: i64) -> i64 {
    let expire = value_in(url, "expire").and_then(|v| v.parse::<i64>().ok()).filter(|e| *e > 0);
    expire.map_or(now + 3_600_000, |seconds| seconds.saturating_mul(1000))
}

fn still_good(url: &str, now: i64) -> bool {
    expires_at(url, now) - EXPIRY_MARGIN_MS > now
}

type Key = (StreamKind, VideoId);

#[derive(Default)]
struct Guesses {
    /// The latest one last.
    waiting: Vec<VideoId>,
    running: usize,
}

pub struct Streams {
    youtube: Arc<Youtube>,
    yt_dlp: YtDlp,
    offers: Jobs<VideoId, Arc<Offer>>,
    asking: Jobs<Key, String>,
    links: Mutex<HashMap<Key, String>>,
    /// The last direct link made for each song, and the visitor id it was made for.
    direct: Mutex<HashMap<Key, (String, String)>>,
    loudness: Mutex<HashMap<VideoId, Option<f64>>>,
    guesses: Mutex<Guesses>,
}

impl Streams {
    pub fn new(youtube: Arc<Youtube>, yt_dlp: YtDlp) -> Arc<Streams> {
        Arc::new(Streams {
            youtube,
            yt_dlp,
            offers: Jobs::default(),
            asking: Jobs::default(),
            links: Mutex::default(),
            direct: Mutex::default(),
            loudness: Mutex::default(),
            guesses: Mutex::default(),
        })
    }

    /// A link that plays, made now or a while ago.
    pub async fn link(self: &Arc<Self>, id: &VideoId, kind: StreamKind) -> Result<String> {
        let key = (kind, id.clone());
        let known = lock(&self.links).get(&key).filter(|url| still_good(url, now_ms())).cloned();
        if let Some(url) = known {
            return Ok(url);
        }
        let (me, wanted) = (self.clone(), key.clone());
        let make = async move {
            let (kind, id) = &wanted;
            let url = match me.direct_link(id, *kind).await {
                Ok(url) => url,
                Err(direct) => me.yt_dlp_link(id, *kind).await.map_err(|backup| {
                    Error::failed(format!(
                        "No link to {id}: {} | {}",
                        direct.message(),
                        backup.message()
                    ))
                })?,
            };
            lock(&me.links).insert(wanted, url.clone());
            Ok(url)
        };
        self.asking.run(key, make).await
    }

    /// Forget a link YouTube refused, so that the next one is made anew. Only that link: two requests
    /// can be refused at once, and the second must not throw away what the first just made.
    pub fn drop_link(&self, id: &VideoId, kind: StreamKind, url: &str) {
        let key = (kind, id.clone());
        let mut links = lock(&self.links);
        if links.get(&key).is_some_and(|known| known == url) {
            links.remove(&key);
        }
    }

    /// The user may play this song soon: get its link now, so that it starts at once. Never holds up
    /// a song that is really asked for, and drops old guesses rather than fall behind.
    pub fn guess(self: &Arc<Self>, id: VideoId) {
        {
            let mut guesses = lock(&self.guesses);
            guesses.waiting.retain(|waiting| *waiting != id);
            guesses.waiting.push(id);
            if guesses.waiting.len() > MAX_GUESSES {
                guesses.waiting.remove(0);
            }
        }
        self.look_up_guesses();
    }

    fn look_up_guesses(self: &Arc<Self>) {
        let mut guesses = lock(&self.guesses);
        while guesses.running < MAX_GUESSING {
            let Some(id) = guesses.waiting.pop() else {
                return;
            };
            guesses.running += 1;
            let me = self.clone();
            tokio::spawn(async move {
                // Only a guess: if the user does play the song, playing it says what is wrong.
                let _ = me.link(&id, StreamKind::Audio).await;
                lock(&me.guesses).running -= 1;
                me.look_up_guesses();
            });
        }
    }

    /// How loud YouTube measured a song, for even volume. None when it doesn't say or can't be asked.
    pub async fn loudness(&self, id: &VideoId) -> Option<f64> {
        if let Some(known) = lock(&self.loudness).get(id) {
            return *known;
        }
        match self.offer_of(id).await {
            Ok(offer) => pick(&offer.formats, StreamKind::Audio)?.loudness_db,
            Err(e) => {
                eprintln!("loudness {id}: {}", e.message());
                None
            }
        }
    }

    /// What YouTube offers of a video. A song's link and its loudness come in one answer.
    async fn offer_of(&self, id: &VideoId) -> Result<Arc<Offer>> {
        let (youtube, song) = (self.youtube.clone(), id.clone());
        let ask = async move { Ok(Arc::new(youtube.formats(&song).await?)) };
        let offer = self.offers.run(id.clone(), ask).await?;
        let loudness = pick(&offer.formats, StreamKind::Audio).and_then(|f| f.loudness_db);
        lock(&self.loudness).insert(id.clone(), loudness);
        Ok(offer)
    }

    /// A file with a link YouTube serves to the end, and the visitor id the link was made for. A
    /// visitor YouTube refuses stays refused, whatever the link, so a new one asks again.
    async fn whole_file(&self, id: &VideoId, kind: StreamKind) -> Result<(Format, String)> {
        for _ in 0..MAX_VISITORS {
            let offer = self.offer_of(id).await?;
            let format = pick(&offer.formats, kind)
                .ok_or_else(|| Error::failed("YouTube gave no direct link"))?;
            if !self.youtube.refuses_end(format).await {
                return Ok((format.clone(), offer.visitor.clone()));
            }
            self.youtube.forget_visitor(&offer.visitor);
        }
        Err(Error::failed("YouTube refused its direct links"))
    }

    /// A link from YouTube itself. Links are kept until they expire, so being asked again before that
    /// means YouTube refused the last one. On a new network or for a new visitor, a new link is all it
    /// takes. Otherwise YouTube would refuse the new one too: this fails, and yt-dlp gets its turn.
    async fn direct_link(&self, id: &VideoId, kind: StreamKind) -> Result<String> {
        let (Format { url, .. }, visitor) = self.whole_file(id, kind).await?;
        let mut made = lock(&self.direct);
        let last = made.remove(&(kind, id.clone()));
        let refused = |(last, its_visitor): &(String, String)| {
            still_good(last, now_ms())
                && value_in(last, "ip") == value_in(&url, "ip")
                && *its_visitor == visitor
        };
        if last.as_ref().is_some_and(refused) {
            return Err(Error::failed("YouTube refused its direct link"));
        }
        made.insert((kind, id.clone()), (url.clone(), visitor));
        Ok(url)
    }

    async fn yt_dlp_link(&self, id: &VideoId, kind: StreamKind) -> Result<String> {
        let format = match kind {
            StreamKind::Audio => "bestaudio",
            // The picture plays muted at cover size: 720p is plenty, and MP4 plays in every webview.
            StreamKind::Video => "bestvideo[height<=720][ext=mp4]/bestvideo[height<=720]",
        };
        let output =
            self.yt_dlp.run(&["--no-playlist", "-f", format, "-g", &watch_url(id)]).await?;
        let url = output.out.trim().lines().next().unwrap_or_default().trim();
        if !output.ok || url.is_empty() {
            let why: String = output.err.trim().chars().take(300).collect();
            return Err(Error::failed(format!("yt-dlp failed for {id}: {why}")));
        }
        Ok(url.to_owned())
    }

    /// Save a song's sound in `folder`, as YouTube serves it, and answer with the file's name. When
    /// YouTube stops partway it is asked for the rest. Fails when the whole file can't be had.
    pub async fn save(
        &self,
        id: &VideoId,
        folder: &Path,
        on_percent: impl Fn(u8),
    ) -> Result<String> {
        let (format, _) = self.whole_file(id, StreamKind::Audio).await?;
        let size = format.content_length.as_ref().and_then(|size| size.parse().ok());
        let size = size
            .filter(|size: &u64| *size > 0)
            .ok_or_else(|| Error::failed("YouTube didn't say how big the song is"))?;
        // Named like a half file of yt-dlp's until it is whole.
        let partial = folder.join(format!("{id}.part"));
        let mut file = File::create(&partial).await?;
        let mut saved = 0;
        while saved < size {
            let before = saved;
            let mut answer = self.youtube.file(&format.url, &format!("bytes={saved}-")).await?;
            if answer.status().as_u16() != 206 {
                return Err(Error::failed(format!(
                    "YouTube answered {}",
                    answer.status().as_u16()
                )));
            }
            loop {
                match answer.chunk().await {
                    Ok(Some(chunk)) => {
                        file.write_all(&chunk).await?;
                        saved += chunk.len() as u64;
                        on_percent((saved * 100 / size).min(100) as u8);
                    }
                    // YouTube stopped partway: ask for the rest.
                    Ok(None) => break,
                    Err(_) if saved > before => break,
                    Err(e) => return Err(unreachable(e)),
                }
            }
            if saved == before {
                return Err(Error::failed("YouTube stopped sending the song"));
            }
        }
        file.flush().await?;
        drop(file);
        let kind = if format.mime_type.starts_with("audio/mp4") { "m4a" } else { "webm" };
        let name = format!("{id}.{kind}");
        fs::rename(partial, folder.join(&name)).await?;
        Ok(name)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{fake_youtube, fake_yt_dlp, id, until, FakeYoutube, Runs, TempFolder};
    use crate::youtube::AudioTrack;

    async fn setup() -> (Arc<Streams>, FakeYoutube, Runs) {
        let youtube = fake_youtube().await;
        let (yt_dlp, runs) = fake_yt_dlp();
        (Streams::new(youtube.client(), yt_dlp), youtube, runs)
    }

    fn video(n: usize) -> VideoId {
        VideoId::parse(id(n).as_str()).unwrap()
    }

    fn format(itag: u32, mime_type: &str, height: Option<u32>) -> Format {
        let bitrate = u64::from(itag) * 500;
        Format {
            itag,
            url: format!("{itag}"),
            mime_type: mime_type.into(),
            bitrate,
            height,
            ..Format::default()
        }
    }

    fn picked(formats: &[Format], kind: StreamKind) -> &str {
        pick(formats, kind).map_or("nothing", |f| &f.url)
    }

    #[test]
    fn the_sound_is_the_original_never_a_dub_or_an_evened_out_copy() {
        let sound = |itag| format(itag, if itag == 140 { "audio/mp4" } else { "audio/webm" }, None);
        let track = |default| Some(AudioTrack { audio_is_default: Some(default) });
        let formats = [
            sound(140),
            Format { url: "dub".into(), audio_track: track(false), ..sound(251) },
            Format { url: "evened out".into(), is_drc: true, ..sound(251) },
            Format { audio_track: track(true), ..sound(251) },
            sound(250),
        ];
        assert_eq!(picked(&formats, StreamKind::Audio), "251");
        assert_eq!(picked(&[sound(249), sound(140), sound(250)], StreamKind::Audio), "140");
        assert_eq!(picked(&[sound(249), sound(250)], StreamKind::Audio), "250");
        assert_eq!(
            picked(&[Format { url: String::new(), ..sound(251) }], StreamKind::Audio),
            "nothing"
        );
    }

    #[test]
    fn the_picture_is_h264_at_up_to_720p_else_the_sharpest_there_is() {
        let h264 = |itag, height| format(itag, "video/mp4; codecs=\"avc1.4D401F\"", Some(height));
        let av1 = format(398, "video/mp4; codecs=\"av01.0.05M.08\"", Some(720));
        let vp9 = format(247, "video/webm; codecs=\"vp9\"", Some(720));
        let all = [h264(137, 1080), av1, vp9.clone(), h264(136, 720), h264(135, 480)];
        assert_eq!(picked(&all, StreamKind::Video), "136");
        assert_eq!(picked(&[h264(137, 1080), vp9], StreamKind::Video), "247");
        assert_eq!(picked(&[h264(137, 1080)], StreamKind::Video), "nothing");
    }

    #[test]
    fn a_link_is_good_until_five_minutes_before_it_expires() {
        let url = "https://media.test/song?expire=2000&ip=1.1.1.1";
        assert_eq!(expires_at(url, 0), 2_000_000);
        assert!(still_good(url, 1_699_999));
        assert!(!still_good(url, 1_700_000));
        for unclear in
            ["https://media.test/song", "https://media.test/song?expire=soon", "no address"]
        {
            assert_eq!(expires_at(unclear, 5), 3_600_005, "{unclear}");
        }
    }

    #[tokio::test]
    async fn one_question_gives_the_link_the_loudness_and_the_picture() {
        let (streams, youtube, _runs) = setup().await;
        youtube.put(1, b"sound");
        let id = video(1);
        let (one, two, loudness) = tokio::join!(
            streams.link(&id, StreamKind::Audio),
            streams.link(&id, StreamKind::Audio),
            streams.loudness(&id),
        );
        assert_eq!(one.unwrap(), two.unwrap());
        assert_eq!(loudness, Some(-3.5));
        let players = || youtube.tube().asked.iter().filter(|(what, _)| what == "player").count();
        assert_eq!(players(), 1);
        // Both are kept.
        streams.link(&id, StreamKind::Audio).await.unwrap();
        streams.loudness(&id).await.unwrap();
        assert_eq!(players(), 1);
        assert!(streams.link(&id, StreamKind::Video).await.unwrap().ends_with("&video"));
    }

    #[tokio::test]
    async fn a_refused_link_goes_to_yt_dlp_on_the_same_network_and_is_made_again_on_a_new_one() {
        let (streams, youtube, mut runs) = setup().await;
        youtube.put(1, b"sound");
        let id = video(1);
        let first = streams.link(&id, StreamKind::Audio).await.unwrap();
        // Dropping some other link changes nothing.
        streams.drop_link(&id, StreamKind::Audio, "another link");
        assert_eq!(streams.link(&id, StreamKind::Audio).await.unwrap(), first);

        streams.drop_link(&id, StreamKind::Audio, &first);
        let backup = async {
            runs.recv().await.unwrap().end("https://media.test/backup?expire=99999999999\n")
        };
        let (link, ()) = tokio::join!(streams.link(&id, StreamKind::Audio), backup);
        let backup = link.unwrap();
        assert!(backup.contains("backup"));

        // The next refusal starts over with YouTube's own link, and on a new network so does the one after.
        streams.drop_link(&id, StreamKind::Audio, &backup);
        let second = streams.link(&id, StreamKind::Audio).await.unwrap();
        assert!(second != first && !second.contains("backup"));
        streams.drop_link(&id, StreamKind::Audio, &second);
        youtube.tube().ip = "2.2.2.2".into();
        assert!(streams.link(&id, StreamKind::Audio).await.unwrap().contains("ip=2.2.2.2"));
    }

    #[tokio::test]
    async fn a_visitor_youtube_refuses_is_swapped_for_one_it_serves() {
        let (streams, youtube, mut runs) = setup().await;
        (1..=4).for_each(|n| youtube.put(n, b"sound"));
        youtube.tube().bad_visitors = 2;
        let link = |n| {
            let streams = streams.clone();
            async move { streams.link(&video(n), StreamKind::Audio).await.unwrap() }
        };
        let (one, two, three) = tokio::join!(link(1), link(2), link(3));
        for link in [&one, &two, &three] {
            assert!(!link.ends_with("visitor=1") && !link.ends_with("visitor=2"), "{link}");
        }
        // The good one is kept.
        let visitors = || youtube.tube().asked.iter().filter(|(w, _)| w == "visitor_id").count();
        let before = visitors();
        link(4).await;
        assert_eq!(visitors(), before);

        // YouTube turns on it later: the next one gets a link that plays, without yt-dlp.
        youtube.tube().bad_visitors = before as u32;
        streams.drop_link(&video(1), StreamKind::Audio, &one);
        assert!(link(1).await.ends_with(&format!("visitor={}", before + 1)));
        assert!(runs.try_recv().is_err());

        // Downloads go the same way.
        youtube.tube().bad_visitors += 1;
        let folder = TempFolder::new();
        assert!(streams.save(&video(2), &folder.path(""), |_| ()).await.is_ok());
    }

    #[tokio::test]
    async fn yt_dlp_gets_its_turn_when_youtube_refuses_every_visitor() {
        let (streams, youtube, mut runs) = setup().await;
        youtube.put(1, b"sound");
        youtube.tube().bad_visitors = u32::MAX;
        let id = video(1);
        let backup = async { runs.recv().await.unwrap().end("https://media.test/backup\n") };
        let (link, ()) = tokio::join!(streams.link(&id, StreamKind::Audio), backup);
        assert_eq!(link.unwrap(), "https://media.test/backup");
        assert_eq!(youtube.tube().ranges.len(), MAX_VISITORS);
    }

    #[tokio::test]
    async fn a_song_nobody_has_a_link_to_says_what_both_said() {
        let (streams, _youtube, mut runs) = setup().await;
        let fails = async { runs.recv().await.unwrap().fail("ERROR: mock reason") };
        let id = video(1);
        let (link, ()) = tokio::join!(streams.link(&id, StreamKind::Audio), fails);
        let said = "No link to video_00001: YouTube: Mock gone | yt-dlp failed for video_00001: ERROR: mock reason";
        assert_eq!(link.unwrap_err().message(), said);
        assert_eq!(streams.loudness(&id).await, None);
    }

    #[tokio::test]
    async fn guesses_run_two_at_once_the_newest_first_and_old_ones_are_dropped() {
        // YouTube has none of them, so that each guess shows as a run of yt-dlp.
        let (streams, _youtube, mut runs) = setup().await;
        (1..=7).for_each(|n| streams.guess(video(n)));
        let song = |run: &crate::testing::Run| {
            run.args.last().unwrap().rsplit("video_").next().unwrap().to_owned()
        };
        let (one, two) = (runs.recv().await.unwrap(), runs.recv().await.unwrap());
        let mut started = [song(&one), song(&two)];
        started.sort();
        assert_eq!(started, ["00001", "00002"]);
        assert!(runs.try_recv().is_err());
        one.fail("no");
        two.fail("no");
        let mut later = Vec::new();
        for _ in 0..3 {
            let run = runs.recv().await.unwrap();
            later.push(song(&run));
            run.fail("no");
        }
        later.sort();
        assert_eq!(later, ["00005", "00006", "00007"]);
        until(|| lock(&streams.guesses).running == 0).await;
        assert!(runs.try_recv().is_err());
    }

    #[tokio::test]
    async fn saving_a_song_asks_for_the_rest_when_youtube_stops_partway() {
        let (streams, youtube, _runs) = setup().await;
        youtube.put(1, b"0123456789");
        youtube.tube().at_once = Some(4);
        let folder = TempFolder::new();
        fs::create_dir_all(folder.path("songs")).await.unwrap();
        let percents = Mutex::new(Vec::new());
        let name = streams
            .save(&video(1), &folder.path("songs"), |p| lock(&percents).push(p))
            .await
            .unwrap();
        assert_eq!(name, "video_00001.webm");
        assert_eq!(std::fs::read(folder.path("songs").join(name)).unwrap(), b"0123456789");
        assert_eq!(youtube.tube().ranges, ["bytes=9-9", "bytes=0-", "bytes=4-", "bytes=8-"]);
        assert_eq!(*lock(&percents), [40, 80, 100]);
    }
}
