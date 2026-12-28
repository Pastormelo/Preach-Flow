import test from "node:test";
import assert from "node:assert/strict";
import handler from "../api/sunday.js";
import captions from "../api/_sundayCaptions.js";
const { sunday, run, youtubeId, validate, discover } = handler.internals;
const env = {
  PREACHFLOW_COACH_USER_ID: "12345678-1234-1234-1234-123456789012",
  SUPABASE_URL: "https://db.invalid", SUPABASE_ANON_KEY: "anon", SUPABASE_SERVICE_ROLE_KEY: "server-only",
  PCO_APP_ID: "pco", PCO_SECRET: "secret", PCO_CHANNEL_ID: "11", PCO_SPEAKER_ID: "21", PCO_SPEAKER_TYPE: "Person",
  YOUTUBE_CLIENT_ID: "yt-client", YOUTUBE_CLIENT_SECRET: "yt-secret", YOUTUBE_REFRESH_TOKEN: "yt-refresh",
  YOUTUBE_CHANNEL_ID: "UC0123456789012345678901",
  SUNDAY_COACH_ENABLED: "true", CRON_SECRET: "scheduled", GEMINI_API_KEY: "video", SERMON_VIDEO_MODEL: "fixture"
};
const now = Date.now();
const ep = { type: "Episode", id: "120", attributes: {
  published_to_library_at: new Date(now - 30000).toISOString(), title: "Sunday | Speaker",
  library_video_url: "https://youtu.be/ABCDE_12345?feature=shared", description: "do not transmit"
} };
const report = { usable: true, skill: "Conclusion", exercise: "Rehearse the ending.", question: "What will they remember?",
  strength: { seconds: 90, quote: "When the sun sets tonight the door will still be open.", feedback: "Clear focus." },
  growth: { seconds: 870, quote: "Where will this promise take you on Monday morning?", feedback: "Connect the ideas." } };
const contextQuote = "Take a meal to the neighbor across the street";
const verdict = {decision: "revised", contextQuote, exercise: report.exercise, question: report.question,
  strength: { quote: report.strength.quote, feedback: "Checked strength." },
  growth: { quote: report.growth.quote, feedback: "You did give an example. Name the cost." }};
