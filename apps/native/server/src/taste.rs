//! What the owner picked on first launch: the languages they listen to and artists they like. The
//! languages point Home's charts at countries; the artists count in recommendations from day one.

use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;

use chrono::{Datelike, Local};
use futures_util::future::{join_all, try_join_all};

use crate::catalog::Catalog;
use crate::db::Db;
use crate::error::Result;
use crate::jobs::Kept;
use crate::library::{put_setting, setting};
use crate::pages::CountryCharts;
use crate::types::{parse_taste_picks, AlbumSummary, ArtistSummary, Charts, TastePicks, Track};

const SETTING: &str = "taste";
const SUGGESTED_ARTISTS: usize = 24;
/// Several YouTube requests make one answer, and charts change slowly: keep answers this long.
const KEEP: Duration = Duration::from_secs(6 * 60 * 60);
/// This many artists' pages are read for new releases.
const RELEASE_ARTISTS: usize = 8;
const RELEASES_PER_ARTIST: usize = 2;
const RELEASES_SHOWN: usize = 16;

/// The country whose YouTube Music charts are mostly in this language. YouTube has no language
/// filter, so a country stands in for it. A best guess at what each chart holds, not a measurement.
/// Hokkien and Tamil share a country with a bigger language: their artists come mostly from search.
fn region(language: &str) -> Option<&'static str> {
    Some(match language {
        "mandarin" | "hokkien" => "TW",
        "cantonese" => "HK",
        "english" => "US",
        "malay" => "MY",
        "korean" => "KR",
        "japanese" => "JP",
        "hindi" | "tamil" => "IN",
        _ => return None,
    })
}

fn regions<'a>(languages: impl IntoIterator<Item = &'a str>) -> Vec<&'static str> {
    let mut seen = HashSet::new();
    languages.into_iter().filter_map(region).filter(|region| seen.insert(*region)).collect()
}

/// One from each list in turn, each item once: no country crowds out the others.
fn interleave<T: Clone, K: Eq + std::hash::Hash>(lists: &[&[T]], key: impl Fn(&T) -> K) -> Vec<T> {
    let longest = lists.iter().map(|list| list.len()).max().unwrap_or(0);
    let in_turn = (0..longest).flat_map(|i| lists.iter().filter_map(move |list| list.get(i)));
    let mut seen = HashSet::new();
    in_turn.filter(|item| seen.insert(key(item))).cloned().collect()
}

pub struct Taste {
    db: Arc<Db>,
    catalog: Arc<Catalog>,
    countries: Kept<Arc<CountryCharts>>,
    trending: Kept<Arc<Vec<Track>>>,
    releases: Kept<Vec<AlbumSummary>>,
}

impl Taste {
    pub fn new(db: Arc<Db>, catalog: Arc<Catalog>) -> Arc<Taste> {
        let (countries, trending, releases) = (Kept::new(KEEP), Kept::new(KEEP), Kept::new(KEEP));
        Arc::new(Taste { db, catalog, countries, trending, releases })
    }

    /// None until the owner saved or skipped the first-launch picks.
    pub fn picks(&self) -> Result<Option<TastePicks>> {
        let saved = self.db.read(|c| setting(c, SETTING))?;
        Ok(saved.and_then(|json| parse_taste_picks(&serde_json::from_str(&json).ok()?)))
    }

    pub fn save(&self, picks: &TastePicks) -> Result<()> {
        let json = serde_json::to_string(picks)?;
        self.db.write(|c| put_setting(c, SETTING, &json))
    }

    async fn country(self: &Arc<Self>, country: &'static str) -> Result<Arc<CountryCharts>> {
        let me = self.clone();
        self.countries
            .get(country, async move { Ok(Arc::new(me.catalog.country_charts(country).await?)) })
            .await
    }

