use serde::Serialize;
use std::collections::{HashMap, HashSet};
use tauri_plugin_http::reqwest::Url;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Channel {
    pub id: String,
    pub name: String,
    pub logo: Option<String>,
    pub group: String,
    pub country: Option<String>,
    /// The playlist's `tvg-id`, kept for programme guide lookups.
    pub tvg_id: Option<String>,
    pub url: String,
    pub user_agent: Option<String>,
    pub referer: Option<String>,
}

pub fn http_url(value: &str) -> Result<Url, String> {
    let url = Url::parse(value).map_err(|_| "Invalid playlist URL".to_string())?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.host_str().is_none()
    {
        return Err("Only HTTP and HTTPS URLs without credentials are supported".into());
    }
    Ok(url)
}

// Split EXTINF metadata at the first comma outside a quoted attribute.
fn split_metadata(line: &str) -> (&str, &str) {
    let mut quoted = false;
    for (index, character) in line.char_indices() {
        if character == '"' {
            quoted = !quoted;
        } else if character == ',' && !quoted {
            return (&line[..index], line[index + 1..].trim());
        }
    }
    (line, "")
}

fn attributes(metadata: &str) -> HashMap<String, String> {
    let mut result = HashMap::new();
    let bytes = metadata.as_bytes();
    let mut cursor = 0;
    while cursor < bytes.len() {
        while cursor < bytes.len() && bytes[cursor].is_ascii_whitespace() {
            cursor += 1;
        }
        let start = cursor;
        while cursor < bytes.len() && bytes[cursor] != b'=' && !bytes[cursor].is_ascii_whitespace()
        {
            cursor += 1;
        }
        if cursor >= bytes.len() || bytes[cursor] != b'=' {
            while cursor < bytes.len() && !bytes[cursor].is_ascii_whitespace() {
                cursor += 1;
            }
            continue;
        }
        let key = &metadata[start..cursor];
        cursor += 1;
        let quoted = cursor < bytes.len() && bytes[cursor] == b'"';
        if quoted {
            cursor += 1;
        }
        let value_start = cursor;
        while cursor < bytes.len()
            && if quoted {
                bytes[cursor] != b'"'
            } else {
                !bytes[cursor].is_ascii_whitespace()
            }
        {
            cursor += 1;
        }
        result.insert(
            key.to_lowercase(),
            metadata[value_start..cursor].to_string(),
        );
        if quoted && cursor < bytes.len() {
            cursor += 1;
        }
    }
    result
}

fn country_code(value: &str) -> Option<String> {
    let code = value.split([';', ',', ' ']).next()?.trim();
    (code.len() == 2 && code.bytes().all(|byte| byte.is_ascii_alphabetic()))
        .then(|| code.to_uppercase())
}

fn stable_id(url: &str) -> String {
    // FNV-1a is explicit so favorites remain stable across platforms and releases.
    let hash = url.bytes().fold(0xcbf29ce484222325_u64, |hash, byte| {
        (hash ^ byte as u64).wrapping_mul(0x100000001b3)
    });
    format!("{hash:016x}")
}