const srt = [
  "1\n00:00:00,000 --> 00:00:03,500\nBefore we start, here is the reading.",
  "2\n00:00:20,920 --> 00:00:23,000\nWhen the sun sets tonight",
  "3\n00:00:23,000 --> 00:00:25,000\nthe door will still be open.",
  "4\n00:01:10,000 --> 00:01:14,000\n" + report.growth.quote,
  "5\n00:02:01,000 --> 00:02:05,000\n" + contextQuote,
  "6\n00:02:10,000 --> 00:02:13,000\nThis last phrase stays out of storage."
].join("\r\n\r\n");
const channel = {channelId:env.YOUTUBE_CHANNEL_ID, liveBroadcastContent:"none"};
const track = { videoId:"ABCDE_12345", isDraft:false, status:"serving", language:"en-US", trackKind:"ASR" };
const json = o => new Response(JSON.stringify(o));
function fixture(t, { episodes = [ep], type = "Person", speakers = 1, result = report, user = "other", checked = verdict, captions = srt,
  contextErrors = [], videoErrors = [],
  video = channel, privacy = "public", tracks = [{id:"auto",snippet:track}] } = {}) {
  const state = { rows: [], analyses: 0, checks: 0, calls: [] };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const u = new URL(url);
    state.calls.push(u.pathname);
    if (u.hostname === "api.planningcenteronline.com") {
      if (u.pathname.endsWith("/episodes")) {
        assert.equal(u.searchParams.get("filter"), "published_to_library");
        assert.ok(u.pathname.endsWith("/channels/11/episodes"));
        return json({data: episodes});
      }
      assert.ok(u.pathname.endsWith("/speakerships"));
      const id = u.pathname.includes("/120/") ? "21" : "22";
      return json({ data: Array(speakers).fill({ relationships: { speaker: { data: {type: "Speaker", id} } } }),
        included: [{type: "Speaker", id, attributes: {speaker_type:type}}] });
    }
    if (u.hostname === "oauth2.googleapis.com") {
      assert.equal(options.body.get("refresh_token"),"yt-refresh");
      assert.equal(options.redirect,"error");
      return json({access_token:"yt-access"});
    }
    if (u.hostname === "youtube.googleapis.com") {
      assert.equal(options.headers.Authorization,"Bearer yt-access");
      assert.equal(options.redirect, "error");
      if (u.pathname.endsWith("/videos")) {
        assert.equal(u.searchParams.get("id"), "ABCDE_12345");
        return json({items:[{id:"ABCDE_12345",snippet:video, status:{privacyStatus:privacy},contentDetails:{duration:"PT2M14S"}}]});
      }
      if (u.pathname.endsWith("/captions")) {
        assert.equal(u.searchParams.get("videoId"), "ABCDE_12345");
        return json({items:tracks});
      }
      assert.equal(u.searchParams.get("tfmt"),"srt");
      return typeof captions === "function" ? captions() : new Response(captions);
    }
    if (u.hostname === "generativelanguage.googleapis.com") {
      assert.ok(!/yt-refresh|yt-secret|yt-access|server-only|do not transmit|Sunday \| Speaker/.test(options.body));
      const payload = JSON.parse(options.body);
      if (!payload.contents[0].parts[0].fileData) {
        state.checks++;
        if (contextErrors.length) return contextErrors.shift();
        assert.ok(options.body.includes("This last phrase"));
        assert.ok(!options.body.includes('"seconds"'));
        assert.deepEqual(payload.generationConfig.responseJsonSchema.required, ["decision"]);
        return json({candidates:[{finishReason:"STOP",content:{parts:[{text:JSON.stringify(checked)}]}}]});
      }
      state.analyses++;
      if (videoErrors.length) return videoErrors.shift();
      assert.ok(!/do not transmit|server-only|Sunday \| Speaker/.test(options.body));
      const {contents, generationConfig} = JSON.parse(options.body);
      const [video] = contents[0].parts;
      assert.equal(generationConfig.mediaResolution,"MEDIA_RESOLUTION_LOW");
      assert.equal(generationConfig.responseMimeType,"application/json");
      const schema = generationConfig.responseJsonSchema;
      assert.deepEqual(schema.required,["usable"]);
      assert.ok(schema.properties.skill.enum.includes("Conclusion"));
      assert.deepEqual(schema.properties.strength.required,["seconds","quote","feedback"]);
      assert.equal(video.fileData.fileUri, "https://www.youtube.com/watch?v=ABCDE_12345");
      return json({candidates:[{finishReason:"STOP",content:{parts:[{text: JSON.stringify(result)}]}}]});
    }
    assert.equal(u.hostname, "db.invalid");
    if (u.pathname === "/auth/v1/user") {
      assert.equal(options.headers.Authorization, "Bearer session");
      return json({id:user});
    }
    assert.equal(u.pathname,"/rest/v1/preach_flow_sunday_reports");
    assert.equal(options.headers.apikey, "server-only");
    if (options.method === "POST") {
      const row = JSON.parse(options.body);
      if (state.rows.some(x => x.episode_id === row.episode_id || x.video_id === row.video_id)) return json([]);
      state.rows.push(row);
      return json([row]);
    }
    assert.equal(u.searchParams.get("owner_id"), "eq." + env.PREACHFLOW_COACH_USER_ID);
    const matches = state.rows.filter(row => [...u.searchParams].every(([k,v]) => {
      const value = k.split(/->>?/).reduce((part, name) => part?.[name], row);
      if (v === "is.null") return value === undefined;
      if (v === "not.is.null") return value !== undefined;
      return !v.startsWith("eq.") || v === "eq." + value;
    }));
    if (options.method === "PATCH") matches.forEach(row => Object.assign(row,JSON.parse(options.body)));
    return json(matches);
  });
  return state;
}

async function call(headers, config = env) {
  const res = { setHeader(k,v){assert.equal(v,"private, no-store");}, status(code){this.code=code;return this;}, json(data){this.data=data;} };
  await sunday({method:"GET",headers},res,config);
  return res;
}

