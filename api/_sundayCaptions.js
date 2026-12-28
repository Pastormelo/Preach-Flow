// Authorised, read-only YouTube Data API calls. Tokens and timed text never enter app state.
const ROOT = "https://youtube.googleapis.com/youtube/v3/";
const MAX_BYTES = 1500000;
const MAX_SECONDS = 7200;
const REPLAY_TAIL_SECONDS = 10;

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

const AMBIENT_MARKER = /(?:\[\s*(?:music|applause|laughter|cheering|singing|silence)\s*\]|\(\s*(?:music|applause|laughter|cheering|singing|silence)\s*\)|♪+)/gi;
const BOUNDARY_SPLIT = /\s*(>{2,}|\[\s*(?:inaudible|crosstalk|unclear|unintelligible|_+)\s*\]|\(\s*(?:inaudible|crosstalk|unclear|unintelligible)\s*\))\s*/gi;

class VerificationFailure extends Error {
  constructor(reason, detail = "") {
    super(reason);
    this.reason = reason;
    this.detail = detail;
    this.retryable = false;
  }
}

function decodeEntities(raw) {
  return raw
    .replace(/<[^>]*>/g, "")
    .replace(/&amp;/gi, "&")
    .replace(/&#39;|&#x27;|&apos;/gi, "'")
    .replace(/&quot;|&#34;/gi, '"')
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&gt;|&#62;/gi, ">")
    .replace(/&lt;|&#60;/gi, "<");
}

function parseSrt(srt, duration) {
  const stamp = /^(\d{2}):([0-5]\d):([0-5]\d)[,.](\d{3})$/;
  const seconds = value => {
    const m = stamp.exec(value);
    if (!m) throw new CaptionFailure("timestamp");
    return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
  };
  const cues = [];
  let speechCount = 0;
  let pendingBoundary = null;
  for (const block of srt.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim().split(/\n[ \t]*\n+/)) {
    const [index, line, ...body] = block.split("\n");
    if (!/^\d+$/.test(index.trim()) || !line) throw new CaptionFailure("cue_structure");
    const pair = line.trim().split(/\s+-->\s+/);
    if (pair.length !== 2) throw new CaptionFailure("timing");
    const [start, end] = pair.map(seconds);
    const decoded = decodeEntities(body.join(" ")).replace(/\s+/g, " ").trim();
    if (!decoded) throw new CaptionFailure("empty_text");
    if (start < (cues.at(-1)?.start ?? 0)) throw new CaptionFailure("out_of_order");
    // Rolling captions can overlap the cutoff. Bound both sides of the
    // replay tail by time, regardless of which cue is last in the file.
    if (start >= duration) throw new CaptionFailure("start_outside");
    if (end > duration + REPLAY_TAIL_SECONDS) throw new CaptionFailure("time_range");
    if (end <= start) throw new CaptionFailure("nonpositive_duration");
    if (end - start > 30) throw new CaptionFailure("long_cue");
    if (end > duration + 1 && start < duration - REPLAY_TAIL_SECONDS)
      throw new CaptionFailure("time_range_early_start");
    if (decoded.length > 800) throw new CaptionFailure("long_text");
    const clampedEnd = Math.min(end, duration);
    const hadAmbient = AMBIENT_MARKER.test(decoded);
    AMBIENT_MARKER.lastIndex = 0;
    const parts = decoded.split(BOUNDARY_SPLIT);
    let addedSpeech = false;
    let hadUnknown = false;
    for (let i = 0; i < parts.length; i++) {
      if (i % 2 === 1) {
        const kind = /^>{2,}$/.test(parts[i]) ? "speaker" : "unknown";
        if (kind === "unknown") hadUnknown = true;
        pendingBoundary = pendingBoundary === "unknown" || kind === "unknown" ? "unknown" : "speaker";
        continue;
      }
      const cleaned = parts[i].replace(AMBIENT_MARKER, " ").replace(/\s+/g, " ").trim();
      if (!cleaned) continue;
      const cue = pendingBoundary
        ? { start, end: clampedEnd, text: cleaned, boundary: pendingBoundary }
        : { start, end: clampedEnd, text: cleaned };
      cues.push(cue);
      speechCount++;
      addedSpeech = true;
      pendingBoundary = null;
    }
    if (!addedSpeech) {
      if (!hadAmbient && !hadUnknown) throw new CaptionFailure("empty_text");
      cues.push({ start, end: clampedEnd, text: "", nonSpeech: true });
    }
  }
  // Don't accept an isolated excerpt as if we had checked the whole message.
  if (speechCount < 3 || cues.length < 3 || cues[0].start > 180 || duration - cues.at(-1).end > 180 ||
      cues.some((c, i) => i && c.start - cues[i-1].end > 180)) throw new CaptionFailure("coverage");
  return cues;
}

function formatTimestamp(sec) {
  const total = Math.max(0, Math.floor(sec));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h ? h + ":" + String(m).padStart(2, "0") + ":" + s : m + ":" + s;
}

function captionGroups(track) {
  const lines = [];
  // Pack adjacent speech into short timestamped groups for both prompts.
  // Verification still uses the unchanged, precise cue track.
  let groupStart = -Infinity;
  track.cues.forEach((c, i) => {
    if (c.boundary) {
      lines.push(c.boundary === "speaker" ? "[speaker_change]" : "[unknown_speech]");
    }
    if (c.nonSpeech || !c.text) {
      groupStart = -Infinity;
      return;
    }
    if (!c.boundary && c.start - groupStart < 10 && c.start - track.cues[i - 1].end <= 4) {
      const group = lines.at(-1);
      const joined = group.text + " " + c.text;
      if (joined.length <= 264 && words(joined).length <= 40) {
        group.text = joined;
        return;
      }
    }
    groupStart = c.start;
    lines.push({ i, text: c.text, time: formatTimestamp(c.start) });
  });
  return lines;
}

function words(text) {
  return Array.from(text.matchAll(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu),
    m => ({ key: m[0].toLowerCase().replaceAll("’", "'"), from: m.index, to: m.index + m[0].length }));
}

// Never use a model timestamp to break a tie. Match contiguous words, even across cue boundaries,
// while never bridging across speaker-change or unknown-speech boundaries and never counting
// duplicated rolling-caption text as independent moments.
function verifyMoments(track, draft, verdict) {
  if (!verdict || typeof verdict !== "object" || Array.isArray(verdict)) {
    throw new VerificationFailure("invalid_structure");
  }
  if (verdict.decision === "withhold") throw new VerificationFailure("model_withheld");
  if (!["supported", "revised"].includes(verdict.decision)) {
    throw new VerificationFailure("invalid_decision");
  }
  const { locate, verifyPlacement, excerpt } = captionVerifier(track);
  const strength = locate("strength", verdict.strength?.quote, draft.strength.quote);
  const growth = locate("growth", verdict.growth?.quote, draft.growth.quote);
  const context = locate("context", verdict.contextQuote);
  // Validate the entire claim first. A shorter replay link must never conceal
  // a fabricated tail, a speaker change, overlap or a distant context quote.
  verifyPlacement(strength, growth, context);
  const excerpts = [strength, growth, context].map(excerpt);
  verifyPlacement(...excerpts);
  const publicMoment = ({ seconds, quote }) => ({ seconds, quote });
  return Object.fromEntries(excerpts.map(m => [m.slot, publicMoment(m)]));
}

function captionVerifier(track) {
  let turn = 0;
  let idx = 0;
  let nextSource = 0;
  const tokens = [];
  let prevCue = null;
  let prevCueTokens = [];
  track.cues.forEach((c, cueIndex) => {
    if (c.boundary) {
      turn++;
      prevCue = null;
      prevCueTokens = [];
    }
    if (c.nonSpeech || !c.text) return;
    const cueWords = words(c.text);
    let overlap = 0;
    if (prevCue && c.start < prevCue.end && cueWords.length && prevCueTokens.length) {
      const maxOverlap = Math.min(prevCueTokens.length, cueWords.length);
      for (let k = maxOverlap; k >= 2; k--) {
        let same = true;
        for (let j = 0; j < k; j++) {
          if (prevCueTokens[prevCueTokens.length - k + j].key !== cueWords[j].key) {
            same = false;
            break;
          }
        }
        if (same) {
          overlap = k;
          break;
        }
      }
    }
    const currCueTokens = cueWords.map((w, j) => {
      const sourcePos = j < overlap
        ? prevCueTokens[prevCueTokens.length - overlap + j].sourcePos
        : nextSource++;
      return { ...w, c, cueIndex, turn, idx: idx++, sourcePos };
    });
    tokens.push(...currCueTokens);
    prevCue = c;
    prevCueTokens = currCueTokens;
  });
  const positions = new Map();
  for (const token of tokens) {
    if (!positions.has(token.key)) positions.set(token.key, []);
    positions.get(token.key).push(token.idx);
  }
  function locate(slot, quote, original) {
    if (typeof quote !== "string" || !quote.trim()) {
      throw new VerificationFailure("missing_quote", "slot=" + slot);
    }
    if (quote.length > 264) {
      throw new VerificationFailure("quote_too_long", "slot=" + slot + " len=" + quote.length);
    }
    const keys = words(quote).map(w => w.key);
    const unique = new Set(keys).size;
    if (keys.length < 8 || keys.length > 40 || unique < 4) {
      throw new VerificationFailure("word_count", "slot=" + slot + " words=" + keys.length + " unique=" + unique);
    }
    const matches = (list, i) => keys.every((key, j) => list[i+j]?.key === key);
    if (original) {
      const source = words(original);
      if (!source.some((_, i) => matches(source, i))) {
        throw new VerificationFailure("draft_mismatch", "slot=" + slot + " quote_words=" + keys.length + " draft_words=" + source.length);
      }
    }
    let rawHits = 0;
    const hits = [];
    for (const i of positions.get(keys[0]) || []) {
      if (!matches(tokens, i)) continue;
      rawHits++;
      const span = tokens.slice(i, i + keys.length);
      if (span.at(-1).c.end - span[0].c.start > 45 ||
          span.some((w, j) => j && (
            w.turn !== span[j-1].turn ||
            w.sourcePos <= span[j-1].sourcePos ||
            w.c.start - span[j-1].c.end > 4
          ))) continue;
      hits.push(span);
    }
    if (!hits.length) {
      throw new VerificationFailure(
        rawHits ? "caption_span_rejected" : "caption_not_found",
        "slot=" + slot + " raw_hits=" + rawHits
      );
    }
    if (hits.length > 1) {
      throw new VerificationFailure("caption_ambiguous", "slot=" + slot + " hits=" + hits.length);
    }
    const span = hits[0], first = span[0], last = span.at(-1);
    const cues = [...new Set(span.map(w => w.c))];
    const exact = cues.map(c => c.text.slice(c === first.c ? first.from : 0,
      c === last.c ? last.to : undefined)).join(" ");
    if (exact.length > 264) {
      throw new VerificationFailure("exact_too_long", "slot=" + slot + " len=" + exact.length);
    }
    return {
      slot,
      seconds: Math.floor(first.c.start),
      startTime: first.c.start,
      endTime: last.c.end,
      startIdx: first.idx,
      endIdx: last.idx,
      startSource: first.sourcePos,
      endSource: last.sourcePos,
      firstCue: first.cueIndex,
      lastCue: last.cueIndex,
      quote: exact
    };
  }
  function verifyPlacement(strength, growth, context) {
    const all = [strength, growth, context].sort((a, b) => a.startSource - b.startSource || a.startIdx - b.startIdx);
    for (let i = 1; i < all.length; i++) {
      const prev = all[i - 1], curr = all[i];
      const disjointTokens = curr.startIdx > prev.endIdx && curr.startSource > prev.endSource;
      const separatedInTime = curr.startTime >= prev.endTime;
      const distinctOverlappingCues = curr.firstCue > prev.lastCue && curr.startTime > prev.startTime;
      if (!disjointTokens || (!separatedInTime && !distinctOverlappingCues)) {
        throw new VerificationFailure("overlap", "pair=" + prev.slot[0] + "_" + curr.slot[0]);
      }
    }
    const deltaSec = Math.abs(context.startTime - growth.startTime);
    if (deltaSec > 180) {
      throw new VerificationFailure("context_distance", "delta_sec=" + Math.round(deltaSec));
    }
  }

  function excerpt(moment) {
    const span = tokens.slice(moment.startIdx, moment.endIdx + 1);
    if (span.length <= 20) return moment;
    // Keep negatives and qualifiers with surrounding words. Prefer the
    // original start, then the ending, then interior windows in source order.
    const anchors = span.flatMap(({ key }, i) =>
      /^(?:no|not|never|none|neither|nor|nothing|nobody|nowhere|without|cannot|unless|except|only|but|instead|rather|if|untrue|false|.*n't)$/.test(key) ? [i] : []);
    const last = span.length - 20;
    const starts = [0, last, ...Array.from({ length: last - 1 }, (_, i) => i + 1)];
    for (const start of starts) {
      if (anchors.some(i => start > Math.max(0, i - 2) || start + 20 <= Math.min(span.length - 1, i + 2))) continue;
      const window = span.slice(start, start + 20);
      if (new Set(window.map(w => w.key)).size < 4) continue;
      try {
        // Reuse the same uniqueness and timing checks. Keep the exact
        // caption punctuation, and derive the link from the new first cue.
        const candidate = locate(moment.slot, window.map(w => w.key).join(" "), moment.quote);
        if (candidate.startIdx === window[0].idx && candidate.endIdx === window.at(-1).idx) return candidate;
      } catch (error) {
        if (!(error instanceof VerificationFailure) || error.reason !== "caption_ambiguous") throw error;
      }
    }
    throw new VerificationFailure("word_count", "slot=" + moment.slot + " words=" + span.length);
  }
  return { locate, verifyPlacement, excerpt };
}

// Number only unambiguous passages that can also produce a safe replay excerpt.
// Keep all other text visible for counterexamples. Never parse IDs out of speech.
function passageIndex(track) {
  const { locate, verifyPlacement, excerpt } = captionVerifier(track);
  const offered = new Map();
  const lines = captionGroups(track).map(group => {
    if (typeof group === "string") return group;
    const { i, text, time } = group;
    let id = "-";
    try {
      const full = locate("passage", text);
      if (full.firstCue === i) {
        const short = excerpt(full);
        id = "P" + i;
        offered.set(id, { full, short });
      }
    } catch (error) {
      if (!(error instanceof VerificationFailure)) throw error;
    }
    return "[" + id + "|" + time + "] " + text;
  });
  function resolve(id, slot) {
    if (!offered.has(id)) throw new VerificationFailure("invalid_passage", "slot=" + slot);
    const { quote, seconds } = offered.get(id).full;
    return { quote, seconds };
  }
  function contextIds(strengthId, growthId) {
    const a = offered.get(strengthId), b = offered.get(growthId);
    const eligible = [];
    for (const [id, c] of offered) {
      if (id === strengthId || id === growthId || Math.abs(c.full.startTime - b.full.startTime) > 180) continue;
      try {
        verifyPlacement(a.full, b.full, c.full);
        verifyPlacement(a.short, b.short, c.short);
        eligible.push(id);
      } catch (error) {
        if (!(error instanceof VerificationFailure)) throw error;
      }
    }
    return eligible;
  }
  return { lines, resolve, contextIds, ids: [...offered.keys()], size: offered.size };
}

function formatCaptionTrack(track) {
  return passageIndex(track).lines;
}

module.exports = { captionsConfigured, loadCaptions, parseSrt, formatCaptionTrack, passageIndex, verifyMoments, VerificationFailure };