    /// A country's "Trending 20" songs.
    async fn trending_in(self: &Arc<Self>, country: &'static str) -> Result<Arc<Vec<Track>>> {
        let me = self.clone();
        let read = async move {
            Ok(Arc::new(match &me.country(country).await?.trending_list {
                Some(list) => me.catalog.playlist(list).await?.tracks,
                None => Vec::new(),
            }))
        };
        self.trending.get(country, read).await
    }

    /// This year's releases of these artists, the newest first per artist.
    async fn releases_of(
        self: &Arc<Self>,
        artists: Vec<ArtistSummary>,
    ) -> Result<Vec<AlbumSummary>> {
        let me = self.clone();
        let ids: Vec<String> = artists.into_iter().map(|artist| artist.id).collect();
        let key = ids.join(",");
        let read = async move {
            let year = Local::now().year().to_string();
            let of_artist = |id| {
                let (me, year) = (&me, &year);
                async move {
                    // An artist whose page can't be read has no news.
                    let albums =
                        me.catalog.artist(id).await.map(|artist| artist.albums).unwrap_or_default();
                    let this_year =
                        albums.into_iter().filter(|album| album.subtitle.contains(year));
                    this_year.take(RELEASES_PER_ARTIST).collect::<Vec<_>>()
                }
            };
            let lists = join_all(ids.iter().map(|id| of_artist(id.as_str()))).await;
            let lists: Vec<_> = lists.iter().map(Vec::as_slice).collect();
            let mut releases = interleave(&lists, |album| album.id.clone());
            releases.truncate(RELEASES_SHOWN);
            Ok(releases)
        };
        self.releases.get(&key, read).await
    }

    /// Home's "Popular right now" and "New releases". With no language that names a country, YouTube's
    /// pick for this address. Otherwise each country's trending songs, and this year's releases of the
    /// picked artists first, then of each country's top artists.
    pub async fn charts(self: &Arc<Self>) -> Result<Charts> {
        let picks = self.picks()?.unwrap_or_default();
        let regions = regions(picks.languages.iter().map(String::as_str));
        if regions.is_empty() {
            return self.catalog.charts().await;
        }
        let (trending, tops) = tokio::try_join!(
            try_join_all(regions.iter().map(|region| self.trending_in(region))),
            try_join_all(regions.iter().map(|region| self.country(region))),
        )?;
        let mut artists = vec![picks.artists.as_slice()];
        artists.extend(tops.iter().map(|top| top.top_artists.as_slice()));
        let mut artists = interleave(&artists, |artist| artist.id.clone());
        artists.truncate(RELEASE_ARTISTS);
        let trending: Vec<_> = trending.iter().map(|songs| songs.as_slice()).collect();
        Ok(Charts {
            trending: interleave(&trending, |song| song.id.clone()),
            new_releases: self.releases_of(artists).await?,
        })
    }