test("accept only canonicalizable YouTube media URLs", () => {
  for (const path of ["watch?v=ABCDE_12345","live/ABCDE_12345","embed/ABCDE_12345"]) {
    assert.equal(youtubeId("https://www.youtube.com/"+path),"ABCDE_12345");
  }
  for (const origin of ["http://youtube.com","https://youtube.com.bad.invalid","https://user@youtube.com","https://localhost"]) {
    assert.equal(youtubeId(origin+"/watch?v=ABCDE_12345"),undefined);
  }
  assert.equal(youtubeId("https://youtu.be/too_short"),undefined);
});
test("disabled and unauthorized calls cannot trigger discovery or a billable review", async t => {
  const s = fixture(t);
  assert.deepEqual((await call({},{})).data,{reports:[]});
  assert.equal((await call({})).code,401);
  assert.equal((await call({authorization:"Bearer wrong"})).code,401);
  assert.equal((await call({authorization:"Bearer scheduleX"})).code,401);
  assert.equal(s.calls.length,0);
  assert.deepEqual((await call({"x-preachflow-auth":"session","user_id":env.PREACHFLOW_COACH_USER_ID})).data,{reports:[]});
  assert.deepEqual(s.calls,["/auth/v1/user"]);
});
test("dry run skips an identical title with a different speaker and sends nothing to AI or storage", async t => {
  const s = fixture(t,{ episodes: [{...ep,id:"121"}, ep] });
  assert.equal((await call({authorization:"Bearer scheduled"})).data.result,"matched");
  assert.equal(s.calls.length,3);
  assert.equal(s.analyses,0);
  assert.equal(s.rows.length,0);
});
for (const opts of [{speakers:0},{speakers:2},{type:"Guest"}]) {
  test("skip ambiguous or mismatched speakers " + JSON.stringify(opts), async t => {
    fixture(t,opts);
    assert.equal(await discover(env,now),undefined);
  });
}
test("skip stale, future and missing library URLs, even with a live URL",async t=>{
  fixture(t,{episodes:[{published_to_library_at:new Date(now+1)}, {published_to_library_at:new Date(now-8*86400000)},
    {library_video_url:"",video_url:ep.attributes.library_video_url}].map(a=>({...ep,attributes:{...ep.attributes,...a}}))});
  assert.equal(await discover(env,now),undefined);
});
test("overlapping runs produce one private review without copying the manuscript", async t=>{
  const s = fixture(t,{user:env.PREACHFLOW_COACH_USER_ID});
  const results = await Promise.all([run(env,now),run(env,now)]);
  assert.deepEqual(results.sort(),["ready","skipped"]);
  assert.equal(await run(env,now+1000),"skipped");
  assert.equal(s.analyses,1);
  assert.equal(s.checks,1);
  const saved = s.rows[0].report;
  assert.equal(saved.strength.seconds,20);
  assert.equal(saved.growth.seconds,70);
  assert.equal(saved.evidence.context.seconds,121);
  assert.equal(saved.growth.feedback,verdict.growth.feedback);
  assert.ok(!JSON.stringify(saved).includes("This last phrase"));
  saved.pilotReview = {original:{raw:"private draft"}};
  assert.equal(s.rows[0].lease_id,null);
  const read = await call({"x-preachflow-auth":"session"});
  assert.equal(read.data.reports[0].report.exercise,report.exercise);
  assert.ok(!JSON.stringify(read.data).includes("private draft"));
});
test("unavailable video never becomes coaching, retries are delayed and bounded",async t=>{
  const s=fixture(t,{result:{usable:false}});
  assert.equal(await run(env,now),"waiting");
  assert.equal(await run(env,now+1),"skipped");
  for (const d of [1,2]) assert.equal(await run(env,now+d*86400000),"waiting");
  assert.equal(await run(env,now+3*86400000),"skipped");
  assert.equal(s.analyses,3);
  assert.equal(s.rows[0].report,undefined);
});
test("reject missing evidence, invented categories and invalid timestamps",()=>{
  for (const change of [{skill:"Popularity"},{strength:{...report.strength,seconds:-1}},
    {strength:report.growth},{exercise:""},{growth:{...report.growth,quote:" "}}]) {
    assert.throws(()=>validate({...report,...change}));
  }
});

