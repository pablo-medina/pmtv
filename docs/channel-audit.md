# Channel audit — 2026-12-05

PMTV's default directory is the [iptv-org playlist](https://github.com/iptv-org/iptv). On 2026-12-05 every stream in it was requested from Argentina, failures were retried, and the results were used to curate the directory. The audit is repeatable with `scripts/audit-streams.mjs`.

## Method

- **Inputs.** The iptv-org `index.m3u` downloaded on 2026-12-05 (11,536 distinct HTTP/HTTPS stream URLs) and `src/supplement.m3u`.
- **Check.** Each stream was requested like a player requests it: the playlist, its first variant, then a segment near the live edge. Requests used VLC's User-Agent and any User-Agent or Referer the playlist declares, a 20-second limit per stream, and normal certificate validation. Encrypted (`SAMPLE-AES`, Widevine, PlayReady) playlists count as failures because PMTV cannot play DRM.
- **Retries.** Streams that failed were checked again in a second and a third pass, three minutes apart. 1,200 streams failed at least once but worked on a later pass, so a single failure is not evidence that a stream is dead.
- **Scope.** A successful check shows that the server delivered a playlist and media bytes. It does not decode video, so codec support, picture content and long-term availability are not established. The checks ran from one network in Argentina. Results can differ from other countries and change at any time.

## Results

| Result                                                       | Streams |
| ------------------------------------------------------------ | ------: |
| Working on the first pass                                    |   6,766 |
| Working on the second or third pass                          |   1,200 |
| Access denied (HTTP 401/403/451) or rate-limited             |   1,204 |
| Failed only in ways that may be specific to the check client |     130 |
| Failed all three passes; added to `src/excluded-streams.txt` |   2,232 |
| Telefe streams excluded by hand earlier the same day         |       4 |

Two of the hand-excluded Telefe streams return HTTP 403; they stay excluded because working Telefe sources are listed. After curation, the default directory lists 9,300 of its original streams plus 359 supplementary ones.

Excluded streams by reason, as recorded in the exclusion file:

| Reason                                             | Streams |
| -------------------------------------------------- | ------: |
| No connection or no complete response (timeouts)   |     788 |
| HTTP 404/410: the stream no longer exists          |     725 |
| Invalid or expired certificate, or a TLS error     |     205 |
| The host name no longer resolves (DNS)             |     187 |
| The server refuses connections                     |      93 |
| HTTP 5xx on every request                          |      81 |
| Another HTTP 4xx error on every request            |      58 |
| Empty playlist or no media listed                  |      55 |
| Connection reset or closed before a response       |      17 |
| A web page instead of a stream                     |      13 |
| DRM-protected                                      |      10 |
| Checked by hand before the audit (Telefe variants) |       4 |

### What stays in the directory

- **Access denied.** Most HTTP 401/403/451 responses are geoblocking: the stream plays only in its own country. These streams stay so that users in that country keep them. iptv-org labels many of them `[Geo-blocked]`.
- **Possible check-client failures.** Unusual ports, redirects to other schemes, wrong `Content-Length` headers, HTTP/2 stream resets and missing intermediate certificates make Node's HTTP client fail but may still work in libVLC. These streams stay.
- **Rate limiting.** HTTP 429 means the server is up.

### Exclusion file

`src/excluded-streams.txt` lists one URL per line, as the directory lists it, followed by the channel name as a comment. Groups are headed by their reason. Both parsers normalize these URLs like stream URLs (trailing slash, percent-encoding) before comparing. PMTV removes them only from the default directory; custom playlists are not changed. Other streams of the same channel are not affected, so a channel with one dead and one working URL keeps the working one.

Excluding a stream is reversible: delete its line. Re-run the audit before removing old entries, because the directory changes daily.

## iptv-org reports

The iptv-org repository tracks broken streams through `streams:remove` issues:

- No removal request was open on 2026-12-05.
- Of the 100 most recently closed requests (2026-11-28 to 2026-12-06), 87 were completed and 13 closed as not planned. Reasons were "Not loading" (91), "Stuck at a single frame" (3), and one each for black screen, looped video, wrong stream and a subscription message.
- Ten URLs from those requests were still in the downloaded directory: eight from requests closed as not planned and two from completed requests. The audit result, not the issue state, decided whether they were excluded.

Open `streams:add` requests were also reviewed. They were unofficial rebroadcasts of pay and free-to-air channels through a private IPTV server or URL shorteners. None was added: PMTV only adds streams published by the broadcaster or a free streaming service.

## New channels

The [Free-TV/IPTV](https://github.com/Free-TV/IPTV) playlist lists free-to-air channels only. Its streams that the iptv-org directory lacks were checked with the same three-pass method, excluding video-on-demand groups, web pages (YouTube, Twitch) and channels iptv-org marks as closed. Unofficial rebroadcasts were also left out: streams served from bare IP addresses or IPTV restreaming paths (`/play/a…/`), which carried pay channels such as AMC, Eurosport and Nickelodeon, and proxies that re-serve other services' channels or radio stations. 357 working streams from 54 countries were added to `src/supplement.m3u`:

- Categories come from the iptv-org channel database when the stream has a known `tvg-id`; otherwise the stream is listed as `Undefined`, as iptv-org does.
- Countries come from `tvg-country`, the `tvg-id` suffix or Free-TV's country group.
- Free-TV's geoblocking marker becomes `[Geo-blocked]` in the name; its other markers are removed.
- Logos are the ones Free-TV declares. PMTV shows a monogram when a stream has none.

Several URLs can exist for one channel. PMTV lists each as a separate entry, so a user can try another source when one stops working.

## Repeating the audit

```sh
node scripts/audit-streams.mjs --out=.cache/stream-audit
node scripts/audit-streams.mjs --playlist=src/supplement.m3u --out=.cache/supplement-audit
```

The first command checks the iptv-org directory, the second the supplement. Each writes every attempt to `results.json` and proposed exclusion lines to `exclusions.txt` in the Git-ignored `.cache/` directory. Review the proposals before copying them into `src/excluded-streams.txt`, and remove dead supplement entries by hand.
