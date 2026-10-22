# EPG source audit — 2026-10-19

## Result

EPG is practical for PMTV using configurable XMLTV feeds, explicit channel mappings, and local caching. Pluto TV Argentina has particularly useful coverage. General Argentine television needs more mapping and data-quality checks; neither channel names nor successful downloads establish that a guide belongs to the selected regional feed.

This was a source/compatibility investigation. No EPG playback UI, application settings, or production implementation was added.

## Method

The live check ran at **2026-10-19 21:07 UTC / 18:07 Argentina time** from this Windows machine. It downloaded and decompressed the XMLTV files, parsed channels and programmes, checked current/future timestamps, and compared identifiers with the configured default [iptv-org directory](https://iptv-org.github.io/iptv/index.m3u). After HTTP validation and URL deduplication, the directory contained 11,352 entries, including 192 Argentine channel IDs and 89 Pluto entries labeled `@LatAm`.

Requests used ordinary HTTPS with certificate validation, no authentication or location overrides. Downloads and decompression were bounded. Temporary XML/JSON inputs, an audit script, and the machine-readable report are in the Git-ignored `.cache/epg-audit/` directory and `.cache/check_epg.py`.

## Sources checked

| Source                                                                               | Observed result                                                                                  | Programme horizon in downloaded data                               | Use in PMTV                                                                  |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| [Pluto Argentina XMLTV](https://i.mjh.nz/PlutoTV/ar.xml.gz)                          | HTTP 200; valid gzip/XMLTV; 193 channels and 4,593 programmes; 193 channels with a current entry | Through October 20, 16:00 UTC; individual channels can end earlier | Strong candidate for Pluto Argentina                                         |
| [IPTV-EPG Argentina](https://iptv-epg.org/files/epg-ar.xml.gz)                       | HTTP 200; valid gzip/XMLTV; 185 declared channels and 27,597 programmes                          | Through October 25, 04:00 UTC                                      | Broad Argentine feed, with quality filtering and explicit mappings           |
| [EPGShare AR1](https://epgshare01.online/epgshare01/epg_ripper_AR1.xml.gz)           | HTTP 200; valid gzip/XMLTV; 82 declared channels, 77 with programmes, and 11,191 programmes      | Through October 23, 09:45 UTC                                      | Alternative source for Argentine channels and CNN variants                   |
| [iptv-org hosted-guide index](https://github.com/iptv-org/epg/blob/master/GUIDES.md) | All four hosts were marked red with zero channels in the downloaded index                        | No usable hosted guide established by that index                   | Use its identifiers/adapters, rather than assume a hosted default feed works |

The Pluto URL redirects to the [publisher's GitHub file](https://github.com/matthuisman/i.mjh.nz/blob/master/PlutoTV/ar.xml.gz). A direct GitHub download produced the same guide data; these are two routes to the same publisher, not independent backups. The XML generation timestamp was October 19, 19:25:31 UTC.

IPTV-EPG's public URL redirects to a generated file path. Configuration should retain the stable public URL, not persist the generated redirect target. Its downloaded file was last modified at 20:24:05 UTC. EPGShare's file was last modified at 16:38:54 UTC.

## Pluto mapping and cross-checks

The Argentina guide uses Pluto's 24-character provider IDs. PMTV's directory uses IDs such as `PlutoTVDocumentales.us@LatAm`. Direct string matching therefore finds zero matches. The [iptv-org LatAm mapping](https://github.com/iptv-org/epg/blob/master/sites/pluto.tv/pluto.tv_latam.channels.xml) maps 53 directory entries into the Argentina guide.

The selected directory's known `jmp2.uk/plu-<provider-id>.m3u8` stream paths identify the actual provider ID for all 89 Pluto LatAm entries. **86 of those 89 IDs exist in the Argentina guide and have current programme data.** This is identifier/schedule coverage, not a playback test of all 89 channels. The three absent provider IDs belong to Naruto Shippuden, Pluto TV Karaoke por Stingray, and Pluto TV Mi Obsesion Favorita. They may require another regional guide or correction of the directory entry.

For three requested-interest channels, a separate live request to the Pluto endpoint used by [iptv-org's adapter](https://github.com/iptv-org/epg/blob/master/sites/pluto.tv/pluto.tv.config.js) returned current programming and approximately two days of schedules. Titles and current start/end times agreed with the XMLTV guide, within a millisecond for Investiga:

| Directory ID                         | Correct Pluto provider ID  | Programme at the check time | Argentina time |
| ------------------------------------ | -------------------------- | --------------------------- | -------------- |
| `PlutoTVDocumentales.us@LatAm`       | `5ddc503ac7ef120009b101a2` | Tierra Feroz                | 17:33–18:35    |
| `Investiga.us@LatAm`                 | `5dcde27ffae9520009c0c75a` | Contra Reloj                | 17:58–18:52    |
| `SmithsonianChannelPlutoTV.us@LatAm` | `63a084934734f30007457b2c` | Space Disasters LT          | 17:35–18:27    |

The directory's Investiga and Smithsonian logo URLs contain different provider IDs from their stream URLs. Following those logo IDs returned schedules for different variants. Logo metadata must not determine programme identity. Preserve the full feed-qualified directory ID and use explicit provider mappings.

The Pluto API is an additional integration option, but a reachable endpoint used by a community adapter is not a stable public API contract. Generic XMLTV support avoids making PMTV depend exclusively on it.

## Argentine channels and quality

- IPTV-EPG contained current schedules for Telefe, Telefe Córdoba, Telefe Rosario and Telefe Santa Fe. `Telefe.ar` and `TelefeRosario.ar` match existing directory channel IDs after separating the `@SD` feed suffix. Telefe Buenos Aires needs an explicit, reviewed association with the national/main Telefe guide; Interior, Internacional, Salta and Tucumán must not inherit it automatically.
- Only 17 IDs in the broad Argentine source match directory base IDs directly. Other channels need curated aliases or a manual selection. EPGShare's IDs use a different naming system, such as `Canal.Telefé.(Argentina).ar`, so its identity mapping also needs explicit handling. The corresponding iptv-org AR1 mapping file currently has empty `xmltv_id` values.
- EPGShare contained current Telefe, CNN Internacional and CNN en Español schedules. CNN US, CNN International and CNN en Español are distinct signals. This check does not establish the right schedule for PMTV's generic `CNN.us@SD` stream.
- The broad Argentine feed contained 3,240 `No Data` placeholder programmes and three entries exceeding 12 hours. Its current CNN entry had an unusually long duration. These should not be presented as verified programme information. The tested EPGShare file had no such placeholders or durations over 12 hours, although five declared channels had no programmes.
- Telefe's current title differed between the two sources even where the time interval matched. Fresh dates establish availability, not broadcast accuracy. No authoritative on-air comparison was performed for those Argentine guides.

## Recommended first implementation

1. Preserve `tvg-id` as a separate EPG identity, including its regional/feed suffix. Keep PMTV's URL-derived favorite/history IDs unchanged. The current parser uses `tvg-id` to infer country but does not expose it to the frontend.
2. Add configurable HTTP(S) XMLTV sources, gzip support, bounded Rust parsing, UTC normalization, and local cache retention when updates fail.
3. Include a Pluto Argentina source profile with provider-ID associations. Use reviewed aliases and manual assignment for Argentine broadcast and CNN variants. Do not merge conflicting programmes from multiple sources indiscriminately; select a preferred source per channel.
4. Start with current/next programme and the selected channel's daily schedule. Display missing, placeholder, expired and unavailable guide states accurately. Render all times in the operating-system time zone.
5. Persist source URLs and mapping overrides in `pmtv.config.json`; store downloaded guides separately in the application cache. Do not include third-party listings in the executable or repository.

## Limits

These are point-in-time network and data checks, not an uptime guarantee. Full-world coverage, every Argentine regional variant, physical playback/schedule synchronization, and long-term provider stability were not established. Provider availability and future programme horizons can change between refreshes. [EPG.PW's published country-feed list](https://epg.pw/xmltv.html?lang=en) did not advertise an Argentina-specific file, so it was not selected for this focused evaluation.