test("minor response drift keeps the complete quote and needs no second analysis", async t => {
  const quote = report.strength.quote + " " + "a".repeat(221 - report.strength.quote.length - 1);
  const s = fixture(t, {result: {...report, strength: { ...report.strength, quote: "  " + quote + " ",
    feedback: "b".repeat(555) }, question: " ".repeat(300) + "Why?" }});
  assert.equal(await run(env,now),"ready");
  assert.equal(s.rows[0].report.strength.quote, report.strength.quote.slice(0,-1));
  assert.equal(s.rows[0].report.question, verdict.question);
  assert.equal(await run(env,now+86400000),"skipped");
  assert.equal(s.analyses,1);
});

test("missing objects and excessive output are controlled validation failures", () => {
  for (const bad of [null,{usable:true},{...report,strength:null},{...report,growth:undefined},
    {...report, question:"q".repeat(10000)}]) {
    assert.throws(()=>validate(bad), error => error instanceof Error && !(error instanceof TypeError));
  }
});

test("diagnostics log the failing stage and code without private data", async t => {
  const logs = [];
  t.mock.method(console,"error",(...args)=>logs.push(args));
  t.mock.method(globalThis,"fetch",async()=>new Response("secret sermon title",{status:403}));
  assert.equal((await call({authorization:"Bearer scheduled"})).code,503);
  assert.deepEqual(logs,[["[sunday]","publishing",403],["[sunday]","handler","unavailable"]]);
});

test("analysis requires caption access even when video access is configured",async t=>{
  const s=fixture(t);
  const res=await call({authorization:"Bearer scheduled"},{...env,SUNDAY_COACH_ANALYZE:"true",YOUTUBE_REFRESH_TOKEN:""});
  assert.equal(res.code,503);
  assert.equal(s.calls.length,0);
});

test("prefer a serving English standard track over ASR", async t=>{
  const s=fixture(t,{tracks:[{id:"auto",snippet:track},{id:"manual",snippet:{...track,trackKind:"standard"}}]});
  assert.equal(await run(env,now),"ready");
  assert.ok(s.calls.includes("/youtube/v3/captions/manual"));
  assert.equal(s.rows[0].report.evidence.kind,"standard");
});

for (const [name, options] of Object.entries({
  private:{privacy:"private"}, unlisted:{privacy:"unlisted"}, live:{video:{...channel,liveBroadcastContent:"live"}},
  channel:{video:{...channel,channelId:"other"}}, absent:{tracks:[]},
  draft:{tracks:[{id:"draft",snippet:{...track,isDraft:true}}]},
  mismatched:{tracks:[{id:"wrong",snippet:{...track,videoId:"OTHER_12345"}}]},
  badTime:{captions:srt.replace("00:02:13","00:12:13")}, invalid:{captions:"Bad captions"}
})) {
  test("no AI call for unavailable captions or ineligible video: "+name,async t=>{
    const s=fixture(t,options);
    assert.equal(await run(env,now),"waiting");
    assert.equal(s.analyses+s.checks,0);
    assert.equal(s.rows[0].report,undefined);
  });
}

for (const [name, options] of Object.entries({
  withheld:{checked:{decision:"withhold"}},
  missingContext:{checked:{...verdict,contextQuote:"This context sentence never appears in the recording"}},
  reused:{checked:{...verdict,contextQuote:report.growth.quote}},
  wrongAnchor:{checked:{...verdict,strength:verdict.growth}},
  invented:{captions:srt.replace("sun sets","morning arrives")},
  repeated:{captions:srt.replace("Before we start, here is the reading.",report.growth.quote)},
  gap:{captions:srt.replace("00:00:23,000 --> 00:00:25","00:00:30,000 --> 00:00:34")},
  short:{checked:{...verdict,growth:{...verdict.growth,quote:"Monday morning"}}}
})) {
  test("unreliable review never reaches the report: "+name, async t=>{
    const s=fixture(t,options);
    assert.equal(await run(env,now),"waiting");
    assert.equal(s.analyses,1);
    assert.equal(s.checks,1);
    assert.equal(s.rows[0].report,undefined);
    assert.equal(s.rows[0].lease_id,null);
    assert.equal(await run(env,now+1000),"skipped");
  });
}