pub fn parse_playlist(text: &str, base: &Url) -> Result<Vec<Channel>, String> {
    if !text
        .trim_start_matches(['\u{feff}', ' ', '\r', '\n', '\t'])
        .starts_with("#EXTM3U")
    {
        return Err("The source is not an extended M3U playlist".into());
    }
    if text.lines().any(|line| {
        line.starts_with("#EXT-X-TARGETDURATION:") || line.starts_with("#EXT-X-STREAM-INF:")
    }) {
        return Err(
            "This is a video stream manifest. Use a channel directory playlist instead".into(),
        );
    }
    let mut channels = Vec::new();
    let mut seen = HashSet::new();
    let mut pending: Option<(HashMap<String, String>, String)> = None;
    let mut ext_group = None;
    let mut user_agent = None;
    let mut referer = None;
    for line in text.lines().map(str::trim) {
        if let Some(metadata) = line.strip_prefix("#EXTINF:") {
            let (metadata, name) = split_metadata(metadata);
            pending = Some((attributes(metadata), name.to_string()));
            ext_group = None;
            user_agent = None;
            referer = None;
        } else if let Some(group) = line.strip_prefix("#EXTGRP:") {
            ext_group = Some(group.trim().to_string());
        } else if let Some(value) = line.strip_prefix("#EXTVLCOPT:http-user-agent=") {
            if value.len() <= 2048 && !value.contains(['\r', '\n', '\0']) {
                user_agent = Some(value.to_string());
            }
        } else if let Some(value) = line.strip_prefix("#EXTVLCOPT:http-referrer=") {
            if http_url(value).is_ok() {
                referer = Some(value.to_string());
            }
        } else if !line.is_empty() && !line.starts_with('#') {
            let Some((attrs, display_name)) = pending.take() else {
                continue;
            };
            let Ok(url) = base.join(line) else { continue };
            if http_url(url.as_str()).is_err() || !seen.insert(url.to_string()) {
                continue;
            }
            let name = if display_name.is_empty() {
                attrs
                    .get("tvg-name")
                    .cloned()
                    .unwrap_or_else(|| "Unnamed channel".into())
            } else {
                display_name
            };
            let country = attrs
                .get("tvg-country")
                .and_then(|country| country_code(country))
                .or_else(|| {
                    attrs
                        .get("tvg-id")
                        .and_then(|id| country_code(id.split('@').next()?.rsplit_once('.')?.1))
                });
            let logo = attrs
                .get("tvg-logo")
                .filter(|logo| !logo.is_empty())
                .and_then(|logo| base.join(logo).ok())
                .filter(|url| http_url(url.as_str()).is_ok())
                .map(|url| url.to_string());
            let group = attrs
                .get("group-title")
                .cloned()
                .or_else(|| ext_group.take())
                .filter(|group| {
                    !group.trim().is_empty() && !group.eq_ignore_ascii_case("undefined")
                })
                .unwrap_or_else(|| "General".into());
            channels.push(Channel {
                id: stable_id(url.as_str()),
                name,
                logo,
                group,
                country,
                tvg_id: attrs
                    .get("tvg-id")
                    .map(|id| id.trim().to_string())
                    .filter(|id| !id.is_empty() && id.len() <= 200),
                url: url.into(),
                user_agent: user_agent.take(),
                referer: referer.take(),
            });
        }
    }
    if channels.is_empty() {
        return Err("The playlist contains no supported HTTP or HTTPS channels".into());
    }
    channels.sort_by_cached_key(|channel| channel.name.to_lowercase());
    Ok(channels)
}

/// Checked channels that PMTV adds to its default directory. Keep only working HTTP/HTTPS
/// sources that the default directory lacks; the browser preview reads the same file.
const SUPPLEMENT: &str = include_str!("../../src/supplement.m3u");
/// Stream URLs of the default directory that were checked and no longer play.
const EXCLUDED: &str = include_str!("../../src/excluded-streams.txt");

fn excluded_streams() -> HashSet<String> {
    EXCLUDED
        .lines()
        // The URL is the first field; a comment (channel and reason) may follow it.
        .filter_map(|line| line.split_whitespace().next())
        .filter(|line| !line.starts_with('#'))
        // Normalize like the parser does (trailing slash, percent-encoding) so URLs match.
        .map(|line| Url::parse(line).map_or_else(|_| line.to_string(), String::from))
        .collect()
}

