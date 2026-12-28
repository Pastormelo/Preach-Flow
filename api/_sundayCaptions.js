// Authorised, read-only YouTube Data API calls. Tokens and timed text never enter app state.
const ROOT = "https://youtube.googleapis.com/youtube/v3/";
const MAX_BYTES = 1500000;
const MAX_SECONDS = 7200;

function captionsConfigured(env) {
  return !!(env.YOUTUBE_CLIENT_ID && env.YOUTUBE_CLIENT_SECRET && env.YOUTUBE_REFRESH_TOKEN &&
    /^UC[\w-]{22}$/.test(env.YOUTUBE_CHANNEL_ID || ""));
}

async function loadCaptions(env, videoId, deadline) {
  if (!captionsConfigured(env) || !/^[\w-]{11}$/.test(videoId)) throw Error("Caption settings");
  async function read(url, options, raw = false) {
    const remaining = deadline - Date.now();
    if (remaining < 1) throw Error("Caption deadline");
    const res = await fetch(url, { ...options, redirect: "error", cache: "no-store",
      signal: AbortSignal.timeout(Math.min(remaining, 7000)) });
    if (!res.ok || Number(res.headers.get("content-length")) > MAX_BYTES) throw Error("Caption request");
    const bytes = await res.arrayBuffer();
    if (bytes.byteLength > MAX_BYTES) throw Error("Caption size");
    const text = new TextDecoder().decode(bytes);
    return raw ? text : JSON.parse(text);
  }
  const auth = await read("https://oauth2.googleapis.com/token", { method: "POST",
    body: new URLSearchParams({ grant_type: "refresh_token", client_id: env.YOUTUBE_CLIENT_ID,
      client_secret: env.YOUTUBE_CLIENT_SECRET, refresh_token: env.YOUTUBE_REFRESH_TOKEN }) });
  if (!auth.access_token) throw Error("Caption authorization");
  const get = (path, query, raw) => read(ROOT + path + "?" + new URLSearchParams(query),
    { headers: { Authorization: "Bearer " + auth.access_token } }, raw);
  const videos = await get("videos", { part: "snippet,status,contentDetails", id: videoId });
  const video = videos.items?.find(v => v.id === videoId);
  if (!video || video.snippet?.channelId !== env.YOUTUBE_CHANNEL_ID ||
      video.status?.privacyStatus !== "public" || video.snippet.liveBroadcastContent !== "none")
    throw Error("Ineligible recording");
  const time = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(video.contentDetails?.duration);
  const duration = time && Number(time[1] || 0)*3600 + Number(time[2] || 0)*60 + Number(time[3] || 0);
  if (!duration || duration > MAX_SECONDS) throw Error("Unsupported duration");
  const tracks = await get("captions", { part: "snippet", videoId });
  // YouTube also returns lowercase "asr" for public auto-generated tracks.
  const available = tracks.items.filter(({id, snippet: s}) => id && s?.videoId === videoId &&
    s.status === "serving" && s.isDraft === false && /^en(-|$)/i.test(s.language) &&
    ["standard", "ASR", "asr"].includes(s.trackKind) && (!s.audioTrackType || s.audioTrackType === "primary" || s.audioTrackType === "unknown"));
  const track = available.find(t => t.snippet.trackKind === "standard") || available[0];
  if (!track) throw Error("No English captions");
  const srt = await get("captions/" + encodeURIComponent(track.id), { tfmt: "srt" }, true);
  return { kind: track.snippet.trackKind === "asr" ? "ASR" : track.snippet.trackKind, cues: parseSrt(srt, duration) };
}

function parseSrt(srt, duration) {
  const stamp = /^(\d{2}):([0-5]\d):([0-5]\d)[,.](\d{3})$/;
  const seconds = value => {
    const m = stamp.exec(value);
    if (!m) throw Error("Invalid time");
    return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
  };
  const cues = [];
  for (const block of srt.replace(/\r\n?/g, "\n").trim().split(/\n[ \t]*\n+/)) {
    const [index, line, ...body] = block.split("\n");
    if (!/^\d+$/.test(index.trim()) || !line) throw Error("Invalid cue");
    const pair = line.trim().split(/\s+-->\s+/);
    if (pair.length !== 2) throw Error("Invalid timing");
    const [start, end] = pair.map(seconds);
    const text = body.join(" ").replace(/<[^>]*>/g, "").replace(/&amp;/g, "&")
      .replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();
    if (!text || start < (cues.at(-1)?.start ?? 0) || start >= duration || end <= start ||
        end > duration + 1 || end - start > 30 || text.length > 800) throw Error("Bad caption");
    cues.push({ start, end, text });
  }
  // Don't accept an isolated excerpt as if we had checked the whole message.
  if (cues.length < 3 || cues[0].start > 180 || duration - cues.at(-1).end > 180 ||
      cues.some((c, i) => i && c.start - cues[i-1].end > 180)) throw Error("Incomplete captions");
  return cues;
}

function words(text) {
  return Array.from(text.matchAll(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu),
    m => ({ key: m[0].toLowerCase().replaceAll("’", "'"), from: m.index, to: m.index + m[0].length }));
}

// Never use a model timestamp to break a tie. Match contiguous words, even across cue boundaries.
function verifyMoments(track, draft, verdict) {
  if (!["supported", "revised"].includes(verdict?.decision)) throw Error("Review withheld");
  const tokens = track.cues.flatMap(c => words(c.text).map(w => ({ ...w, c })));
  function locate(quote, original) {
    if (typeof quote !== "string" || quote.length > 264) throw Error("Missing excerpt");
    const keys = words(quote).map(w => w.key);
    if (keys.length < 8 || keys.length > 20 || new Set(keys).size < 4) throw Error("Weak excerpt");
    const matches = (list, i) => keys.every((key, j) => list[i+j]?.key === key);
    if (original) {
      const source = words(original);
      if (!source.some((_, i) => matches(source, i))) throw Error("Changed evidence");
    }
    const hits = [];
    tokens.forEach((_, i) => {
      if (!matches(tokens, i)) return;
      const span = tokens.slice(i, i + keys.length);
      if (span.at(-1).c.end - span[0].c.start > 45 ||
          span.some((w, j) => j && w.c.start - span[j-1].c.end > 4)) return;
      hits.push(span);
    });
    if (hits.length !== 1) throw Error("Missing or ambiguous excerpt");
    const span = hits[0], first = span[0], last = span.at(-1);
    const cues = [...new Set(span.map(w => w.c))];
    const exact = cues.map(c => c.text.slice(c === first.c ? first.from : 0,
      c === last.c ? last.to : undefined)).join(" ");
    if (exact.length > 264) throw Error("Oversize excerpt");
    return { seconds: Math.floor(first.c.start), end: last.c.end, quote: exact };
  }
  const strength = locate(verdict.strength?.quote, draft.strength.quote);
  const growth = locate(verdict.growth?.quote, draft.growth.quote);
  const context = locate(verdict.contextQuote);
  const all = [strength, growth, context].sort((a,b) => a.seconds - b.seconds);
  if (all.some((x,i) => i && x.seconds < all[i-1].end) ||
      Math.abs(context.seconds - growth.seconds) > 180) throw Error("Insufficient context");
  const publicMoment = ({ seconds, quote }) => ({ seconds, quote });
  return { strength: publicMoment(strength), growth: publicMoment(growth), context: publicMoment(context) };
}

module.exports = { captionsConfigured, loadCaptions, parseSrt, verifyMoments };