test("matches across cue boundaries and recovers both pilot time offsets without guessing", async () => {
  const { parseSrt, verifyMoments } = captions;
  const entries = Array.from({length:22},(_,i)=>[i*100,"A different part of the talk."]);
  entries.push([1093,"When the sun sets tonight"],[1096,"the door will still be open."],
    [1948,report.growth.quote],[2056,contextQuote]);
  const stamp = t => new Date(t*1000).toISOString().slice(11,23).replace(".",",");
  const text = entries.sort(([a],[b])=>a-b).map(([at,words],i)=>
    [i+1,stamp(at)+" --> "+stamp(at+2),words].join("\n")).join("\n\n");
  const transcript = {cues:parseSrt(text,2105)};
  const firstPass = {strength:{...report.strength, seconds:1814,quote:report.strength.quote+" An extra word."},
    growth:{...report.growth,seconds:2333}};
  assert.throws(()=>verifyMoments(transcript,firstPass,{...verdict,strength:firstPass.strength}));
  const matched = verifyMoments(transcript,firstPass,verdict);
  assert.deepEqual([matched.strength.seconds,matched.growth.seconds,matched.context.seconds],[1093,1948,2056]);
  assert.throws(()=>verifyMoments(transcript,firstPass,{...verdict,contextQuote:report.strength.quote}));
});

test("no rejected video draft is returned when the independent check fails",async t=>{
  const s=fixture(t,{checked:null,user:env.PREACHFLOW_COACH_USER_ID});
  assert.equal(await run(env,now),"waiting");
  const {data}=await call({"x-preachflow-auth":"session"});
  assert.equal(data.reports[0].report,undefined);
  assert.equal(JSON.stringify(data).includes(report.strength.quote),false);
  assert.equal(s.checks,1);
});

const single = { ...env, SUNDAY_COACH_RECHECK: "120:ABCDE_12345" };
const cron = { authorization: "Bearer scheduled" };
const old = { ...ep, attributes: { ...ep.attributes, published_to_library_at: new Date(now - 14*86400000).toISOString() } };
const legacyRow = () => ({ owner_id: env.PREACHFLOW_COACH_USER_ID, episode_id: ep.id,
  video_id: "ABCDE_12345", attempts: 3, status: "ready", report: { ...report, pilotReview: { raw: "private" } } });

test("one explicit recheck wins, preserves the original and serves only verified feedback", async t => {
  const s = fixture(t, { episodes: [{...ep,id:"121",attributes:{...ep.attributes,library_video_url:"https://youtu.be/12345678901"}},old],
    user:env.PREACHFLOW_COACH_USER_ID });
  s.rows.push(legacyRow());
  const results = await Promise.all([call(cron,single),call(cron,single)]);
  assert.deepEqual(results.map(r=>r.data.result).sort(),["ready","skipped"]);
  assert.equal((await call(cron,single)).data.result,"skipped");
  assert.equal(s.checks,1);
  assert.equal(s.analyses,1);
  assert.equal(s.rows.length,1);
  assert.ok(!s.calls.some(p=>p.includes("/121/")));
  const original = structuredClone(s.rows[0]);
  delete original.report.captionRecheck;
  assert.deepEqual(original,legacyRow());
  const {data} = await call({"x-preachflow-auth":"session"});
  assert.equal(data.reports[0].report.growth.seconds,70);
  assert.equal(data.reports[0].report.evidence.context.seconds,121);
  assert.doesNotMatch(JSON.stringify(data),/private|captionRecheck|pilotReview|last phrase/);
});
test("recheck cannot run anonymously, with weekly analysis enabled, or on malformed targets",async t=>{
  const s=fixture(t);
  assert.equal((await call({},single)).code,401);
  assert.equal((await call({authorization:"Bearer other"},single)).code,401);
  assert.equal((await call(cron,{...single,SUNDAY_COACH_ANALYZE:"true"})).code,503);
  for (const bad of ["true","120","120:short","*:ABCDE_12345"]) {
    assert.equal((await call(cron,{...env,SUNDAY_COACH_RECHECK:bad})).code,503);
  }
  assert.equal(s.calls.length,0);
});
test("recheck needs an existing unchecked report with matching owner, episode and video",async t=>{
  const s=fixture(t,{episodes:[old]});
  for (const patch of [{owner_id:"other"},{episode_id:"121"},{video_id:"12345678901"},{status:"processing"},
    {report:{evidence:{version:1}}},{report:{captionRecheck:{status:"processing"}}}]) {
    s.rows[0]={...legacyRow(),...patch};
    assert.equal((await call(cron,single)).data.result,"skipped");
  }
  assert.ok(s.calls.every(p=>p.endsWith("sunday_reports")));
});
for (const [reason,options] of Object.entries({
  episode: {episodes:[{...ep,id:"121"}]},
  video: {episodes:[{...old,attributes:{...old.attributes,library_video_url:"https://youtu.be/12345678901"}}]},
  speakers: {speakers:2}, type: {type:"Guest"}
})) {
  test("recheck refuses a mismatch: "+reason,async t=>{
    const s=fixture(t,options);
    s.rows.push(legacyRow());
    assert.equal((await call(cron,single)).data.result,"no_match");
    assert.deepEqual(s.rows,[legacyRow()]);
    assert.ok(!s.calls.includes("/token"));
  });
}
for (const [reason,options] of Object.entries({private:{privacy:"private"},missing:{tracks:[]},unsupported:{checked:null}})) {
  test("recheck retains prior feedback and stops after failure: "+reason,async t=>{
    const s=fixture(t,{episodes:[old],user:env.PREACHFLOW_COACH_USER_ID,...options});
    s.rows.push(legacyRow());
    assert.equal((await call(cron,single)).data.result,"withheld");
    assert.equal((await call(cron,single)).data.result,"skipped");
    assert.equal(s.analyses,reason==="unsupported"?1:0);
    const {data}=await call({"x-preachflow-auth":"session"});
    assert.equal(data.reports[0].report.growth.seconds,report.growth.seconds);
    assert.doesNotMatch(JSON.stringify(data),/captionRecheck|pilotReview/);
    assert.equal(s.rows[0].report.captionRecheck.checked,null);
  });
}

