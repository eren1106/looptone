//! A song's length, said once. YouTube's AAC files are MP4s in pieces ("fragmented"). They give their
//! length in the header, where such a file should leave it out, and again in the pieces. Apple's player
//! adds the two up and shows every song twice as long as it is. So on an iPhone the header's is blanked
//! on the way to the player, which then counts the pieces.

use axum::body::Body;
use axum::http::header::{CONTENT_TYPE, RANGE};
use axum::http::HeaderMap;
use axum::response::Response;
use bytes::Bytes;
use futures_util::{stream, StreamExt};

/// A header is under 1 KB in YouTube's files. A file without one in its first bytes is left alone.
const MAX_HEADER: usize = 64 * 1024;

/// An MP4 file is made of boxes, which hold others. The name and the inside of each box from `from` to
/// `to` that is whole.
fn boxes(
    file: &[u8],
    from: usize,
    to: usize,
) -> impl Iterator<Item = (&[u8], usize, usize)> + use<'_> {
    let mut at = from;
    std::iter::from_fn(move || {
        let size = u32::from_be_bytes(file.get(at..at + 4)?.try_into().ok()?) as usize;
        let (start, end) = (at + 8, at.checked_add(size)?);
        if size < 8 || end > to {
            return None;
        }
        at = end;
        Some((&file[start - 4..start], start, end))
    })
}

/// Where the header is, once all of it is here.
fn header(file: &[u8]) -> Option<(usize, usize)> {
    boxes(file, 0, file.len()).find(|(name, ..)| name == b"moov").map(|(_, from, to)| (from, to))
}

/// Blank the lengths in the header of a file in pieces. Nothing else moves or changes.
fn blank_length(file: &mut [u8]) {
    let Some(moov) = header(file) else {
        return;
    };
    let mut lengths = vec![];
    let mut in_pieces = false;
    let mut look_in = vec![moov];
    while let Some((from, to)) = look_in.pop() {
        for (name, start, end) in boxes(file, from, to) {
            // How far into the box its length is, in the short form and in the long one.
            let (short, long) = match name {
                b"trak" | b"mdia" => {
                    look_in.push((start, end));
                    continue;
                }
                b"mvhd" | b"mdhd" => (16, 24),
                b"tkhd" => (20, 28),
                b"mvex" => {
                    in_pieces = true;
                    continue;
                }
                _ => continue,
            };
            let length = match file.get(start) {
                Some(0) => start + short..start + short + 4,
                Some(1) => start + long..start + long + 8,
                _ => continue,
            };
            if length.end <= end {
                lengths.push(length);
            }
        }
    }
    if in_pieces {
        lengths.into_iter().for_each(|length| file[length].fill(0));
    }
}

/// `song`, the answer to `request`, with its length said once.
pub async fn one_length(request: &HeaderMap, song: Response) -> Response {
    let text = |headers: &HeaderMap, name| {
        headers.get(name).and_then(|v| v.to_str().ok()).unwrap_or_default().to_owned()
    };
    let range = text(request, RANGE);
    let from_start = range.is_empty() || range.trim().starts_with("bytes=0-");
    if !from_start || !text(song.headers(), CONTENT_TYPE).starts_with("audio/mp4") {
        return song;
    }
    let (parts, body) = song.into_parts();
    let mut rest = body.into_data_stream();
    let mut start = vec![];
    let mut broken = None;
    while header(&start).is_none() && start.len() < MAX_HEADER {
        match rest.next().await {
            Some(Ok(more)) => start.extend_from_slice(&more),
            Some(Err(e)) => {
                broken = Some(Err(e));
                break;
            }
            None => break,
        }
    }
    blank_length(&mut start);
    let start = stream::iter([Ok(Bytes::from(start))].into_iter().chain(broken));
    Response::from_parts(parts, Body::from_stream(start.chain(rest)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mock::AAC;

    /// The lengths the header gives: the file's, the track's and the sound's.
    fn lengths(file: &[u8]) -> [u32; 3] {
        [(b"mvhd", 16), (b"tkhd", 20), (b"mdhd", 16)].map(|(name, skip)| {
            let at = file.windows(4).position(|four| four == name).unwrap() + 4 + skip;
            u32::from_be_bytes(file[at..at + 4].try_into().unwrap())
        })
    }

    async fn sent(range: Option<&str>, kind: &str, pieces: Vec<&'static [u8]>) -> Vec<u8> {
        let mut request = HeaderMap::new();
        if let Some(range) = range {
            request.insert(RANGE, range.parse().unwrap());
        }
        let pieces = pieces.into_iter().map(|piece| Ok::<_, std::io::Error>(Bytes::from(piece)));
        let song = Response::builder().header(CONTENT_TYPE, kind);
        let song = song.body(Body::from_stream(stream::iter(pieces.collect::<Vec<_>>()))).unwrap();
        let body = one_length(&request, song).await.into_body();
        axum::body::to_bytes(body, usize::MAX).await.unwrap().to_vec()
    }

    #[tokio::test]
    async fn the_header_stops_giving_a_length_and_nothing_else_changes() {
        assert_eq!(lengths(AAC), [180 * 44_100; 3]);
        // The header may arrive in parts.
        for cut in [1, 30, 400, 5_000] {
            let (one, two) = AAC.split_at(cut);
            let song = sent(Some("bytes=0-"), "audio/mp4", vec![one, two]).await;
            assert_eq!(lengths(&song), [0; 3], "cut at {cut}");
            assert_eq!(song.len(), AAC.len());
            assert!(song.iter().zip(AAC).filter(|(a, b)| a != b).count() <= 12);
        }
        assert_eq!(lengths(&sent(None, "audio/mp4", vec![AAC]).await), [0; 3]);
    }

    #[tokio::test]
    async fn what_is_not_the_start_of_a_file_in_pieces_stays_as_it_is() {
        for (range, kind, song) in [
            (Some("bytes=0-1"), "audio/mp4", &AAC[..2]),
            (Some("bytes=100-"), "audio/mp4", &AAC[100..]),
            (None, "audio/webm", AAC),
            (None, "audio/mp4", &b"no MP4 file at all"[..]),
            (None, "audio/mp4", &[0; 100][..]),
        ] {
            assert_eq!(sent(range, kind, vec![song]).await, song, "{range:?} {kind}");
        }
        // A whole MP4 file has no pieces to count, so it keeps its length.
        let mut whole = AAC.to_vec();
        let at = whole.windows(4).position(|four| four == b"mvex").unwrap();
        whole[at..at + 4].copy_from_slice(b"free");
        let before = whole.clone();
        blank_length(&mut whole);
        assert_eq!(whole, before);
    }
}
