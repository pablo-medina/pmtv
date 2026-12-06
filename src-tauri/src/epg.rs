//! Electronic programme guide. PMTV looks up XMLTV guides silently: a channel without a
//! matching guide, or a guide that fails to download, simply shows no schedule.
//!
//! Sources, in order of preference for a channel:
//! 1. Pluto TV channels, identified by the provider ID in their stream URL, from the
//!    i.mjh.nz Pluto TV guide.
//! 2. Guides announced by the loaded playlist (`x-tvg-url`/`url-tvg`), matched by `tvg-id`.
//! 3. The iptv-epg.org guide for the channel's country, matched by its iptv-org channel ID.
//!
//! Downloads are bounded, cached on disk for six hours and parsed into a short window of
//! programmes around the present.

use flate2::read::GzDecoder;
use quick_xml::events::Event;
use serde::Serialize;
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Read},
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri_plugin_http::reqwest::{self, Url};

const MAX_DOWNLOAD: usize = 48 * 1024 * 1024;
const MAX_XML: u64 = 512 * 1024 * 1024;
const FRESH: Duration = Duration::from_secs(6 * 3600);
const STALE: Duration = Duration::from_secs(48 * 3600);
const RETRY_FAILED: Duration = Duration::from_secs(30 * 60);
/// Programmes kept per source: from one hour ago to a day ahead.
const PAST_MS: i64 = 3600 * 1000;
const AHEAD_MS: i64 = 24 * 3600 * 1000;
/// Longer entries are placeholders in the observed feeds, not real programmes.
const MAX_PROGRAMME_MS: i64 = 12 * 3600 * 1000;
const MAX_HEADER_GUIDES: usize = 3;

const PLUTO_GUIDE: &str = "https://i.mjh.nz/PlutoTV/all.xml.gz";
const EPGSHARE_AR: &str = "https://epgshare01.online/epgshare01/epg_ripper_AR1.xml.gz";