/// Removes excluded streams from the default directory and adds the supplementary channels
/// whose stream URLs it does not already list.
pub fn curate_directory(mut channels: Vec<Channel>, base: &Url) -> Vec<Channel> {
    let excluded = excluded_streams();
    channels.retain(|channel| !excluded.contains(channel.url.as_str()));
    let Ok(extra) = parse_playlist(SUPPLEMENT, base) else {
        return channels;
    };
    let known: HashSet<String> = channels.iter().map(|channel| channel.url.clone()).collect();
    channels.extend(
        extra
            .into_iter()
            .filter(|channel| !known.contains(&channel.url)),
    );
    channels.sort_by_cached_key(|channel| channel.name.to_lowercase());
    channels
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn supplement_parses_and_skips_streams_the_directory_already_has() {
        let extra = parse_playlist(SUPPLEMENT, &base()).unwrap();
        assert!(extra.len() > 300);
        assert!(extra.iter().all(
            |channel| channel.url.starts_with("https://") || channel.url.starts_with("http://")
        ));
        let merged = curate_directory(extra.clone(), &base());
        assert_eq!(merged.len(), extra.len());
        let merged = curate_directory(Vec::new(), &base());
        assert_eq!(merged.len(), extra.len());
    }

    #[test]
    fn removes_excluded_streams_from_the_directory() {
        let excluded = excluded_streams();
        assert!(!excluded.is_empty());
        let mut text = String::from("#EXTM3U\n#EXTINF:-1,Working\nhttps://example.com/live\n");
        for url in &excluded {
            text.push_str(&format!("#EXTINF:-1,Broken\n{url}\n"));
        }
        let directory = parse_playlist(&text, &base()).unwrap();
        // Excluded URLs are normalized like parsed ones, so each one matches its entry.
        assert_eq!(directory.len(), excluded.len() + 1);
        let curated = curate_directory(directory, &base());
        assert!(curated
            .iter()
            .all(|channel| !excluded.contains(channel.url.as_str())));
        assert!(curated.iter().any(|channel| channel.name == "Working"));
        assert!(curated.iter().all(|channel| channel.name != "Broken"));
    }
    fn base() -> Url {
        Url::parse("https://example.com/lists/world.m3u").unwrap()
    }

    #[test]
    fn handles_bom_quotes_commas_relative_urls_and_country_variants() {
        let text = "\u{feff}#EXTM3U\r\n#EXTINF:-1 tvg-id=\"News.ar@HD\" tvg-logo=\"/logo.png\" group-title=\"News, Local\",Noticias, en vivo\r\n../live/index.m3u8\r\n";
        let channels = parse_playlist(text, &base()).unwrap();
        assert_eq!(channels.len(), 1);
        assert_eq!(channels[0].name, "Noticias, en vivo");
        assert_eq!(channels[0].country.as_deref(), Some("AR"));
        assert_eq!(channels[0].group, "News, Local");
        assert_eq!(channels[0].url, "https://example.com/live/index.m3u8");
        assert_eq!(
            channels[0].logo.as_deref(),
            Some("https://example.com/logo.png")
        );
    }

    #[test]
    fn deduplicates_and_skips_unsupported_protocols() {
        let text = "#EXTM3U\n#EXTINF:-1,A\nhttps://example.com/a\n#EXTINF:-1,Duplicate\nhttps://example.com/a\n#EXTINF:-1,Unsupported\nrtsp://example.com/b\n#EXTINF:-1 tvg-country=\"es;pt\",B\nhttps://example.com/b";
        let channels = parse_playlist(text, &base()).unwrap();
        assert_eq!(channels.len(), 2);
        assert_eq!(channels[1].country.as_deref(), Some("ES"));
        assert_eq!(channels[0].id, stable_id("https://example.com/a"));
    }

    #[test]
    fn rejects_html_empty_sources_and_hls_manifests() {
        assert!(parse_playlist("<html>Not a playlist</html>", &base()).is_err());
        assert!(parse_playlist("#EXTM3U", &base()).is_err());
        assert!(parse_playlist(
            "#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\na.ts",
            &base()
        )
        .is_err());
        assert!(
            parse_playlist("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=123\na.m3u8", &base()).is_err()
        );
    }

    #[test]
    fn handles_unquoted_attributes_and_extgrp() {
        let channels = parse_playlist("#EXTM3U\n#EXTINF:-1 tvg-name=Canal tvg-country=AR,\n#EXTGRP:Culture\nhttps://example.com/live", &base()).unwrap();
        assert_eq!(channels[0].name, "Canal");
        assert_eq!(channels[0].group, "Culture");
    }

    #[test]
    fn validates_source_protocol_and_credentials() {
        assert!(http_url("https://example.com/list.m3u").is_ok());
        assert!(http_url("file:///etc/passwd").is_err());
        assert!(http_url("https://user:secret@example.com/list").is_err());
    }

    #[test]
    fn does_not_infer_a_country_from_a_bare_identifier() {
        let channels = parse_playlist("#EXTM3U\n#EXTINF:-1 tvg-id=\"TV\" group-title=\"Undefined\",Channel\nhttps://example.com/live", &base()).unwrap();
        assert!(channels[0].country.is_none());
        assert_eq!(channels[0].group, "General");
    }

    #[test]
    fn preserves_only_supported_request_headers_for_their_channel() {
        let channels = parse_playlist("#EXTM3U\n#EXTINF:-1,A\n#EXTVLCOPT:http-user-agent=Example Agent/1.0\n#EXTVLCOPT:http-referrer=https://example.com/watch\n#EXTVLCOPT:sout=unsupported\nhttps://example.com/a\n#EXTINF:-1,B\nhttps://example.com/b", &base()).unwrap();
        assert_eq!(channels[0].user_agent.as_deref(), Some("Example Agent/1.0"));
        assert_eq!(
            channels[0].referer.as_deref(),
            Some("https://example.com/watch")
        );
        assert!(channels[1].user_agent.is_none());
        assert!(channels[1].referer.is_none());
    }
}
