//! The order of Liked songs, Downloaded and Local files. A list is newest first until the user moves
//! a song in it. From then on every song keeps its place, and songs that come in later go on top.

use std::collections::{HashMap, HashSet};

use axum::http::StatusCode;
use rusqlite::{params, Connection};

use crate::error::{Error, Result};
use crate::library::all;
use crate::types::TrackId;

/// The lists Looptone keeps by itself.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum SongList {
    Liked,
    Downloaded,
    Local,
}

impl SongList {
    pub fn parse(name: &str) -> Option<SongList> {
        [SongList::Liked, SongList::Downloaded, SongList::Local]
            .into_iter()
            .find(|list| list.name() == name)
    }

    fn name(self) -> &'static str {
        match self {
            SongList::Liked => "liked",
            SongList::Downloaded => "downloaded",
            SongList::Local => "local",
        }
    }

    /// The songs in it, when each came in, and what orders songs that came in together.
    fn rows(self) -> &'static str {
        match self {
            SongList::Liked => {
                "SELECT track_id, at, track_id AS tie FROM feedback WHERE kind = 'like'"
            }
            SongList::Downloaded => {
                "SELECT track_id, saved_at AS at, track_id AS tie FROM downloads WHERE path IS NOT NULL"
            }
            SongList::Local => "SELECT track_id, found_at AS at, path AS tie FROM local_files",
        }
    }
}

/// The songs of a list from top to bottom, and when each came in.
pub fn songs(c: &Connection, list: SongList) -> Result<Vec<(TrackId, i64)>> {
    let sql = format!(
        "SELECT s.track_id, s.at FROM ({}) s
         LEFT JOIN song_order o ON o.list = ?1 AND o.track_id = s.track_id
         ORDER BY o.place IS NOT NULL, o.place DESC, s.at DESC, s.tie",
        list.rows()
    );
    all(c, &sql, [list.name()], |r| Ok((r.get(0)?, r.get(1)?)))
}

/// Put a song right above `above`, or last when that is None.
pub fn move_song(
    c: &Connection,
    list: SongList,
    id: &TrackId,
    above: Option<&TrackId>,
) -> Result<()> {
    let listed: Vec<TrackId> = songs(c, list)?.into_iter().map(|(id, _)| id).collect();
    if !listed.contains(id) {
        return Err(Error::missing("This song isn't in the list"));
    }
    if above.is_some_and(|above| above == id || !listed.contains(above)) {
        let changed = "The list changed. Reload it and try again.";
        return Err(Error::Refused(StatusCode::CONFLICT, changed.into()));
    }
    let sql = "SELECT track_id, place FROM song_order WHERE list = ?1 ORDER BY place DESC";
    let places: Vec<(TrackId, i64)> = all(c, sql, [list.name()], |r| Ok((r.get(0)?, r.get(1)?)))?;
    let placed: HashSet<&TrackId> = places.iter().map(|(id, _)| id).collect();
    let new = listed.iter().filter(|id| !placed.contains(id));
    // Songs taken out of the list keep their place among the others, for an undo.
    let mut order: Vec<&TrackId> =
        new.chain(places.iter().map(|(id, _)| id)).filter(|other| *other != id).collect();
    let to = above.and_then(|above| order.iter().position(|other| *other == above));
    order.insert(to.unwrap_or(order.len()), id);

    let places: HashMap<&TrackId, i64> = places.iter().map(|(id, place)| (id, *place)).collect();
    let mut put = c.prepare_cached(
        "INSERT INTO song_order (list, track_id, place) VALUES (?1, ?2, ?3)
         ON CONFLICT (list, track_id) DO UPDATE SET place = excluded.place",
    )?;
    for (place, id) in (1..).zip(order.into_iter().rev()) {
        if places.get(id) != Some(&place) {
            put.execute(params![list.name(), id, place])?;
        }
    }
    Ok(())
}