test("the recheck downloads a lowercase asr track and preserves the ASR evidence label", async t => {
  const snippet = { ...track, trackKind: "asr", language: "en", audioTrackType: "unknown" };
  const s = fixture(t, { episodes: [old], tracks: [{ id: "automatic", snippet }] });
  s.rows.push(legacyRow());
  assert.equal((await call(cron, single)).data.result, "ready");
  assert.ok(s.calls.includes("/youtube/v3/captions/automatic"));
  assert.equal(s.rows[0].report.captionRecheck.checked.evidence.kind, "ASR");
  assert.equal(s.analyses, 1);
  assert.equal(s.checks, 1);
});

test("an unsupported caption kind stays ineligible", async t => {
  const s = fixture(t, { tracks: [{ id: "forced", snippet: { ...track, trackKind: "forced" } }] });
  assert.equal(await run(env, now), "waiting");
  assert.equal(s.analyses + s.checks, 0);
  assert.ok(!s.calls.includes("/youtube/v3/captions/forced"));
});

function denied(reason) {
  const body = JSON.stringify({error:{message:"private",errors:[{reason}]}});
  return () => new Response(body, {status:403, headers:{"content-length":String(body.length),"content-type":"application/json"}});
}
for (const [diagnostic, body] of [
  ["download 403 quota", denied("quotaExceeded")],
  ["download 403 forbidden", denied("forbidden")],
  ["download 403 http", denied("private error with yt-secret")],
  ["download 500 http", () => new Response("private response", {status:500})],
  ["download 0 transport", () => { throw Error("private URL and yt-secret"); }],
  ["download 0 timeout", () => { throw new DOMException("private URL", "TimeoutError"); }],
  ["download 200 size", () => new Response(srt, {headers:{"content-length":"1500001"}})],
  ["validate 200 cue_structure", "private response"],
  ["validate 200 empty_text", srt.replace("When the sun sets tonight","<i></i>")],
  ["validate 200 time_range", srt.replace("00:02:13","00:12:13")],
  ["validate 200 coverage", srt.split("\r\n\r\n")[0]],
  ["tracks 200 no_track", null]
]) {
  test("caption diagnostic is private and specific: " + diagnostic, async t => {
    const logs = [];
    t.mock.method(console, "error", (...args) => logs.push(args.join(" ")));
    const s = fixture(t, { episodes:[old], captions:body, ...(body === null ? {tracks:[]} : {}) });
    s.rows.push(legacyRow());
    const {data} = await call(cron, single);
    assert.deepEqual(data, {result:"withheld"});
    assert.equal(s.analyses + s.checks, 0);
    assert.deepEqual(logs, ["[sunday] caption_failure " + diagnostic, "[sunday] captions review_unavailable"]);
    const { captionRecheck, ...original } = s.rows[0].report;
    assert.deepEqual(original, legacyRow().report);
    assert.deepEqual(Object.keys(captionRecheck).sort(), ["checked", "id", "status"]);
    assert.equal(captionRecheck.checked, null);
    assert.equal((await call(cron, single)).data.result, "skipped");
  });
}

