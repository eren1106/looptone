//! Files from this computer's disk: songs, with the byte ranges an audio element needs to start at
//! once and to seek, and the page itself.

use std::io::SeekFrom;
use std::path::{Component, Path, PathBuf};

use axum::body::Body;
use axum::http::header::{
    ACCEPT_RANGES, CACHE_CONTROL, CONTENT_LENGTH, CONTENT_RANGE, CONTENT_TYPE, RANGE,
};
use axum::http::{HeaderMap, HeaderName, StatusCode};
use axum::response::{IntoResponse, Response};
use tokio::fs::File;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio_util::io::ReaderStream;

/// Read this much at a time.
const CHUNK: usize = 64 * 1024;

/// A path's extension in lowercase, without the dot.
pub fn extension(path: &Path) -> String {
    path.extension().map_or(String::new(), |e| e.to_string_lossy().to_lowercase())
}

fn audio_type(path: &Path) -> &'static str {
    match extension(path).as_str() {
        "mp3" => "audio/mpeg",
        "m4a" | "mp4" => "audio/mp4",
        "aac" => "audio/aac",
        "flac" => "audio/flac",
        "ogg" | "opus" | "oga" => "audio/ogg",
        "webm" => "audio/webm",
        "wav" => "audio/wav",
        _ => "application/octet-stream",
    }
}

