// Authorised, read-only YouTube Data API calls. Tokens and timed text never enter app state.
const ROOT = "https://youtube.googleapis.com/youtube/v3/";
const MAX_BYTES = 1500000;
const MAX_SECONDS = 7200;
const MAX_FINAL_OVERRUN = 10; // seconds of caption display time beyond the replay

function captionsConfigured(env) {
  return !!(env.YOUTUBE_CLIENT_ID && env.YOUTUBE_CLIENT_SECRET && env.YOUTUBE_REFRESH_TOKEN &&
    /^UC[\w-]{22}$/.test(env.YOUTUBE_CHANNEL_ID || ""));
}

// Only internal labels and numeric HTTP status may reach the log. Never log
// the exception, URL, response body, track ID, credentials or caption text.
class CaptionFailure extends Error {}

// Distinguish quota and access failures even if both have status 403.
async function httpReason(res) {
  try {
    const bytes = Number(res.headers.get("content-length"));
    if (bytes > 0 && bytes <= 16384 && res.headers.get("content-type")?.includes("application/json")) {
      const reason = (await res.json())?.error?.errors?.[0]?.reason;
      if (["quotaExceeded", "dailyLimitExceeded", "rateLimitExceeded"].includes(reason)) return "quota";
      if (["forbidden", "insufficientPermissions"].includes(reason)) return "forbidden";
      if (reason === "couldNotConvert") return "conversion";
      if (reason === "captionNotFound") return "missing_track";
    }
  } catch { /* Keep the HTTP status even if the error body is unreadable. */ }
  return "http";
}

async function loadCaptions(env, videoId, deadline) {
  const diagnostic = { stage: "settings", status: 0 };
  try {
    return await fetchTrack(env, videoId, deadline, diagnostic);
  } catch (error) {
    const reason = error instanceof CaptionFailure ? error.message :
      error?.name === "TimeoutError" ? "timeout" : "transport";
    console.error("[sunday] caption_failure", diagnostic.stage, diagnostic.status, reason);
    throw Error("Captions unavailable");
  }
}

async function fetchTrack(env, videoId, deadline, diagnostic) {
  if (!captionsConfigured(env) || !/^[\w-]{11}$/.test(videoId)) throw new CaptionFailure("configuration");
  async function read(stage, url, options) {
    diagnostic.stage = stage;
    diagnostic.status = 0;
    const remaining = deadline - Date.now();
    if (remaining < 1) throw new CaptionFailure("deadline");
    const res = await fetch(url, { ...options, redirect: "error", cache: "no-store",
      signal: AbortSignal.timeout(Math.min(remaining, 7000)) });
    diagnostic.status = Number.isInteger(res.status) ? res.status : 0;
    if (!res.ok) throw new CaptionFailure(await httpReason(res));
    if (Number(res.headers.get("content-length")) > MAX_BYTES) throw new CaptionFailure("size");
    const bytes = await res.arrayBuffer();
    if (bytes.byteLength > MAX_BYTES) throw new CaptionFailure("size");
    const text = new TextDecoder().decode(bytes);
    if (stage === "download") return text;
    try { return JSON.parse(text); } catch { throw new CaptionFailure("invalid_json"); }
  }
  const auth = await read("oauth", "https://oauth2.googleapis.com/token", { method: "POST",
    body: new URLSearchParams({ grant_type: "refresh_token", client_id: env.YOUTUBE_CLIENT_ID,
      client_secret: env.YOUTUBE_CLIENT_SECRET, refresh_token: env.YOUTUBE_REFRESH_TOKEN }) });
  if (!auth?.access_token) throw new CaptionFailure("missing_token");
  const get = (stage, path, query) => read(stage, ROOT + path + "?" + new URLSearchParams(query),
    { headers: { Authorization: "Bearer " + auth.access_token } });
  const videos = await get("video", "videos", { part: "snippet,status,contentDetails", id: videoId });
  if (!Array.isArray(videos?.items)) throw new CaptionFailure("invalid_response");
  const video = videos.items.find(v => v.id === videoId);
  if (!video || video.snippet?.channelId !== env.YOUTUBE_CHANNEL_ID ||
      video.status?.privacyStatus !== "public" || video.snippet.liveBroadcastContent !== "none")
    throw new CaptionFailure("ineligible");
  const time = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(video.contentDetails?.duration);
  const duration = time && Number(time[1] || 0)*3600 + Number(time[2] || 0)*60 + Number(time[3] || 0);
  if (!duration || duration > MAX_SECONDS) throw new CaptionFailure("duration");
  const tracks = await get("tracks", "captions", { part: "snippet", videoId });
  // YouTube also returns lowercase "asr" for public auto-generated tracks.
  if (!Array.isArray(tracks?.items)) throw new CaptionFailure("invalid_response");
  const available = tracks.items.filter(({id, snippet: s}) => id && s?.videoId === videoId &&
    s.status === "serving" && s.isDraft === false && /^en(-|$)/i.test(s.language) &&
    ["standard", "ASR", "asr"].includes(s.trackKind) && (!s.audioTrackType || s.audioTrackType === "primary" || s.audioTrackType === "unknown"));
  const track = available.find(t => t.snippet.trackKind === "standard") || available[0];
  if (!track) throw new CaptionFailure("no_track");
  const srt = await get("download", "captions/" + encodeURIComponent(track.id), { tfmt: "srt" });
  diagnostic.stage = "validate";
  return { kind: track.snippet.trackKind === "asr" ? "ASR" : track.snippet.trackKind, cues: parseSrt(srt, duration) };
}

function parseSrt(srt, duration) {
  const stamp = /^(\d{2}):([0-5]\d):([0-5]\d)[,.](\d{3})$/;
  const seconds = value => {
    const m = stamp.exec(value);
    if (!m) throw new CaptionFailure("timestamp");
    return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
  };
  const cues = [];
  const blocks = srt.replace(/\r\n?/g, "\n").trim().split(/\n[ \t]*\n+/);
  for (const [i, block] of blocks.entries()) {
    const [index, line, ...body] = block.split("\n");
    if (!/^\d+$/.test(index.trim()) || !line) throw new CaptionFailure("cue_structure");
    const pair = line.trim().split(/\s+-->\s+/);
    if (pair.length !== 2) throw new CaptionFailure("timing");
    const [start, end] = pair.map(seconds);
    const text = body.join(" ").replace(/<[^>]*>/g, "").replace(/&amp;/g, "&")
      .replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();
    if (!text) throw new CaptionFailure("empty_text");
    if (start < (cues.at(-1)?.start ?? 0)) throw new CaptionFailure("out_of_order");
    // The final caption can outlast a cut-off replay. Never move a start
    // or let clipping hide an invalid original span or a large overrun.
    const allowance = i === blocks.length - 1 ? MAX_FINAL_OVERRUN : 1;
    if (start >= duration) throw new CaptionFailure("start_outside");
    if (end > duration + allowance) throw new CaptionFailure("time_range");
    if (end <= start) throw new CaptionFailure("nonpositive_duration");
    if (end - start > 30) throw new CaptionFailure("long_cue");
    if (text.length > 800) throw new CaptionFailure("long_text");
    cues.push({ start, end: Math.min(end, duration), text });
  }
  // Don't accept an isolated excerpt as if we had checked the whole message.
  if (cues.length < 3 || cues[0].start > 180 || duration - cues.at(-1).end > 180 ||
      cues.some((c, i) => i && c.start - cues[i-1].end > 180)) throw new CaptionFailure("coverage");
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