    /// Artists to pick from for these languages: each country's top artists, in turn.
    pub async fn suggested_artists(
        self: &Arc<Self>,
        languages: &str,
    ) -> Result<Vec<ArtistSummary>> {
        let regions = regions(languages.split(','));
        let tops = try_join_all(regions.iter().map(|region| self.country(region))).await?;
        let tops: Vec<_> = tops.iter().map(|top| top.top_artists.as_slice()).collect();
        let mut artists = interleave(&tops, |artist| artist.id.clone());
        artists.truncate(SUGGESTED_ARTISTS);
        Ok(artists)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{fake_youtube, fake_yt_dlp, page, song, FakeYoutube};
    use serde_json::json;

    async fn setup() -> (Arc<Taste>, FakeYoutube) {
        let youtube = fake_youtube().await;
        let catalog = Arc::new(Catalog::new(youtube.client(), fake_yt_dlp().0));
        (Taste::new(Arc::new(Db::in_memory()), catalog), youtube)
    }

    fn picks(languages: &[&str], artists: &[&str]) -> TastePicks {
        let artist = |id: &&str| ArtistSummary {
            id: (*id).into(),
            name: "Mock".into(),
            artwork_url: String::new(),
        };
        TastePicks {
            languages: languages.iter().map(|l| (*l).to_owned()).collect(),
            artists: artists.iter().map(artist).collect(),
        }
    }

    /// A country whose chart has these songs and these top artists.
    fn country(youtube: &FakeYoutube, name: &str, songs: &[usize], artists: &[&str]) {
        let list = format!("PLmocklist{name}");
        let artists = artists.iter().map(|id| page::artist_row(id, "Mock Artist")).collect();
        youtube.page("browse", &format!("\"{name}\""), page::country_charts(&list, artists));
        let songs: Vec<_> = songs.iter().map(|n| page::song_row(&song(*n, "A"))).collect();
        youtube.page(
            "browse",
            &format!("VL{list}"),
            page::playlist("Trending 20", "", songs, None),
        );
    }

    #[tokio::test]
    async fn picks_are_kept() {
        let (taste, _) = setup().await;
        assert_eq!(taste.picks().unwrap(), None);
        taste.save(&picks(&["malay"], &["UC1"])).unwrap();
        assert_eq!(taste.picks().unwrap(), Some(picks(&["malay"], &["UC1"])));
        taste.db.write(|c| put_setting(c, SETTING, "{damaged")).unwrap();
        assert_eq!(taste.picks().unwrap(), None);
    }

    #[tokio::test]
    async fn without_a_country_the_charts_are_youtubes_own() {
        let (taste, youtube) = setup().await;
        youtube.page(
            "browse",
            "FEmusic_explore",
            page::explore(vec![page::song_row(&song(1, "A"))], vec![]),
        );
        taste.save(&picks(&["other"], &[])).unwrap();
        assert_eq!(taste.charts().await.unwrap().trending, [song(1, "A")]);
    }

    #[tokio::test]
    async fn countries_take_turns_and_picked_artists_come_first() {
        let (taste, youtube) = setup().await;
        country(&youtube, "TW", &[1, 2, 3], &["UCtw"]);
        country(&youtube, "US", &[4, 1], &["UCus"]);
        let year = Local::now().year();
        for (id, albums) in [("UCpick", 3), ("UCtw", 1)] {
            let album =
                |n| page::card(&format!("MPRE{id}{n}"), "Mock Album", &format!("Single • {year}"));
            let old = page::card(&format!("MPRE{id}old"), "Old Album", "Single • 1999");
            let albums = [vec![old], (0..albums).map(album).collect()].concat();
            youtube.page(
                "browse",
                &format!("\"{id}\""),
                page::artist("Mock Artist", vec![], albums),
            );
        }
        taste.save(&picks(&["mandarin", "hokkien", "english"], &["UCpick"])).unwrap();
        let charts = taste.charts().await.unwrap();
        assert_eq!(charts.trending, [1, 4, 2, 3].map(|n| song(n, "A")));
        // The third artist's page can't be read.
        let ids: Vec<_> = charts.new_releases.iter().map(|album| album.id.as_str()).collect();
        assert_eq!(ids, ["MPREUCpick0", "MPREUCtw0", "MPREUCpick1"]);
        // Asked again, the kept answers do.
        let asked = youtube.tube().asked.len();
        assert_eq!(taste.charts().await.unwrap(), charts);
        assert_eq!(youtube.tube().asked.len(), asked);
    }

    #[tokio::test]
    async fn suggested_artists_come_from_each_language_in_turn() {
        let (taste, youtube) = setup().await;
        country(&youtube, "KR", &[], &["UCa", "UCb"]);
        country(&youtube, "JP", &[], &["UCc", "UCa"]);
        let artists = taste.suggested_artists("korean,nonsense,japanese").await.unwrap();
        assert_eq!(
            json!(artists.iter().map(|a| &a.id).collect::<Vec<_>>()),
            json!(["UCa", "UCc", "UCb"])
        );
        assert_eq!(taste.suggested_artists("").await.unwrap(), []);
        assert!(taste.suggested_artists("hindi").await.is_err());
    }
}