test("clip a short final overrun on a 52:05 replay without shifting any starts", () => {
  const stamp = t => new Date(t * 1000).toISOString().slice(11, 23).replace(".", ",");
  const blocks = Array.from({length:27}, (_, i) =>
    [i+1, stamp(i*120)+" --> "+stamp(i*120+4), "Earlier sentence."].join("\n"));
  const replay = end => [...blocks, "28\n00:52:04,120 --> " + end + "\nClosing words."].join("\r\n\r\n");
  const baseline = captions.parseSrt(replay("00:52:05,000"), 3125);
  for (const end of ["00:52:05,500", "00:52:07,000", "00:52:15,000"]) {
    const cues = captions.parseSrt(replay(end), 3125);
    assert.deepEqual(cues, baseline);
    assert.deepEqual(cues.at(-1), {start:3124.12, end:3125, text:"Closing words."});
  }
  assert.throws(() => captions.parseSrt(replay("00:52:15,001"), 3125), /time_range/);
});

test("end tolerance never admits a cue starting outside the recording or an invalid original span", () => {
  for (const timing of ["00:02:14,000 --> 00:02:15,000", "00:02:15,000 --> 00:02:17,000",
    "00:02:12,000 --> 00:02:11,000", "00:02:11,000 --> 00:02:11,000"]) {
    assert.throws(() => captions.parseSrt(srt.replace("00:02:10,000 --> 00:02:13,000", timing), 134),
      /start_outside|nonpositive_duration/);
  }
  assert.throws(() => captions.parseSrt(srt.replace("00:02:05,000", "00:02:16,000"), 134), /time_range/);
  const long = srt.replace("00:02:01,000 --> 00:02:05,000", "00:01:30,000 --> 00:01:33,000")
    .replace("00:02:10,000 --> 00:02:13,000", "00:01:45,000 --> 00:02:16,000");
  assert.throws(() => captions.parseSrt(long, 134), /long_cue/);
});

test("a final ASR overrun still requires both reviews and preserves the one-shot lock", async t => {
  const s = fixture(t, { episodes:[old], captions:srt.replace("00:02:13,000", "00:02:18,000"),
    tracks:[{id:"automatic", snippet:{...track,trackKind:"asr"}}] });
  s.rows.push(legacyRow());
  assert.equal((await call(cron, single)).data.result, "ready");
  assert.equal((await call(cron, single)).data.result, "skipped");
  assert.equal(s.analyses, 1);
  assert.equal(s.checks, 1);
  const {captionRecheck, ...original} = s.rows[0].report;
  assert.deepEqual(original, legacyRow().report);
  assert.equal(captionRecheck.checked.evidence.kind, "ASR");
  assert.equal(captionRecheck.checked.growth.seconds, 70);
});

test("clip overlapping rolling captions in the last ten seconds, preserving every start and word", () => {
  const replay = srt.replace("00:02:10,000 --> 00:02:13,000", "00:02:09,000 --> 00:02:16,500")
    + "\n\n7\n00:02:13,000 --> 00:02:19,000\nFinal words.";
  const cues = captions.parseSrt(replay, 134);
  assert.deepEqual(cues.slice(-2), [
    {start:129, end:134, text:"This last phrase stays out of storage."},
    {start:133, end:134, text:"Final words."}
  ]);
  assert.throws(() => captions.parseSrt(replay.replace("00:02:16,500", "00:02:24,001"), 134), /time_range/);
  assert.throws(() => captions.parseSrt(replay.replace("00:02:09,000", "00:02:03,999"), 134), /time_range/);
  assert.throws(() => captions.parseSrt(replay.replace("00:02:13,000", "00:02:08,000"), 134), /out_of_order/);
});