/// Types of the files in the page's build.
fn page_type(path: &Path) -> &'static str {
    match extension(path).as_str() {
        "html" => "text/html; charset=utf-8",
        "js" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json",
        "webmanifest" => "application/manifest+json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" => "image/jpeg",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "wasm" => "application/wasm",
        "txt" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

/// The first and the last byte a Range header asks for. None when it asks for none of the file. Only
/// the first range of a list counts: an audio element asks for one.
fn parse_range(header: &str, size: u64) -> Option<(u64, u64)> {
    let (from, rest) = header.trim().strip_prefix("bytes=")?.split_once('-')?;
    let to = &rest[..rest.bytes().take_while(u8::is_ascii_digit).count()];
    let last = size.checked_sub(1)?;
    if from.is_empty() {
        let tail: u64 = to.parse().ok()?;
        return (tail > 0).then(|| (size.saturating_sub(tail), last));
    }
    let from: u64 = from.parse().ok()?;
    let to = if to.is_empty() { last } else { to.parse::<u64>().ok()?.min(last) };
    (from <= to).then_some((from, to))
}

/// Open the file at `path`, with its size. None when there is no file.
async fn open(path: &Path) -> Option<(File, u64)> {
    let file = File::open(path).await.ok()?;
    let info = file.metadata().await.ok()?;
    info.is_file().then_some((file, info.len()))
}

/// The song file at `path`, or the part of it the request asks for. None when there is no file.
pub async fn serve_song(path: &Path, request: &HeaderMap) -> Option<Response> {
    let (mut file, size) = open(path).await?;
    let mut headers = HeaderMap::new();
    headers.insert(CONTENT_TYPE, audio_type(path).parse().ok()?);
    headers.insert(ACCEPT_RANGES, "bytes".parse().ok()?);
    headers.insert(CACHE_CONTROL, "no-store".parse().ok()?);
    let asked = request.get(RANGE).and_then(|r| r.to_str().ok());
    let (status, from, length) = match asked.map(|r| parse_range(r, size)) {
        None => (StatusCode::OK, 0, size),
        Some(Some((from, to))) => {
            headers.insert(CONTENT_RANGE, format!("bytes {from}-{to}/{size}").parse().ok()?);
            (StatusCode::PARTIAL_CONTENT, from, to - from + 1)
        }
        Some(None) => {
            let whole = [(CONTENT_RANGE, format!("bytes */{size}"))];
            return Some((StatusCode::RANGE_NOT_SATISFIABLE, whole).into_response());
        }
    };
    headers.insert(CONTENT_LENGTH, length.into());
    file.seek(SeekFrom::Start(from)).await.ok()?;
    let body = Body::from_stream(ReaderStream::with_capacity(file.take(length), CHUNK));
    Some((status, headers, body).into_response())
}

/// The file `path` names in the page's build, or index.html for a screen's own address, so that a
/// reload on any screen works. None when the build isn't there.
pub async fn serve_page(build: &Path, path: &str) -> Option<Response> {
    let inside = Path::new(path.trim_start_matches('/'));
    let plain = inside.components().all(|part| matches!(part, Component::Normal(_)));
    let mut found: Option<(PathBuf, File, u64)> = None;
    for file in
        [plain.then(|| build.join(inside)), Some(build.join("index.html"))].into_iter().flatten()
    {
        if let Some((open, size)) = open(&file).await {
            found = Some((file, open, size));
            break;
        }
    }
    let (path, file, size) = found?;
    // The build puts a fingerprint in the names under assets/, so what such a name holds never
    // changes. A browser that keeps a script also keeps it compiled: the next start is faster.
    let named_by_content = path.parent().is_some_and(|folder| folder == build.join("assets"));
    let keep = if named_by_content { "public, max-age=31536000, immutable" } else { "no-cache" };
    let headers = [
        (CONTENT_TYPE, page_type(&path).to_owned()),
        (CONTENT_LENGTH, size.to_string()),
        (CACHE_CONTROL, keep.to_owned()),
        // With these a browser lets the page's threads share memory, which karaoke needs to be
        // quick on the processor. "credentialless" still lets it show pictures from other sites.
        (HeaderName::from_static("cross-origin-opener-policy"), "same-origin".to_owned()),
        (HeaderName::from_static("cross-origin-embedder-policy"), "credentialless".to_owned()),
    ];
    Some((headers, Body::from_stream(ReaderStream::with_capacity(file, CHUNK))).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{read, TempFolder};

    #[test]
    fn a_range_is_cut_to_the_file() {
        for (header, want) in [
            ("bytes=0-", Some((0, 9))),
            ("bytes=2-4", Some((2, 4))),
            (" bytes=2-400, 5-6", Some((2, 9))),
            ("bytes=-3", Some((7, 9))),
            ("bytes=-30", Some((0, 9))),
            ("bytes=-0", None),
            ("bytes=-", None),
            ("bytes=10-", None),
            ("bytes=5-4", None),
            ("items=0-4", None),
        ] {
            assert_eq!(parse_range(header, 10), want, "{header}");
        }
        assert_eq!(parse_range("bytes=0-", 0), None);
        assert_eq!(parse_range("bytes=-5", 0), None);
    }

    #[tokio::test]
    async fn a_song_is_served_whole_or_in_part() {
        let folder = TempFolder::new();
        let song = folder.write("song.MP3", b"0123456789");
        let whole = serve_song(&song, &HeaderMap::new()).await.unwrap();
        assert_eq!(
            (whole.status().as_u16(), &whole.headers()[CONTENT_TYPE]),
            (200, &"audio/mpeg".parse().unwrap())
        );
        assert_eq!(read(whole).await, b"0123456789");
        let ask = |range: &str| HeaderMap::from_iter([(RANGE, range.parse().unwrap())]);
        let part = serve_song(&song, &ask("bytes=3-5")).await.unwrap();
        assert_eq!(
            (part.status().as_u16(), &part.headers()[CONTENT_LENGTH]),
            (206, &"3".parse().unwrap())
        );
        assert_eq!(part.headers()[CONTENT_RANGE], "bytes 3-5/10");
        assert_eq!(read(part).await, b"345");
        assert_eq!(serve_song(&song, &ask("bytes=99-")).await.unwrap().status(), 416);
        assert!(serve_song(&folder.path("gone.mp3"), &HeaderMap::new()).await.is_none());
    }

    #[tokio::test]
    async fn the_page_answers_every_screen_and_nothing_outside_its_folder() {
        let folder = TempFolder::new();
        folder.write("secret.txt", b"secret");
        folder.write("ui/index.html", b"the page");
        folder.write("ui/assets/app-1234.js", b"script");
        let build = folder.path("ui");
        let get = |path: &'static str| {
            let build = build.clone();
            async move {
                let answer = serve_page(&build, path).await.unwrap();
                assert_eq!(answer.headers()["cross-origin-opener-policy"], "same-origin");
                assert_eq!(answer.headers()["cross-origin-embedder-policy"], "credentialless");
                let keep = answer.headers()[CACHE_CONTROL].to_str().unwrap().to_owned();
                (String::from_utf8(read(answer).await).unwrap(), keep)
            }
        };
        assert_eq!(get("/").await, ("the page".into(), "no-cache".into()));
        assert_eq!(get("/playlist/7").await.0, "the page");
        let (script, keep) = get("/assets/app-1234.js").await;
        assert!(script == "script" && keep.contains("immutable"), "{script} {keep}");
        for outside in
            ["/../secret.txt", "/assets/../../secret.txt", "/..\\secret.txt", "/C:/secret.txt"]
        {
            assert_eq!(get(outside).await.0, "the page", "{outside}");
        }
        assert!(serve_page(&folder.path("no-build"), "/").await.is_none());
    }
}