/// Reviewed associations between directory IDs (with or without the feed suffix) and guides
/// that use their own identifiers. Each one was checked by name, broadcaster and region; a
/// guide must not be assigned to another regional feed of the same brand by similarity.
const ALIASES: &[(&str, &str, &str)] = &[
    ("Telefe.ar", EPGSHARE_AR, "Canal.Telefé.(Argentina).ar"),
    (
        "TelefeBuenosAires.ar",
        EPGSHARE_AR,
        "Canal.Telefé.(Argentina).ar",
    ),
    (
        "ElTrece.ar",
        EPGSHARE_AR,
        "Canal.13.de.Argentina.(El.Trece).ar",
    ),
    (
        "AmericaTV.ar",
        EPGSHARE_AR,
        "Canal.America.TV.(Argentina).ar",
    ),
    (
        "TelevisionPublica.ar",
        EPGSHARE_AR,
        "Canal.Televisión.Pública.(Argentina).ar",
    ),
    ("Pakapaka.ar", EPGSHARE_AR, "Canal.Pakapaka.ar"),
    ("TyCSports.ar", EPGSHARE_AR, "Canal.TyC.Sports.ar"),
    ("EuropaEuropa.ar", EPGSHARE_AR, "Canal.Europa.Europa.ar"),
    ("CNNenEspanol.us", EPGSHARE_AR, "Canal.CNN.en.Español.ar"),
    (
        "CNNInternational.us@LatinAmerica",
        EPGSHARE_AR,
        "Canal.CNN.Internacional.ar",
    ),
    ("DW.de@Espanol", EPGSHARE_AR, "Canal.DW.(Latinoamérica).ar"),
    (
        "NTN24.co",
        EPGSHARE_AR,
        "Canal.NTN24.(Nuestra.Tele.Noticias.24.Horas).ar",
    ),
    (
        "TVEInternacionalAmerica.es",
        EPGSHARE_AR,
        "Canal.TVE.Internacional.(Televisión.Española).ar",
    ),
    ("TVChile.cl", EPGSHARE_AR, "Canal.TV.Chile.ar"),
    ("Canal1.co", EPGSHARE_AR, "Canal.1.(Colombia).ar"),
    (
        "CanalCapital.co",
        EPGSHARE_AR,
        "Canal.Capital.(Colombia).ar",
    ),
    (
        "CanalInstitucional.co",
        EPGSHARE_AR,
        "Canal.Institucional.(Colombia).ar",
    ),
    ("Cablenoticias.co", EPGSHARE_AR, "Canal.Cablenoticias.ar"),
    ("SenalColombia.co", EPGSHARE_AR, "Canal.Señal.Colombia.ar"),
    ("Teleantioquia.co", EPGSHARE_AR, "Canal.Teleantioquia.ar"),
    ("Telecaribe.co", EPGSHARE_AR, "Canal.Telecaribe.ar"),
    ("SNT.py", EPGSHARE_AR, "Canal.SNT.(Paraguay).ar"),
    ("Paravision.py", EPGSHARE_AR, "Canal.Paravisión.ar"),
    ("EWTN.us@Spanish", EPGSHARE_AR, "Canal.EWTN.en.Español.ar"),
    ("NHKWorldJapan.jp", EPGSHARE_AR, "Canal.NHK.World.ar"),
    ("GaliciaTVAmerica.es", EPGSHARE_AR, "Canal.Galicia.TV.ar"),
    (
        "LasEstrellasLatinAmerica.mx",
        EPGSHARE_AR,
        "Canal.Las.Estrellas.(Argentina).ar",
    ),
];

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Programme {
    pub title: String,
    pub subtitle: Option<String>,
    pub description: Option<String>,
    pub category: Option<String>,
    /// Unix time in milliseconds.
    pub start: i64,
    pub stop: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Listing {
    /// The current programme first (if any), then upcoming ones.
    pub programmes: Vec<Programme>,
    pub source: String,
}

type Schedule = HashMap<String, Vec<Programme>>;

struct Loaded {
    at: SystemTime,
    schedule: Arc<Schedule>,
    ok: bool,
}

#[derive(Default)]
pub struct Service {
    cache: Option<PathBuf>,
    sources: Mutex<HashMap<String, Arc<tokio::sync::Mutex<Option<Loaded>>>>>,
    header_guides: Mutex<Vec<String>>,
}

impl Service {
    pub fn new(cache: Option<PathBuf>) -> Self {
        Self {
            cache,
            ..Self::default()
        }
    }

    /// Remembers the guide URLs announced by the playlist that was just loaded.
    pub fn set_header_guides(&self, guides: Vec<String>) {
        if let Ok(mut current) = self.header_guides.lock() {
            *current = guides;
        }
    }

    pub async fn lookup(
        &self,
        client: &reqwest::Client,
        tvg_id: Option<&str>,
        stream: &str,
    ) -> Option<Listing> {
        let now = now_ms();
        for (source, keys) in self.candidates(tvg_id, stream) {
            let Some(schedule) = self.schedule(client, &source).await else {
                continue;
            };
            for key in &keys {
                if let Some(programmes) = schedule.get(key) {
                    let upcoming: Vec<Programme> = programmes
                        .iter()
                        .filter(|programme| programme.stop > now)
                        .take(8)
                        .cloned()
                        .collect();
                    // A guide without a programme running now does not describe this stream.
                    if upcoming.first().is_some_and(|first| first.start <= now) {
                        return Some(Listing {
                            programmes: upcoming,
                            source: Url::parse(&source)
                                .ok()
                                .and_then(|url| url.host_str().map(str::to_string))
                                .unwrap_or_default(),
                        });
                    }
                }
            }
        }
        None
    }

    fn candidates(&self, tvg_id: Option<&str>, stream: &str) -> Vec<(String, Vec<String>)> {
        let mut result = vec![];
        if let Some(id) = pluto_id(stream) {
            result.push((PLUTO_GUIDE.to_string(), vec![id]));
        }
        let Some(id) = tvg_id.map(str::trim).filter(|id| !id.is_empty()) else {
            return result;
        };
        let base = id.split('@').next().unwrap_or(id).to_string();
        let keys: Vec<String> = if base == id {
            vec![id.to_string()]
        } else {
            vec![id.to_string(), base.clone()]
        };
        for (alias, guide, key) in ALIASES {
            if *alias == id || *alias == base {
                result.push((guide.to_string(), vec![key.to_string()]));
            }
        }
        if let Ok(guides) = self.header_guides.lock() {
            for guide in guides.iter() {
                result.push((guide.clone(), keys.clone()));
            }
        }
        if let Some((_, country)) = base.rsplit_once('.') {
            if country.len() == 2 && country.bytes().all(|byte| byte.is_ascii_lowercase()) {
                result.push((
                    format!("https://iptv-epg.org/files/epg-{country}.xml.gz"),
                    vec![base],
                ));
            }
        }
        result
    }

    async fn schedule(&self, client: &reqwest::Client, source: &str) -> Option<Arc<Schedule>> {
        let slot = {
            let mut sources = self.sources.lock().ok()?;
            sources.entry(source.to_string()).or_default().clone()
        };
        // One download per source; concurrent lookups wait for it.
        let mut loaded = slot.lock().await;
        let now = SystemTime::now();
        if let Some(current) = loaded.as_ref() {
            let age = now.duration_since(current.at).unwrap_or_default();
            if age < if current.ok { FRESH } else { RETRY_FAILED } {
                return current.ok.then(|| current.schedule.clone());
            }
        }
        let schedule = self.fetch(client, source).await;
        let ok = schedule.is_some();
        let schedule = Arc::new(schedule.unwrap_or_default());
        *loaded = Some(Loaded {
            at: now,
            schedule: schedule.clone(),
            ok,
        });
        ok.then_some(schedule)
    }

    async fn fetch(&self, client: &reqwest::Client, source: &str) -> Option<Schedule> {
        let path = self
            .cache
            .as_ref()
            .map(|directory| directory.join(format!("{:016x}.xmltv", fnv(source))));
        let cached_age = path
            .as_ref()
            .and_then(|path| std::fs::metadata(path).ok())
            .and_then(|meta| meta.modified().ok())
            .and_then(|modified| SystemTime::now().duration_since(modified).ok());
        let bytes = if cached_age.is_some_and(|age| age < FRESH) {
            read_cache(&path)
        } else {
            match download(client, source).await {
                Some(bytes) => {
                    if let Some(path) = &path {
                        write_cache(path, &bytes);
                    }
                    Some(bytes)
                }
                // Keep showing a recent guide while its source is unreachable.
                None if cached_age.is_some_and(|age| age < STALE) => read_cache(&path),
                None => None,
            }
        }?;
        let now = now_ms();
        tauri::async_runtime::spawn_blocking(move || parse(&bytes, now).ok())
            .await
            .ok()
            .flatten()
            .filter(|schedule| !schedule.is_empty())
    }
}

fn read_cache(path: &Option<PathBuf>) -> Option<Vec<u8>> {
    std::fs::read(path.as_ref()?).ok()
}

fn write_cache(path: &PathBuf, bytes: &[u8]) {
    if let Some(directory) = path.parent() {
        let _ = std::fs::create_dir_all(directory);
    }
    let temporary = path.with_extension("tmp");
    if std::fs::write(&temporary, bytes).is_ok() {
        let _ = std::fs::rename(&temporary, path);
    }
}

async fn download(client: &reqwest::Client, source: &str) -> Option<Vec<u8>> {
    let url = crate::playlist::http_url(source).ok()?;
    let mut response = client
        .get(url)
        .timeout(Duration::from_secs(90))
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?;
    if response
        .content_length()
        .is_some_and(|length| length > MAX_DOWNLOAD as u64)
    {
        return None;
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if bytes.len() + chunk.len() > MAX_DOWNLOAD {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    Some(bytes)
}

/// The Pluto TV channel ID of `jmp2.uk/plu-<id>` and Pluto stitcher stream URLs.
pub fn pluto_id(stream: &str) -> Option<String> {
    let url = Url::parse(stream).ok()?;
    let host = url.host_str()?;
    let path = url.path();
    let candidate = if host == "jmp2.uk" {
        path.strip_prefix("/plu-")?.split('.').next()?
    } else if host.ends_with("pluto.tv") {
        let mut segments = path.split('/');
        segments.find(|segment| *segment == "channel")?;
        segments.next()?
    } else {
        return None;
    };
    (candidate.len() == 24 && candidate.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .then(|| candidate.to_ascii_lowercase())
}

/// Guide URLs from an extended M3U header (`x-tvg-url` or `url-tvg`, comma separated).
pub fn header_guides(playlist: &str) -> Vec<String> {
    let Some(header) = playlist
        .trim_start_matches('\u{feff}')
        .lines()
        .next()
        .filter(|line| line.starts_with("#EXTM3U"))
    else {
        return vec![];
    };
    let mut guides = vec![];
    for attribute in ["x-tvg-url=\"", "url-tvg=\""] {
        let Some(start) = header.find(attribute) else {
            continue;
        };
        let rest = &header[start + attribute.len()..];
        let value = rest.split('"').next().unwrap_or_default();
        for url in value.split(',').map(str::trim) {
            if crate::playlist::http_url(url).is_ok() && !guides.iter().any(|known| known == url) {
                guides.push(url.to_string());
            }
        }
    }
    guides.truncate(MAX_HEADER_GUIDES);
    guides
}

fn fnv(text: &str) -> u64 {
    text.bytes().fold(0xcbf29ce484222325_u64, |hash, byte| {
        (hash ^ byte as u64).wrapping_mul(0x100000001b3)
    })
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or_default()
}

/// Parses XMLTV `YYYYMMDDhhmmss [+-]hhmm` into Unix milliseconds.
pub fn xmltv_time(value: &str) -> Option<i64> {
    let value = value.trim();
    let digits = value.get(..14)?;
    if !digits.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let number = |range: std::ops::Range<usize>| digits[range].parse::<i64>().ok();
    let (year, month, day) = (number(0..4)?, number(4..6)?, number(6..8)?);
    let (hour, minute, second) = (number(8..10)?, number(10..12)?, number(12..14)?);
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) || hour > 23 || minute > 59 {
        return None;
    }
    // Days from the civil calendar (Howard Hinnant's algorithm).
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (month + 9) % 12;
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    let mut seconds = days * 86400 + hour * 3600 + minute * 60 + second;
    let zone = value[14..].trim();
    if zone.len() == 5 && (zone.starts_with('+') || zone.starts_with('-')) {
        let hours = zone[1..3].parse::<i64>().ok()?;
        let minutes = zone[3..5].parse::<i64>().ok()?;
        let offset = hours * 3600 + minutes * 60;
        seconds -= if zone.starts_with('-') {
            -offset
        } else {
            offset
        };
    }
    Some(seconds * 1000)
}

fn placeholder(title: &str) -> bool {
    let title = title.trim().to_ascii_lowercase();
    title.is_empty()
        || matches!(
            title.as_str(),
            "no data" | "no data available" | "no information" | "sin información" | "n/a"
        )
}

fn entity(name: &str) -> Option<char> {
    Some(match name {
        "amp" => '&',
        "lt" => '<',
        "gt" => '>',
        "quot" => '"',
        "apos" => '\'',
        _ => {
            let number = name.strip_prefix('#')?;
            let code = match number.strip_prefix(['x', 'X']) {
                Some(hex) => u32::from_str_radix(hex, 16).ok()?,
                None => number.parse().ok()?,
            };
            char::from_u32(code)?
        }
    })
}

#[derive(Default)]
struct Draft {
    channel: String,
    start: i64,
    stop: i64,
    title: Option<String>,
    subtitle: Option<String>,
    description: Option<String>,
    category: Option<String>,
}

/// Parses gzip-compressed or plain XMLTV, keeping programmes near `now`.
pub fn parse(bytes: &[u8], now: i64) -> Result<Schedule, String> {
    let source: Box<dyn Read> = if bytes.starts_with(&[0x1f, 0x8b]) {
        Box::new(GzDecoder::new(bytes).take(MAX_XML))
    } else {
        Box::new(bytes.take(MAX_XML))
    };
    parse_reader(BufReader::new(source), now)
}

fn parse_reader(input: impl BufRead, now: i64) -> Result<Schedule, String> {
    let mut reader = quick_xml::Reader::from_reader(input);
    let mut buffer = Vec::new();
    let mut schedule: Schedule = HashMap::new();
    let mut draft: Option<Draft> = None;
    let mut field: Option<&'static str> = None;
    let mut text = String::new();
    loop {
        let event = reader
            .read_event_into(&mut buffer)
            .map_err(|e| e.to_string())?;
        match event {
            Event::Start(element) => match element.name().as_ref() {
                "programme" => {
                    let mut next = Draft::default();
                    for attribute in element.attributes().flatten() {
                        let value = attribute
                            .normalized_value(quick_xml::XmlVersion::Implicit1_0)
                            .unwrap_or_default();
                        match attribute.key.as_ref() {
                            "channel" => next.channel = value.into_owned(),
                            "start" => next.start = xmltv_time(&value).unwrap_or(0),
                            "stop" => next.stop = xmltv_time(&value).unwrap_or(0),
                            _ => {}
                        }
                    }
                    let keep = !next.channel.is_empty()
                        && next.start > 0
                        && next.stop > next.start
                        && next.stop - next.start <= MAX_PROGRAMME_MS
                        && next.stop > now - PAST_MS
                        && next.start < now + AHEAD_MS;
                    draft = keep.then_some(next);
                }
                name if draft.is_some() => {
                    field = match name {
                        "title" => Some("title"),
                        "sub-title" => Some("subtitle"),
                        "desc" => Some("description"),
                        "category" => Some("category"),
                        _ => None,
                    };
                    text.clear();
                }
                _ => {}
            },
            Event::Text(content) if field.is_some() => text.push_str(&content.xml10_content()),
            Event::CData(content) if field.is_some() => text.push_str(&content.into_inner()),
            Event::GeneralRef(reference) if field.is_some() => {
                if let Some(character) = entity(&reference.into_inner()) {
                    text.push(character);
                }
            }
            Event::End(element) => match element.name().as_ref() {
                "programme" => {
                    if let Some(done) = draft.take() {
                        if let Some(title) = done.title.filter(|title| !placeholder(title)) {
                            schedule.entry(done.channel).or_default().push(Programme {
                                title,
                                subtitle: done.subtitle,
                                description: done.description,
                                category: done.category,
                                start: done.start,
                                stop: done.stop,
                            });
                        }
                    }
                    field = None;
                }
                _ => {
                    if let (Some(name), Some(current)) = (field.take(), draft.as_mut()) {
                        let value = text.trim();
                        let slot = match name {
                            "title" => &mut current.title,
                            "subtitle" => &mut current.subtitle,
                            "description" => &mut current.description,
                            _ => &mut current.category,
                        };
                        // The first value wins; feeds repeat titles in several languages.
                        if slot.is_none() && !value.is_empty() {
                            *slot = Some(value.chars().take(2000).collect());
                        }
                    }
                }
            },
            Event::Eof => break,
            _ => {}
        }
        buffer.clear();
    }
    for programmes in schedule.values_mut() {
        programmes.sort_by_key(|programme| programme.start);
        // Overlapping entries from merged feeds: keep the earliest.
        let mut end = i64::MIN;
        programmes.retain(|programme| {
            let keep = programme.start >= end;
            if keep {
                end = programme.stop;
            }
            keep
        });
    }
    Ok(schedule)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_xmltv_times_with_offsets() {
        assert_eq!(xmltv_time("19700101000000 +0000"), Some(0));
        assert_eq!(
            xmltv_time("20261205210000 -0300"),
            xmltv_time("20261206000000 +0000")
        );
        assert_eq!(xmltv_time("20240229120000"), Some(1_709_208_000_000));
        assert_eq!(xmltv_time("2026"), None);
    }

    #[test]
    fn keeps_current_programmes_and_drops_placeholders() {
        let now = xmltv_time("20261205120000 +0000").unwrap();
        let xml = r#"<?xml version="1.0"?><tv>
          <channel id="News.ar"><display-name>News</display-name></channel>
          <programme channel="News.ar" start="20261205113000 +0000" stop="20261205123000 +0000">
            <title lang="es">Noticias &amp; m&#225;s</title><title lang="en">News</title>
            <desc><![CDATA[Resumen]]></desc><category>News</category></programme>
          <programme channel="News.ar" start="20261205123000 +0000" stop="20261205130000 +0000">
            <title>No Data</title></programme>
          <programme channel="News.ar" start="20261205130000 +0000" stop="20261206130000 +0000">
            <title>Too long</title></programme>
          <programme channel="News.ar" start="20261201000000 +0000" stop="20261201010000 +0000">
            <title>Old</title></programme>
        </tv>"#;
        let schedule = parse(xml.as_bytes(), now).unwrap();
        let programmes = &schedule["News.ar"];
        assert_eq!(programmes.len(), 1);
        assert_eq!(programmes[0].title, "Noticias & más");
        assert_eq!(programmes[0].description.as_deref(), Some("Resumen"));
        assert_eq!(programmes[0].category.as_deref(), Some("News"));
    }

    #[test]
    fn reads_gzip_feeds() {
        use flate2::{write::GzEncoder, Compression};
        use std::io::Write;
        let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
        encoder
            .write_all(br#"<tv><programme channel="a" start="20261205110000 +0000" stop="20261205130000 +0000"><title>A</title></programme></tv>"#)
            .unwrap();
        let bytes = encoder.finish().unwrap();
        let now = xmltv_time("20261205120000 +0000").unwrap();
        assert_eq!(parse(&bytes, now).unwrap()["a"][0].title, "A");
    }

    #[test]
    fn identifies_pluto_channels_and_header_guides() {
        assert_eq!(
            pluto_id("https://jmp2.uk/plu-62ba60f059624e000781c436.m3u8").as_deref(),
            Some("62ba60f059624e000781c436")
        );
        assert_eq!(
            pluto_id("https://service-stitcher.clusters.pluto.tv/stitch/hls/channel/5ddc503ac7ef120009b101a2/master.m3u8").as_deref(),
            Some("5ddc503ac7ef120009b101a2")
        );
        assert_eq!(pluto_id("https://example.com/plu-1.m3u8"), None);
        assert_eq!(
            header_guides("#EXTM3U x-tvg-url=\"https://a.example/g.xml.gz, file:///x, https://b.example/g.xml\"\n"),
            vec!["https://a.example/g.xml.gz", "https://b.example/g.xml"]
        );
        assert!(header_guides("#EXTINF:-1,A").is_empty());
    }

    #[test]
    fn prefers_pluto_then_playlist_guides_then_country_guides() {
        let service = Service::new(None);
        service.set_header_guides(vec!["https://guide.example/us.xml.gz".into()]);
        let candidates = service.candidates(
            Some("Telefe.ar@SD"),
            "https://jmp2.uk/plu-62ba60f059624e000781c436.m3u8",
        );
        assert_eq!(candidates[0].0, PLUTO_GUIDE);
        assert_eq!(candidates[1].0, EPGSHARE_AR);
        assert_eq!(candidates[1].1, vec!["Canal.Telefé.(Argentina).ar"]);
        assert_eq!(candidates[2].1, vec!["Telefe.ar@SD", "Telefe.ar"]);
        assert_eq!(
            candidates[3],
            (
                "https://iptv-epg.org/files/epg-ar.xml.gz".to_string(),
                vec!["Telefe.ar".to_string()]
            )
        );
        assert!(service
            .candidates(None, "https://example.com/live.m3u8")
            .is_empty());
    }
}