function retryFixture(t, options) {
  let clock = now;
  const waits = [], logs = [];
  t.mock.method(Date, "now", () => clock);
  t.mock.method(Math, "random", () => 0);
  t.mock.method(globalThis, "setTimeout", (resolve, ms) => {
    waits.push(ms);
    clock += ms;
    queueMicrotask(resolve);
  });
  for (const key of ["error", "info"]) t.mock.method(console, key, (...args) => logs.push(args.join(" ")));
  const s = fixture(t, {episodes:[old], ...options});
  s.rows.push(legacyRow());
  return {s, waits, logs};
}
function unavailable(status = 429, after, details = []) {
  return new Response(JSON.stringify({error:{message:"private provider text yt-secret", details}}),
    {status, headers:after == null ? {} : {"retry-after":after}});
}

test("Gemini verification backs off in place without rerunning the video or reading captions twice", async t => {
  const {s, waits, logs} = retryFixture(t, {contextErrors:[unavailable(), unavailable(503), unavailable()]});
  assert.equal((await call(cron, single)).data.result, "ready");
  assert.deepEqual(waits, [10000,20000,40000]);
  assert.deepEqual([s.analyses,s.checks], [1,4]);
  assert.equal(s.calls.filter(p => p === "/youtube/v3/captions/auto").length, 1);
  assert.equal((await call(cron,single)).data.result, "skipped");
  assert.equal(s.rows[0].report.captionRecheck.checked.evidence.kind, "ASR");
  assert.doesNotMatch(logs.join(" "), /private|yt-secret|ABCDE_12345|last phrase/);
});

test("video and context retries honor provider minimums and never redo a completed stage", async t => {
  const hint = {"@type":"type.googleapis.com/google.rpc.RetryInfo", retryDelay:"31.5s"};
  const {s, waits} = retryFixture(t, {videoErrors:[unavailable(429,"12")],
    contextErrors:[unavailable(429,"20",[hint])]});
  assert.equal((await call(cron,single)).data.result, "ready");
  assert.deepEqual(waits,[12000,31500]);
  assert.deepEqual([s.analyses,s.checks],[2,2]);
});
test("HTTP date is respected even when a retry exceeds the usual context request timeout", async t => {
  const next = new Date(now + 55000).toUTCString();
  const {waits} = retryFixture(t, {contextErrors:[unavailable(429,next)]});
  assert.equal((await call(cron,single)).data.result, "ready");
  assert.deepEqual(waits,[Date.parse(next) - now]);
});

for (const [name, failures, expected] of [
  ["forbidden", [unavailable(403)], []],
  ["daily quota", [unavailable(429, null, [{"@type":"type.googleapis.com/google.rpc.QuotaFailure",
    violations:[{quotaId:"GenerateRequestsPerDayPerProjectPerModel"}]}])], []],
  ["deadline", [unavailable(429,"160")], []],
  ["spent budget", [unavailable(429,"80"), unavailable(429,"90")], [80000]],
  ["retry limit", Array.from({length:4}, () => unavailable()), [10000,20000,40000]]
]) {
  test("stop safely on " + name + " and keep unverified drafts private", async t => {
    const {s, waits, logs} = retryFixture(t, {contextErrors:failures});
    assert.equal((await call(cron,single)).data.result, "withheld");
    assert.deepEqual(waits,expected);
    assert.deepEqual([s.analyses,s.checks],[1,1+expected.length]);
    const {captionRecheck,...original} = s.rows[0].report;
    assert.equal(captionRecheck.checked, null);
    assert.deepEqual(original, legacyRow().report);
    assert.doesNotMatch(logs.join(" "), /private|yt-secret|ABCDE_12345|last phrase/);
    assert.equal((await call(cron,single)).data.result, "skipped");
  });
}

test("do not replay a successful response containing malformed JSON", async t => {
  const {s, waits} = retryFixture(t, {contextErrors:[new Response("invalid JSON")]});
  assert.equal((await call(cron,single)).data.result, "withheld");
  assert.deepEqual([s.analyses,s.checks], [1,1]);
  assert.deepEqual(waits, []);
});
test("the retry policy never retries Planning Center", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => unavailable());
  t.mock.method(console, "error", () => {});
  assert.equal((await call(cron,single)).code,503);
  assert.equal(fetch.mock.callCount(),1);
});