/// Drop the place a song had, so that it comes in on top like any new song.
pub fn forget(c: &Connection, list: SongList, id: &TrackId) -> Result<()> {
    c.prepare_cached("DELETE FROM song_order WHERE list = ?1 AND track_id = ?2")?
        .execute(params![list.name(), id])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{now_ms, Db};
    use crate::library::{like, unlike};
    use crate::testing::{id, song, Dice};

    /// The numbers of the liked songs from top to bottom.
    fn order(c: &Connection) -> Vec<usize> {
        let songs = songs(c, SongList::Liked).unwrap();
        songs.iter().map(|(id, _)| id.as_str()[6..].parse().unwrap()).collect()
    }

    /// Like songs 1 to `n`, at the times 1 to `n`.
    fn like_all(c: &Connection, n: usize) {
        (1..=n).for_each(|i| drop(like(c, &song(i, "A"), Some(i as i64)).unwrap()));
    }

    #[test]
    fn a_moved_song_goes_above_the_one_named_and_new_songs_go_on_top() {
        let db = Db::in_memory();
        db.write(|c| {
            let place = |n, above: Option<usize>| {
                move_song(c, SongList::Liked, &id(n), above.map(id).as_ref())
            };
            like_all(c, 4);
            assert_eq!(order(c), [4, 3, 2, 1]);
            place(4, Some(1))?;
            assert_eq!(order(c), [3, 2, 4, 1]);
            place(3, None)?;
            assert_eq!(order(c), [2, 4, 1, 3]);
            like(c, &song(5, "A"), None)?;
            assert_eq!(order(c), [5, 2, 4, 1, 3]);
            assert_eq!(place(9, None).unwrap_err().message(), "This song isn't in the list");
            for above in [9, 1] {
                assert!(place(1, Some(above)).unwrap_err().message().contains("list changed"));
            }
            assert_eq!(order(c), [5, 2, 4, 1, 3]);
            assert_eq!(songs(c, SongList::Downloaded)?, []);
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn whatever_is_liked_removed_undone_and_moved_no_other_song_changes_its_place() {
        let mut dice = Dice(3);
        for _ in 0..60 {
            let db = Db::in_memory();
            db.write(|c| {
                like_all(c, 5);
                for _ in 0..30 {
                    let before = order(c);
                    let n = 1 + dice.roll(8);
                    let without: Vec<_> = before.iter().copied().filter(|x| *x != n).collect();
                    match dice.roll(3) {
                        0 if before.contains(&n) => {
                            let (_, at) = songs(c, SongList::Liked)?
                                .into_iter()
                                .find(|(song, _)| *song == id(n))
                                .unwrap();
                            unlike(c, &id(n))?;
                            assert_eq!(order(c), without);
                            // An undo at once puts everything back.
                            like(c, &song(n, "A"), Some(at))?;
                            assert_eq!(order(c), before);
                            unlike(c, &id(n))?;
                        }
                        0 => {
                            // Nobody likes two songs in one millisecond.
                            let last = now_ms();
                            while now_ms() == last {
                                std::hint::spin_loop();
                            }
                            like(c, &song(n, "A"), None)?;
                            assert_eq!(order(c), [&[n], &before[..]].concat());
                        }
                        1 if !before.contains(&n) => {
                            like(c, &song(n, "A"), Some(0))?;
                            let others: Vec<_> = order(c).into_iter().filter(|x| *x != n).collect();
                            assert_eq!(others, before);
                        }
                        _ if before.contains(&n) => {
                            let to = dice.roll(before.len());
                            let above = without.get(to).copied().map(id);
                            move_song(c, SongList::Liked, &id(n), above.as_ref())?;
                            let mut wanted = without;
                            wanted.insert(to, n);
                            assert_eq!(order(c), wanted);
                        }
                        _ => {}
                    }
                }
                Ok(())
            })
            .unwrap();
        }
    }
}
