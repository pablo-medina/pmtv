// Checks every stream of a playlist and proposes entries for `src/excluded-streams.txt`. Each
// stream is requested like a player would: the manifest, its first variant and a segment near
// the live edge, with VLC's User-Agent and any playlist-provided User-Agent/Referer. Streams
// that fail are retried in later passes, minutes apart, so a temporary outage is not mistaken
// for a dead stream. Run it manually; the repository has no CI:
//
//   node scripts/audit-streams.mjs --out=.cache/stream-audit
//   node scripts/audit-streams.mjs --playlist=src/supplement.m3u --out=.cache/supplement-audit
//
// Options: --playlist=<URL or file> (default: the iptv-org directory), --passes=3,
// --delay=<seconds between passes, 180>, --concurrency=64, --timeout=<seconds per stream, 20>.
// The output directory receives `results.json` (every attempt of every stream) and
// `exclusions.txt` (proposed lines, grouped by reason). Review them before copying: the checks
// run from one network, so access denied (401/403/451) and rate-limited streams are only
// reported, never proposed, because they may play from another country.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const DIRECTORY = 'https://iptv-org.github.io/iptv/index.m3u';
const VLC_AGENT = 'VLC/3.0.21 LibVLC/3.0.21';
const options = Object.fromEntries(
  process.argv
    .slice(2)
    .filter((arg) => arg.startsWith('--'))
    .map((arg) => {
      const [key, ...value] = arg.slice(2).split('=');
      return [key, value.join('=')];
    }),
);
const playlist = options.playlist || DIRECTORY;
const out = options.out || '.cache/stream-audit';
const passes = Number(options.passes || 3);
const delay = Number(options.delay || 180) * 1000;
const concurrency = Number(options.concurrency || 64);
const timeout = Number(options.timeout || 20) * 1000;

function parse(text) {
  const entries = [];
  let pending = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('#EXTINF:')) {
      const comma = line.search(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/);
      pending = { name: line.slice(comma + 1).trim(), agent: null, referer: null };
    } else if (line.startsWith('#EXTVLCOPT:http-user-agent=') && pending) {
      pending.agent = line.slice(27);
    } else if (line.startsWith('#EXTVLCOPT:http-referrer=') && pending) {
      pending.referer = line.slice(25);
    } else if (line && !line.startsWith('#') && pending) {
      if (/^https?:\/\//i.test(line)) entries.push({ ...pending, url: line });
      pending = null;
    }
  }
  return [...new Map(entries.map((entry) => [entry.url, entry])).values()];
}

async function read(url, entry, signal) {
  const headers = { 'user-agent': entry.agent || VLC_AGENT, accept: '*/*' };
  if (entry.referer) headers.referer = entry.referer;
  const response = await fetch(url, { headers, redirect: 'follow', signal });
  const chunks = [];
  let size = 0;
  if (response.body) {
    const reader = response.body.getReader();
    while (size < 1 << 20) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.length;
    }
    reader.cancel().catch(() => {});
  }
  return { response, body: Buffer.concat(chunks) };
}

async function check(entry) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    let url = entry.url;
    for (let level = 0; level < 4; level++) {
      const where = level ? ` (level ${level})` : '';
      const { response, body } = await read(url, entry, controller.signal);
      if (!response.ok) return `HTTP ${response.status}${where}`;
      if (!body.length) return `empty response${where}`;
      const head = body
        .subarray(0, 64)
        .toString('latin1')
        .replace(/^\xEF\xBB\xBF/, '')
        .trimStart();
      if (head.startsWith('#EXTM3U')) {
        const text = body.toString('utf8');
        const lines = text.split(/\r?\n/).map((line) => line.trim());
        if (/METHOD=SAMPLE-AES|#EXT-X-SESSION-KEY|widevine|playready/i.test(text))
          return 'DRM-protected';
        const uris = lines.filter((line) => line && !line.startsWith('#'));
        if (!uris.length) return `playlist has no entries${where}`;
        const master = lines.some((line) => line.startsWith('#EXT-X-STREAM-INF'));
        // A master playlist leads to its first variant; a media playlist to a recent segment.
        url = new URL(master ? uris[0] : uris[Math.max(0, uris.length - 2)], response.url).href;
        continue;
      }
      const type = response.headers.get('content-type') ?? '';
      if (!level && /text\/html/i.test(type) && /<html|<!doctype/i.test(head))
        return 'HTML page instead of a stream';
      return 'ok';
    }
    return 'playlist nesting too deep';
  } catch (error) {
    if (controller.signal.aborted) return 'timeout';
    return `network: ${error?.cause?.code || error?.cause?.message || error?.message || error}`;
  } finally {
    clearTimeout(timer);
  }
}

const reasons = {
  dns: 'The host name no longer resolves (DNS lookup fails).',
  refused: 'The server refuses connections.',
  timeout: 'No connection or no complete response within the probe timeouts.',
  network: 'The connection is reset or closed before a response.',
  tls: 'The secure connection fails (invalid or expired certificate, or a TLS error).',
  notfound: 'HTTP 404/410: the stream no longer exists at this address.',
  server: 'HTTP 5xx: the server fails every request.',
  rejected: 'Another HTTP 4xx error on every request.',
  html: 'A web page is served instead of a stream.',
  empty: 'The playlist is empty or lists no media.',
  drm: 'The stream is DRM-protected, which PMTV cannot play.',
  other: 'Other failures.',
};

/** Groups a failure. `denied`, `limited` and `unverified` are reported but never proposed. */
function classify(reason) {
  if (/^HTTP (401|403|451)/.test(reason)) return 'denied';
  if (/^HTTP 429/.test(reason)) return 'limited';
  // Failures that may belong to Node's HTTP client rather than to the stream: libVLC follows
  // other schemes and ports, tolerates length mismatches and can complete certificate chains.
  if (
    /unknown scheme|bad port|CONTENT_LENGTH_MISMATCH|HTTP2_STREAM_ERROR|UNABLE_TO_VERIFY_LEAF|UNABLE_TO_GET_ISSUER/.test(
      reason,
    )
  )
    return 'unverified';
  if (/^HTTP (404|410)/.test(reason)) return 'notfound';
  if (/^HTTP 5\d\d/.test(reason)) return 'server';
  if (/^HTTP 4\d\d/.test(reason)) return 'rejected';
  if (reason === 'timeout' || /CONNECT_TIMEOUT|HEADERS_TIMEOUT|BODY_TIMEOUT|ETIMEDOUT/.test(reason))
    return 'timeout';
  if (/ENOTFOUND|EAI_AGAIN/.test(reason)) return 'dns';
  if (/ECONNREFUSED/.test(reason)) return 'refused';
  if (/CERT|SSL|TLS|certificate|SELF_SIGNED|ALTNAME/i.test(reason)) return 'tls';
  if (/HTML/.test(reason)) return 'html';
  if (/DRM/.test(reason)) return 'drm';
  if (/empty|no entries/.test(reason)) return 'empty';
  if (/^network/.test(reason)) return 'network';
  return 'other';
}

const text = /^https?:\/\//.test(playlist)
  ? await (await fetch(playlist)).text()
  : readFileSync(playlist, 'utf8');
const entries = parse(text);
const results = new Map(entries.map((entry) => [entry.url, { name: entry.name, attempts: [] }]));
let pending = entries;
for (let pass = 1; pass <= passes && pending.length; pass++) {
  if (pass > 1) {
    console.log(`waiting ${delay / 1000} s before pass ${pass}`);
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
  console.log(`pass ${pass}: ${pending.length} streams`);
  let next = 0;
  let done = 0;
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (next < pending.length) {
        const entry = pending[next++];
        results.get(entry.url).attempts.push(await check(entry));
        if (++done % 500 === 0) console.log(`  ${done}/${pending.length}`);
      }
    }),
  );
  pending = pending.filter((entry) => results.get(entry.url).attempts.at(-1) !== 'ok');
}

const groups = Object.fromEntries(Object.keys(reasons).map((key) => [key, []]));
const reported = { denied: 0, limited: 0, unverified: 0 };
for (const [url, record] of results) {
  if (record.attempts.at(-1) === 'ok') continue;
  const classes = record.attempts.map(classify);
  const kept = ['denied', 'limited', 'unverified'].find((key) => classes.includes(key));
  if (kept) reported[kept]++;
  else groups[classes.at(-1)].push({ url, name: record.name });
}
let exclusions = '';
for (const [key, items] of Object.entries(groups)) {
  if (!items.length) continue;
  items.sort((a, b) => a.name.localeCompare(b.name));
  exclusions += `\n# ${reasons[key]} ${items.length} streams.\n`;
  for (const item of items) exclusions += `${item.url}  # ${item.name.replace(/\s+/g, ' ')}\n`;
}
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'results.json'), JSON.stringify(Object.fromEntries(results), null, 1));
writeFileSync(join(out, 'exclusions.txt'), exclusions);
const working = [...results.values()].filter((record) => record.attempts.at(-1) === 'ok').length;
console.log(
  JSON.stringify(
    {
      streams: results.size,
      working,
      proposed: Object.fromEntries(
        Object.entries(groups).map(([key, items]) => [key, items.length]),
      ),
      reportedOnly: reported,
    },
    null,
    1,
  ),
);
