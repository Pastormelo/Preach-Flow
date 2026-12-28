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
const videoPick = { ...report, strength: { passageId: "P1", feedback: report.strength.feedback },
  growth: { passageId: "P3", feedback: report.growth.feedback } };
const checkedPick = { decision: "revised", contextPassageId: "P4", exercise: report.exercise, question: report.question,
  strength: { passageId: "P1", feedback: verdict.strength.feedback },
  growth: { passageId: "P3", feedback: verdict.growth.feedback } };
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
function fixture(t, { episodes = [ep], type = "Person", speakers = 1, result = videoPick, user = "other", checked = checkedPick, captions = srt,
  contextErrors = [], videoErrors = [], mockTime = true, duration = "PT2M14S",
  video = channel, privacy = "public", tracks = [{id:"auto",snippet:track}] } = {}) {
  if (mockTime) {
    let time = now;
    t.mock.method(Date, "now", () => time);
    t.mock.method(globalThis, "setTimeout", (resolve, ms) => {
      time += ms;
      queueMicrotask(resolve);
    });
  }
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
        return json({items:[{id:"ABCDE_12345",snippet:video, status:{privacyStatus:privacy},contentDetails:{duration}}]});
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
      assert.deepEqual(schema.properties.strength.required,["passageId","feedback"]);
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
      if (v.startsWith("lte.")) return value != null && value <= v.slice(4);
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
  const s = fixture(t, {result: {...videoPick, strength: { ...videoPick.strength, seconds: 900, quote: "  " + quote + " ",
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
  missingContext:{checked:{...checkedPick,contextPassageId:"P999"}},
  reused:{checked:{...checkedPick,contextPassageId:"P3"}},
  wrongAnchor:{checked:{...checkedPick,strength:checkedPick.growth}},
  invented:{result:{...videoPick,strength:{...videoPick.strength,passageId:"P999"}}},
  repeated:{captions:srt.replace("Before we start, here is the reading.",report.growth.quote)},
  gap:{captions:srt.replace("00:00:23,000 --> 00:00:25","00:00:30,000 --> 00:00:34")},
  short:{checked:{...checkedPick,contextPassageId:"P0"}}
})) {
  test("unreliable review never reaches the report: "+name, async t=>{
    const s=fixture(t,options);
    assert.equal(await run(env,now),"waiting");
    const preflight = ["repeated","gap"].includes(name);
    assert.equal(s.analyses,preflight ? 0 : 1);
    assert.equal(s.checks,preflight || name === "invented" ? 0 : 1);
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
  assert.equal(original.video_checkpoint, null);
  delete original.video_checkpoint;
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
  const s = fixture(t, {episodes:[old], mockTime:false, ...options});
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
  assert.deepEqual(waits, [65000,10000,20000,40000]);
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
  assert.deepEqual(waits,[12000,65000,31500]);
  assert.deepEqual([s.analyses,s.checks],[2,2]);
});
test("HTTP date is respected even when a retry exceeds the usual context request timeout", async t => {
  const next = new Date(now + 120000).toUTCString();
  const {waits} = retryFixture(t, {contextErrors:[unavailable(429,next)]});
  assert.equal((await call(cron,single)).data.result, "ready");
  assert.deepEqual(waits,[65000, Date.parse(next) - now - 65000]);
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
    assert.deepEqual(waits,[65000,...expected]);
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
  assert.deepEqual(waits, [65000]);
});
test("the retry policy never retries Planning Center", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => unavailable());
  t.mock.method(console, "error", () => {});
  assert.equal((await call(cron,single)).code,503);
  assert.equal(fetch.mock.callCount(),1);
});

// ---- Regression tests: Sunday Coach verification pipeline improvements ----

function buildTimedSrt(entries) {
  const fmt = sec => {
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = Math.floor(sec % 60);
    const ms = Math.round((sec - Math.floor(sec)) * 1000);
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
  };
  return entries.map(([a, b, text], i) => `${i + 1}\n${fmt(a)} --> ${fmt(b)}\n${text}`).join("\r\n\r\n");
}

test("both initial video assessment and independent context review receive indexed timestamped captions while preserving video analysis", async t => {
  const bodies = { video: null, context: null };
  const logs = [];
  for (const key of ["info", "error"]) t.mock.method(console, key, (...args) => logs.push(args.join(" ")));
  const s = fixture(t, { user: env.PREACHFLOW_COACH_USER_ID });
  const baseFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (new URL(url).hostname === "generativelanguage.googleapis.com") {
      const parsed = JSON.parse(options.body);
      if (parsed.contents[0].parts[0].fileData) bodies.video = parsed;
      else bodies.context = parsed;
    }
    return baseFetch(url, options);
  });

  assert.equal(await run(env, now), "ready");
  assert.ok(bodies.video && bodies.context);

  // Stage 1 preserves video fileData + MEDIA_RESOLUTION_LOW AND includes indexed timestamped captions.
  assert.equal(bodies.video.contents[0].parts[0].fileData.fileUri, "https://www.youtube.com/watch?v=ABCDE_12345");
  assert.equal(bodies.video.generationConfig.mediaResolution, "MEDIA_RESOLUTION_LOW");
  assert.match(bodies.video.contents[0].parts[1].text, /spoken delivery/i);
  assert.match(bodies.video.contents[0].parts[1].text, /directly from the supplied caption track/i);
  const videoCaptions = JSON.parse(bodies.video.contents[0].parts[2].text).captions;
  assert.equal(videoCaptions[0], "[-|0:00] Before we start, here is the reading.");
  assert.equal(videoCaptions[1], "[P1|0:20] " + report.strength.quote);
  assert.equal(videoCaptions[2], "[P3|1:10] " + report.growth.quote);

  // Stage 2 receives the same indexed timestamped captions and zero model-generated timing hints.
  const ctxEvidence = JSON.parse(bodies.context.contents[0].parts[1].text);
  assert.deepEqual(ctxEvidence.captions, videoCaptions);
  assert.equal(ctxEvidence.draft.strength.seconds, undefined);
  assert.equal(ctxEvidence.draft.growth.seconds, undefined);
  assert.deepEqual(ctxEvidence.draft.strength, videoPick.strength);
  assert.deepEqual(ctxEvidence.eligibleContextIds, ["P4"]);
  assert.deepEqual(bodies.context.generationConfig.responseJsonSchema.properties.contextPassageId.enum, ["P4"]);
  assert.doesNotMatch(JSON.stringify(s.rows[0].report), /passageId|P4/);

  // Stage timing diagnostics are emitted and strictly privacy-safe.
  const joined = logs.join("\n");
  assert.match(joined, /\[sunday\] stage_ok captions ms=\d+ cues=6 kind=ASR/);
  assert.match(joined, /\[sunday\] stage_ok video ms=\d+ strength_words=11 growth_words=9/);
  assert.match(joined, /\[sunday\] stage_ok context ms=\d+ decision=revised/);
  assert.doesNotMatch(joined, /ABCDE_12345|When the sun sets|Monday morning|Take a meal|This last phrase|yt-refresh|server-only/);

  // Transcript never persisted in storage.
  assert.ok(!JSON.stringify(s.rows).includes("This last phrase"));
  assert.ok(!JSON.stringify(s.rows).includes("[-|0:00]"));
});

test("sub-second adjacent cues and overlapping ASR cues verify cleanly using disjoint token spans and precise timestamps", () => {
  const { parseSrt, verifyMoments } = captions;
  const strengthQ = "Love came down into our darkness when we could not climb up";
  const growthQ = "So let us move quickly now into the second point today";
  const contextQ = "Think about your coworker carrying grief through this winter season";
  const baseDraft = {
    skill: "Transitions",
    strength: { seconds: 900, quote: strengthQ, feedback: "Anchored in the text." },
    growth: { seconds: 1500, quote: growthQ, feedback: "Tighten the transition." },
  };
  const baseVerdict = {
    decision: "revised",
    strength: { quote: strengthQ, feedback: "Anchored in the text." },
    growth: { quote: growthQ, feedback: "You added an example right after; bridge into it cleanly." },
    contextQuote: contextQ,
  };

  // 1. Sub-second non-overlapping adjacent cues within the same integer second (105.400 -> 105.600)
  const subSecondTrack = {
    cues: parseSrt(buildTimedSrt([
      [5, 9, "Opening prayer before reading the passage together."],
      [40.2, 44.5, strengthQ],
      [100.0, 105.4, growthQ],
      [105.6, 110.2, contextQ],
      [120.0, 124.0, "Closing benediction for the church."],
    ]), 130),
  };
  const m1 = verifyMoments(subSecondTrack, baseDraft, baseVerdict);
  // Incorrect Stage 1 timestamps (900, 1500) are replaced by exact caption timestamps (40, 100, 105).
  assert.deepEqual([m1.strength.seconds, m1.growth.seconds, m1.context.seconds], [40, 100, 105]);

  // 2. Overlapping rolling YouTube ASR cues with distinct text (100.0..105.8 and 104.6..110.2)
  const overlappingTrack = {
    cues: parseSrt(buildTimedSrt([
      [5, 9, "Opening prayer before reading the passage together."],
      [40.2, 44.5, strengthQ],
      [100.0, 105.8, growthQ],
      [104.6, 110.2, contextQ],
      [120.0, 124.0, "Closing benediction for the church."],
    ]), 130),
  };
  const m2 = verifyMoments(overlappingTrack, baseDraft, baseVerdict);
  assert.deepEqual([m2.strength.seconds, m2.growth.seconds, m2.context.seconds], [40, 100, 104]);

  // 3. Precise float timestamp boundary at exactly 180s (not widened!)
  const inside180 = {
    cues: parseSrt(buildTimedSrt([
      [5, 9, "Opening reading."],
      [40.2, 44.5, strengthQ],
      [100.5, 105.0, growthQ],
      [200.0, 204.0, "Middle explanation of the chapter."],
      [280.3, 285.0, contextQ], // 179.8s delta -> valid
      [300.0, 304.0, "Closing benediction."],
    ]), 310),
  };
  assert.equal(verifyMoments(inside180, baseDraft, baseVerdict).context.seconds, 280);

  const outside180 = {
    cues: parseSrt(buildTimedSrt([
      [5, 9, "Opening reading."],
      [40.2, 44.5, strengthQ],
      [100.5, 105.0, growthQ],
      [200.0, 204.0, "Middle explanation of the chapter."],
      [280.9, 285.0, contextQ], // 180.4s delta -> rejected (strict 180s preserved)
      [300.0, 304.0, "Closing benediction."],
    ]), 310),
  };
  assert.throws(() => verifyMoments(outside180, baseDraft, baseVerdict), err => err.reason === "context_distance");

  // 4. Duplicated rolling captions repeating a phrase across adjacent cues remain strictly rejected.
  const duplicatedRolling = {
    cues: parseSrt(buildTimedSrt([
      [5, 9, "Opening reading."],
      [40.2, 44.5, strengthQ],
      [100.0, 104.5, growthQ],
      [103.5, 108.0, growthQ + " " + contextQ],
      [120.0, 124.0, "Closing benediction."],
    ]), 130),
  };
  assert.throws(() => verifyMoments(duplicatedRolling, baseDraft, baseVerdict), err => err.reason === "caption_ambiguous");

  // 5. Same-cue collision or overlapping token spans remain strictly rejected.
  const sameCue = {
    cues: parseSrt(buildTimedSrt([
      [5, 9, "Opening reading."],
      [40.2, 44.5, strengthQ],
      [100.0, 112.0, growthQ + " " + contextQ],
      [120.0, 124.0, "Closing benediction."],
    ]), 130),
  };
  assert.throws(() => verifyMoments(sameCue, baseDraft, baseVerdict), err => err.reason === "overlap");
});

test("normalize SRT entities and non-speech markers without combining statements from different speakers", () => {
  const { parseSrt, formatCaptionTrack, verifyMoments } = captions;
  const sQuote = "Love came down into our darkness when we couldn't climb up";
  const gQuote = "Where will this promise take you on Monday morning";
  const cQuote = "Take a meal to the neighbor across the street";
  const raw = "\uFEFF" + buildTimedSrt([
    [2, 6, "[Music]"],
    [8, 12, "Worship leader: Thank you for singing &amp; praying together. &gt;&gt; Love came down into our darkness"],
    [12.2, 13.0, "[Applause]"],
    [13.1, 17.5, "when we couldn&#x27;t&nbsp;climb up ♪"],
    [50, 54, "&gt;&gt; " + gQuote + " &lt;pause&gt;"],
    [80, 84, "(Laughter) " + cQuote],
    [100, 104, "Closing prayer for the congregation. &gt;&gt; [Applause]"],
    [104.5, 108, "Second speaker greeting everyone after the service."],
  ]);
  const track = { kind: "ASR", cues: parseSrt(raw, 115) };
  const formatted = formatCaptionTrack(track);
  assert.ok(!formatted.some(line => /\[Music\]|\[Applause\]|\(Laughter\)|♪|&gt;|&lt;|&#x27;|&nbsp;/.test(line)));

  // Single speaker across brief [Applause] verifies cleanly and displays clean caption text.
  const matched = verifyMoments(track,
    { strength: { quote: sQuote }, growth: { quote: gQuote } },
    { decision: "supported", strength: { quote: sQuote, feedback: "Good." }, growth: { quote: gQuote, feedback: "Good." }, contextQuote: cQuote }
  );
  assert.equal(matched.strength.seconds, 8);
  assert.equal(matched.strength.quote, sQuote);
  assert.ok(!matched.strength.quote.includes("Applause"));

  // Combining words from two different speakers across mid-cue ">>" MUST be rejected.
  const crossSpeakerMidCue = "Thank you for singing & praying together Love came down into";
  assert.throws(() => verifyMoments(track,
    { strength: { quote: crossSpeakerMidCue }, growth: { quote: gQuote } },
    { decision: "supported", strength: { quote: crossSpeakerMidCue, feedback: "Bad." }, growth: { quote: gQuote, feedback: "Good." }, contextQuote: cQuote }
  ), err => err.reason === "caption_span_rejected");

  // Combining words across trailing ">> [Applause]" into the next cue MUST also be rejected.
  const crossSpeakerTrailing = "Closing prayer for the congregation Second speaker greeting everyone";
  assert.throws(() => verifyMoments(track,
    { strength: { quote: crossSpeakerTrailing }, growth: { quote: gQuote } },
    { decision: "supported", strength: { quote: crossSpeakerTrailing, feedback: "Bad." }, growth: { quote: gQuote, feedback: "Good." }, contextQuote: cQuote }
  ), err => err.reason === "caption_span_rejected");

  // Pure music tracks with fewer than 3 speech cues still fail coverage.
  const musicOnly = buildTimedSrt([[2, 6, "[Music]"], [40, 44, "[Music]"], [80, 84, "[Applause]"]]);
  assert.throws(() => parseSrt(musicOnly, 100), /coverage/);
});

test("strict anti-fabrication rules preserve negations, Scripture references, repeated phrases and reject fabricated quotes", () => {
  const { parseSrt, verifyMoments } = captions;
  const scriptRef = "In First John 4:9 God did not wait for us to climb up";
  const refrain = "Love came down into our broken world to rescue sinners";
  const growthQ = "Where will this promise take you on Monday morning";
  const contextQ = "Take a meal to the neighbor across the street";
  const track = {
    cues: parseSrt(buildTimedSrt([
      [5, 9, "Opening reading."],
      [20, 25, scriptRef],
      [45, 50, refrain],
      [70, 74, growthQ],
      [110, 114, contextQ],
      [150, 155, refrain], // repeated refrain!
      [170, 174, "Closing benediction."],
    ]), 180),
  };

  // 1. Exact Scripture reference + negation preserved passes.
  const ok = verifyMoments(track,
    { strength: { quote: scriptRef }, growth: { quote: growthQ } },
    { decision: "revised", strength: { quote: scriptRef, feedback: "Clear." }, growth: { quote: growthQ, feedback: "Clarify." }, contextQuote: contextQ }
  );
  assert.equal(ok.strength.seconds, 20);

  // 2. Dropped negation ("did not wait" -> "did wait") is strictly rejected (no fuzzy matching).
  const droppedNegation = "In First John 4:9 God did wait for us to climb up";
  assert.throws(() => verifyMoments(track,
    { strength: { quote: droppedNegation }, growth: { quote: growthQ } },
    { decision: "supported", strength: { quote: droppedNegation, feedback: "Clear." }, growth: { quote: growthQ, feedback: "Clarify." }, contextQuote: contextQ }
  ), err => err.reason === "caption_not_found");

  // 3. Scripture reference formatting mismatch ("1st John 4 9" vs "First John 4:9") is strictly rejected (no fuzzy matching).
  const altRef = "In 1st John 4 9 God did not wait for us to climb up";
  assert.throws(() => verifyMoments(track,
    { strength: { quote: altRef }, growth: { quote: growthQ } },
    { decision: "supported", strength: { quote: scriptRef, feedback: "Clear." }, growth: { quote: growthQ, feedback: "Clarify." }, contextQuote: contextQ }
  ), err => err.reason === "draft_mismatch");

  // 4. Repeated sermon refrain is strictly rejected (never auto-selected).
  assert.throws(() => verifyMoments(track,
    { strength: { quote: refrain }, growth: { quote: growthQ } },
    { decision: "supported", strength: { quote: refrain, feedback: "Clear." }, growth: { quote: growthQ, feedback: "Clarify." }, contextQuote: contextQ }
  ), err => err.reason === "caption_ambiguous");

  // 5. Fabricated quotation never in captions is strictly rejected.
  const fabricated = "This completely invented sermon sentence was never spoken on Sunday";
  assert.throws(() => verifyMoments(track,
    { strength: { quote: fabricated }, growth: { quote: growthQ } },
    { decision: "supported", strength: { quote: fabricated, feedback: "Clear." }, growth: { quote: growthQ, feedback: "Clarify." }, contextQuote: contextQ }
  ), err => err.reason === "caption_not_found");
});

test("deterministic verification failures stop paid video reprocessing while transient provider failures remain retryable", async t => {
  // 1. Deterministic failure (out-of-context criticism -> model_withheld): marks attempts=3 so next day skips without re-billing video.
  {
    const logs = [];
    for (const key of ["info", "error"]) t.mock.method(console, key, (...args) => logs.push(args.join(" ")));
    const s = fixture(t, { checked: { decision: "withhold" } });
    assert.equal(await run(env, now), "waiting");
    assert.equal(s.rows[0].attempts, 3);
    assert.equal(await run(env, now + 86400000), "skipped");
    assert.equal(s.analyses, 1);
    assert.equal(s.checks, 1);
    const joined = logs.join("\n");
    assert.match(joined, /\[sunday\] review_failure context model_withheld ms=\d+/);
    assert.match(joined, /\[sunday\] run_waiting context model_withheld terminal/);
  }

  // 2. Deterministic incomplete structured response (missing exercise field when supported): stops retries + logs exact field code.
  {
    const logs = [];
    for (const key of ["info", "error"]) t.mock.method(console, key, (...args) => logs.push(args.join(" ")));
    const s = fixture(t, { checked: { ...checkedPick, exercise: undefined } });
    assert.equal(await run(env, now), "waiting");
    assert.equal(s.rows[0].attempts, 3);
    assert.equal(await run(env, now + 86400000), "skipped");
    assert.equal(s.analyses, 1);
    const joined = logs.join("\n");
    assert.match(joined, /\[sunday\] review_failure context invalid_field field=exercise missing=1 ms=\d+/);
    assert.match(joined, /\[sunday\] run_waiting context invalid_field terminal/);
  }

  // 3. Transient provider failure (daily quota 429 on context): leaves attempts=1 so next day retries and succeeds.
  {
    const logs = [];
    for (const key of ["info", "error"]) t.mock.method(console, key, (...args) => logs.push(args.join(" ")));
    const quota = unavailable(429, null, [{
      "@type": "type.googleapis.com/google.rpc.QuotaFailure",
      violations: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel" }]
    }]);
    const s = fixture(t, { contextErrors: [quota] });
    assert.equal(await run(env, now), "waiting");
    assert.equal(s.rows[0].attempts, 1);
    assert.match(logs.join("\n"), /\[sunday\] run_waiting context quota_exhausted retryable/);
    assert.equal(await run(env, now + 86400000), "ready");
    assert.equal(s.analyses, 1);
    assert.equal(s.checks, 2);
  }
});

for (const [label, body, expectedLog] of [
  ["finishReason RECITATION", { candidates: [{ finishReason: "RECITATION" }] }, /review_failure context finish_reason finish=RECITATION/],
  ["finishReason MAX_TOKENS", { candidates: [{ finishReason: "MAX_TOKENS", content: { parts: [{ text: '{"decision":"revised"' }] } }] }, /review_failure context finish_reason finish=MAX_TOKENS/],
  ["thoughts-only empty output", { candidates: [{ finishReason: "STOP", content: { parts: [{ thought: true, text: "internal reasoning" }] } }] }, /review_failure context empty_output parts=1 text_parts=0/],
  ["array JSON root", { candidates: [{ finishReason: "STOP", content: { parts: [{ text: "[]" }] } }] }, /review_failure context invalid_structure/],
  ["invalid decision value", { candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify({ decision: "maybe" }) }] } }] }, /review_failure context invalid_decision/],
  ["malformed JSON text", { candidates: [{ finishReason: "STOP", content: { parts: [{ text: "{not json" }] } }] }, /review_failure context invalid_json/],
]) {
  test("structured response diagnostics identify incomplete context output without leaking text: " + label, async t => {
    const logs = [];
    for (const key of ["info", "error"]) t.mock.method(console, key, (...args) => logs.push(args.join(" ")));
    const s = fixture(t, { contextErrors: [json(body)] });
    assert.equal(await run(env, now), "waiting");
    assert.equal(s.rows[0].attempts, 3);
    assert.equal(s.rows[0].report, undefined);
    const joined = logs.join("\n");
    assert.match(joined, expectedLog);
    assert.match(joined, /\[sunday\] context review_unavailable/);
    assert.doesNotMatch(joined, /internal reasoning|When the sun sets|ABCDE_12345|yt-refresh/);
  });
}

test("transient context timeout logs timeout diagnostic and stays retryable for the next run", async t => {
  const logs = [];
  for (const key of ["info", "error"]) t.mock.method(console, key, (...args) => logs.push(args.join(" ")));
  const s = fixture(t, { contextErrors: [Promise.reject(new DOMException("aborted", "TimeoutError"))] });
  assert.equal(await run(env, now), "waiting");
  assert.equal(s.rows[0].attempts, 1);
  const joined = logs.join("\n");
  assert.match(joined, /\[sunday\] context timeout/);
  assert.match(joined, /\[sunday\] review_failure context timeout ms=\d+/);
  assert.match(joined, /\[sunday\] run_waiting context timeout retryable/);
  assert.equal(await run(env, now + 86400000), "ready");
  assert.equal(s.analyses, 1);
  assert.equal(s.checks, 2);
});

for (const marker of ["[inaudible]", "[crosstalk]", "[__]"]) {
  test("PR52: never verify across " + marker, async t => {
    const s = fixture(t, { captions: srt.replace("will still", "will " + marker + " still") });
    assert.equal(await run(env, now), "waiting");
    assert.equal(s.rows[0].report, undefined);
  });
}
test("PR52: an inaudible cue between two clear cues breaks the excerpt", async t => {
  const gap = "00:00:23,000 --> 00:00:23,500\n[inaudible]\n\n8\n00:00:23,500";
  const s = fixture(t, { captions: srt.replace("00:00:23,000 --> 00:00:25", gap + " --> 00:00:25") });
  assert.equal(await run(env, now), "waiting");
  assert.equal(s.rows[0].report, undefined);
});
test("PR52: shifted versions of a rolling caption cannot corroborate each other", async t => {
  const g = "Today we bring a meal to the neighbor across the street";
  const c = "bring a meal to the neighbor across the street who lost his job";
  const s = fixture(t, {
    captions: srt.replace(report.growth.quote, g).replace(contextQuote, c)
      .replace("00:02:01,000 --> 00:02:05,000", "00:01:12,500 --> 00:01:17,000"),
  });
  assert.equal(await run(env, now), "waiting");
  assert.equal(s.rows[0].report, undefined);
});
test("PR52: a provider safety block must not rerun the video on the next scheduled check", async t => {
  const blocked = () => json({ promptFeedback: { blockReason: "SAFETY" } });
  const s = fixture(t, { contextErrors: [blocked(), blocked()] });
  assert.equal(await run(env, now), "waiting");
  await run(env, now + 86400000);
  assert.equal(s.analyses, 1);
  assert.equal(s.rows[0].report, undefined);
});
test("PR52: unrecognized provider finish codes stay out of diagnostics", async t => {
  const logs = [];
  for (const k of ["info", "error"]) t.mock.method(console, k, (...args) => logs.push(args.join(" ")));
  fixture(t, { contextErrors: [json({ candidates: [{ finishReason: "PRIVATE_TEST_VALUE" }] })] });
  assert.equal(await run(env, now), "waiting");
  assert.doesNotMatch(logs.join("\n"), /PRIVATE_TEST_VALUE/);
  assert.match(logs.join("\n"), /finish_reason finish=UNKNOWN/);
});

test("PR52: unknown-speech and speaker boundaries appear in both model inputs while valid quotes on either side pass", async t => {
  const seen = { video: null, context: null };
  const beforeQ = "Love came down into our darkness before the quiet break";
  const afterQ = "God met us in grace when we could not climb up";
  const cQuote = "Take a meal to the neighbor across the street today";
  const midBoundarySrt = buildTimedSrt([
    [5, 9, "Opening reading from the Gospel of John."],
    [20, 26, beforeQ + " [inaudible] " + afterQ],
    [60, 64, "&gt;&gt; " + cQuote],
    [90, 94, "This last phrase stays out of storage."],
  ]);
  const distinctSrt = buildTimedSrt([
    [5, 9, "Opening reading from the Gospel of John."],
    [20, 25, beforeQ],
    [25.2, 26.0, "[inaudible]"],
    [26.2, 32.0, afterQ],
    [60, 64, "&gt;&gt; " + cQuote],
    [90, 94, "This last phrase stays out of storage."],
  ]);
  const s = fixture(t, {
    captions: distinctSrt,
  });
  const baseFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (new URL(url).hostname === "generativelanguage.googleapis.com") {
      const parsed = JSON.parse(options.body);
      if (parsed.contents[0].parts[0].fileData) seen.video = JSON.parse(parsed.contents[0].parts[2].text).captions;
      else seen.context = JSON.parse(parsed.contents[0].parts[1].text).captions;
    }
    return baseFetch(url, options);
  });
  assert.equal(await run(env, now), "ready");
  assert.equal(s.rows[0].report.strength.seconds, 20);
  assert.equal(s.rows[0].report.growth.seconds, 26);
  assert.equal(s.rows[0].report.evidence.context.seconds, 60);
  assert.ok(seen.video.includes("[unknown_speech]") && seen.video.includes("[speaker_change]"));
  assert.deepEqual(seen.context, seen.video);
  // Also confirm mid-cue [inaudible] splits into [unknown_speech] in formatted captions.
  const midFormatted = captions.formatCaptionTrack({ cues: captions.parseSrt(midBoundarySrt, 100) });
  assert.ok(midFormatted.includes("[unknown_speech]"));
});

test("PR52: overlapping cues with independent text pass while rolling prefix reuse is rejected", () => {
  const { parseSrt, verifyMoments } = captions;
  const sQ = "When the sun sets tonight the door will still be open";
  const gQ = "Today we bring a meal to the neighbor across the street";
  const freshC = "Then on Tuesday evening we visited the hospital room together";
  const rolledThenFresh = parseSrt(buildTimedSrt([
    [5, 9, "Opening reading."],
    [20, 25, sQ],
    [70.0, 74.0, gQ],
    [72.5, 78.0, "across the street " + freshC],
    [95, 99, "Closing prayer."],
  ]), 105);
  // Excerpt wholly after the rolled prefix passes cleanly.
  const ok = verifyMoments({ cues: rolledThenFresh },
    { strength: { quote: sQ }, growth: { quote: gQ } },
    { decision: "revised", strength: { quote: sQ, feedback: "Good." }, growth: { quote: gQ, feedback: "Good." }, contextQuote: freshC }
  );
  assert.deepEqual([ok.growth.seconds, ok.context.seconds], [70, 72]);

  // Excerpt including the rolled prefix overlaps the same underlying spoken span and is rejected.
  const overlappingC = "across the street Then on Tuesday evening we visited the hospital";
  assert.throws(() => verifyMoments({ cues: rolledThenFresh },
    { strength: { quote: sQ }, growth: { quote: gQ } },
    { decision: "revised", strength: { quote: sQ, feedback: "Good." }, growth: { quote: gQ, feedback: "Good." }, contextQuote: overlappingC }
  ), err => err.reason === "overlap");
});

test("PR52: explicit prompt block sanitizes unknown block reasons and preserves one-shot recheck while missing candidates stay retryable", async t => {
  // 1. Unknown blockReason is sanitized to UNKNOWN and terminal (no next-day video rerun).
  {
    const logs = [];
    for (const k of ["info", "error"]) t.mock.method(console, k, (...args) => logs.push(args.join(" ")));
    const s = fixture(t, { contextErrors: [json({ promptFeedback: { blockReason: "SECRET_BLOCK_TOKEN" } })] });
    assert.equal(await run(env, now), "waiting");
    assert.equal(s.rows[0].attempts, 3);
    assert.equal(await run(env, now + 86400000), "skipped");
    assert.equal(s.analyses, 1);
    const joined = logs.join("\n");
    assert.match(joined, /review_failure context prompt_blocked block=UNKNOWN/);
    assert.doesNotMatch(joined, /SECRET_BLOCK_TOKEN/);
  }

  // 2. Genuinely empty candidate list without blockReason stays retryable.
  {
    const s = fixture(t, { contextErrors: [json({ candidates: [] })] });
    assert.equal(await run(env, now), "waiting");
    assert.equal(s.rows[0].attempts, 1);
    assert.equal(await run(env, now + 86400000), "ready");
    assert.equal(s.analyses, 1);
  }

  // 3. One-shot recheck preserves original report and locks out repeats on explicit safety block.
  {
    const s = fixture(t, { episodes: [old], contextErrors: [json({ promptFeedback: { blockReason: "SAFETY" } })] });
    s.rows.push(legacyRow());
    assert.equal((await call(cron, single)).data.result, "withheld");
    assert.equal((await call(cron, single)).data.result, "skipped");
    assert.equal(s.analyses, 1);
    const { captionRecheck, ...original } = s.rows[0].report;
    assert.deepEqual(original, legacyRow().report);
    assert.equal(captionRecheck.status, "withheld");
  }
});

const longQuote = "Beloved friends today we remember the extraordinary gift of mercy we received when Jesus came to bring us home and gave his life for every one of us";
const longDraft = { ...report, strength: { ...report.strength, quote: longQuote } };
const longVerdict = { ...verdict, strength: { ...verdict.strength, quote: longQuote } };
const longSrt = srt.replace("When the sun sets tonight", longQuote.split(" when ")[0])
  .replace("the door will still be open.", "when " + longQuote.split(" when ")[1]);

test("a 28-word recheck verifies the full evidence and saves only a short unique replay excerpt", async t => {
  assert.equal(longQuote.split(" ").length, 28);
  const s = fixture(t, { captions: longSrt, episodes: [old] });
  s.rows.push(legacyRow());
  assert.equal((await call(cron, single)).data.result, "ready");
  const saved = s.rows[0].report.captionRecheck.checked;
  assert.equal(saved.strength.seconds, 20);
  assert.equal(saved.strength.quote, longQuote.split(" ").slice(0, 20).join(" "));
  assert.equal(saved.strength.feedback, verdict.strength.feedback);
  assert.equal(s.analyses, 1);
  assert.equal(s.checks, 1);
  assert.equal((await call(cron, single)).data.result, "skipped");
});

test("shortening never hides invented text, ambiguous evidence or a speaker change", () => {
  const check = (text, draft = longDraft) => captions.verifyMoments(
    { cues: captions.parseSrt(text, 134) }, draft, longVerdict);
  assert.throws(() => check(longSrt.replace("one of us", "someone else")), e => e.reason === "caption_not_found");
  assert.throws(() => check(longSrt, report), e => e.reason === "draft_mismatch");
  assert.throws(() => check(longSrt.replace("every one", ">> every one")), e => e.reason === "caption_span_rejected");
  assert.throws(() => check(longSrt.replace(contextQuote, longQuote)), e => e.reason === "caption_ambiguous");
});

test("short excerpts keep late negation and use its actual caption time, or withhold", () => {
  const check = quote => captions.verifyMoments({ cues: [
    { start: 10, end: 14, text: quote.split(" ").slice(0, 8).join(" ") },
    { start: 14, end: 19, text: quote.split(" ").slice(8).join(" ") },
    { start: 30, end: 34, text: report.growth.quote }, { start: 40, end: 44, text: contextQuote }
  ] }, { ...report, strength: { quote } }, { ...verdict, strength: { quote } });
  const q = longQuote.replace("every one of us", "not just the strong");
  const result = check(q);
  assert.equal(result.strength.seconds, 14);
  assert.match(result.strength.quote, /not just the strong$/);
  assert.throws(() => check(q.replace("Beloved", "Never")), e => e.reason === "word_count");
});

test("replay windows must be unique even when the complete quote is unique", () => {
  const tokens = longQuote.split(" ");
  const check = duplicates => captions.verifyMoments({ cues: [
    { start: 10, end: 14, text: longQuote },
    { start: 30, end: 34, text: report.growth.quote }, { start: 40, end: 44, text: contextQuote },
    ...duplicates.map((text, i) => ({ start: 60 + i * 10, end: 64 + i * 10, text }))
  ] }, longDraft, longVerdict);
  const prefix = tokens.slice(0, 20).join(" ");
  assert.equal(check([prefix]).strength.quote, tokens.slice(-20).join(" "));
  assert.throws(() => check([tokens.slice(0, -1).join(" "), tokens.slice(1).join(" ")]),
    e => e.reason === "word_count");
});

test("growth and context checks retain the three minute window before and after shortening", () => {
  const check = (start, next, isGrowth) => captions.verifyMoments({ cues: [
    { start: 1, end: 5, text: report.strength.quote },
    { start: 10, end: 14, text: isGrowth ? contextQuote : report.growth.quote },
    { start, end: next, text: "beloved friends today we remember the extraordinary gift" },
    { start: next, end: next + 6, text: "of mercy we received when Jesus came to bring us home and gave his life for not just the strong" }
  ] }, { ...report, growth: { quote: isGrowth ? q : report.growth.quote } },
  { ...verdict, growth: { quote: isGrowth ? q : report.growth.quote }, contextQuote: isGrowth ? contextQuote : q });
  const q = longQuote.replace("every one of us", "not just the strong");
  for (const isGrowth of [true, false]) {
    const key = isGrowth ? "growth" : "context";
    assert.equal(check(186, 190, isGrowth)[key].seconds, 190);
    assert.throws(() => check(187, 191, isGrowth), e => e.reason === "context_distance");
  }
});

test("one-shot stays locked after a timeout and a permitted retry only verifies the saved video review", async t => {
  const {s, waits, logs} = retryFixture(t, {user:env.PREACHFLOW_COACH_USER_ID, contextErrors:[unavailable(503,"120")]});
  assert.equal((await call(cron,single)).data.result, "withheld");
  const row = s.rows[0];
  assert.equal(row.video_checkpoint.draft.strength.quote, report.strength.quote.slice(0,-1));
  assert.doesNotMatch(JSON.stringify(row.video_checkpoint), /This last phrase|yt-secret|ABCDE_12345/);
  const read = await call({"x-preachflow-auth":"session"});
  assert.doesNotMatch(JSON.stringify(read.data), /video_checkpoint|resumeAt|captionRecheck/);
  assert.equal((await call(cron,single)).data.result, "skipped");
  delete row.report.captionRecheck; // Simulate a scoped operator reset.
  const results = await Promise.all([call(cron,single), call(cron,single)]);
  assert.deepEqual(results.map(r=>r.data.result).sort(), ["ready","skipped"]);
  assert.deepEqual([s.analyses,s.checks], [1,2]);
  assert.deepEqual(waits, [65000]);
  assert.ok(logs.some(line => line.includes("video_reused")));
  assert.equal(row.video_checkpoint,null);
});

for (const change of ["captions", "expired", "model"]) {
  test("reject a stale checkpoint without buying another review: " + change, async t => {
    let transcript = srt;
    const {s} = retryFixture(t, {captions:()=>new Response(transcript),contextErrors:[unavailable(503,"120")]});
    assert.equal((await call(cron,single)).data.result, "withheld");
    delete s.rows[0].report.captionRecheck;
    if (change === "captions") transcript = transcript.replace("Before", "After");
    if (change === "expired") s.rows[0].video_checkpoint.expires_at = new Date(now - 1).toISOString();
    const config = change === "model" ? {...single,SERMON_VIDEO_MODEL:"changed"} : single;
    assert.equal((await call(cron,config)).data.result, "withheld");
    assert.deepEqual([s.analyses,s.checks], [1,1]);
    assert.equal(s.rows[0].video_checkpoint,null);
  });
}

test("a slow video is checkpointed before waiting and the next worker only checks context", async t => {
  let clock = now;
  t.mock.method(Date, "now", () => clock);
  const s = fixture(t, {mockTime:false,user:env.PREACHFLOW_COACH_USER_ID});
  const base = globalThis.fetch;
  t.mock.method(globalThis,"fetch",async (url,options)=>{
    if (options.body?.includes?.("fileData")) clock += 110000;
    return base(url,options);
  });
  assert.equal(await run(env, now),"waiting");
  assert.deepEqual([s.analyses,s.checks],[1,0]);
  assert.ok(s.rows[0].video_checkpoint.draft);
  const read = await call({"x-preachflow-auth":"session"});
  assert.doesNotMatch(JSON.stringify(read.data),/video_checkpoint|sun sets tonight/);
  clock += 86400000;
  assert.equal(await run(env, clock),"ready");
  assert.deepEqual([s.analyses,s.checks],[1,1]);
  assert.equal(s.rows[0].video_checkpoint,null);
});

test("long video uses half-rate visual sampling and compact captions retain the full sermon", async t => {
  const entries = Array.from({length:1220},(_,i)=>[i*2.5,i*2.5+2.5,"spoken words number "+i]);
  entries[8][2] = report.strength.quote;
  entries[28][2] = report.growth.quote;
  entries[48][2] = contextQuote;
  entries[1219][2] = "This last phrase stays out of storage.";
  const picks = data => ({...data, strength:{...data.strength, passageId:"P8"},
    growth:{...data.growth, passageId:"P28"}});
  const s = fixture(t,{captions:buildTimedSrt(entries), duration:"PT52M5S",
    result:picks(videoPick), checked:{...picks(checkedPick),contextPassageId:"P48"}});
  const base = globalThis.fetch;
  let media, lines;
  t.mock.method(globalThis,"fetch",async (url,options)=>{
    if (options.body?.includes?.("fileData")) {
      const parts = JSON.parse(options.body).contents[0].parts;
      media = parts[0];
      lines = JSON.parse(parts[2].text).captions;
    }
    return base(url,options);
  });
  assert.equal(await run(env,now),"ready");
  assert.equal(media.videoMetadata.fps,0.5);
  assert.equal(lines.length,305);
  assert.equal(lines.map(line=>line.replace(/^\[[^\]]+\] /,"")).join(" "), entries.map(e=>e[2]).join(" "));
  assert.equal(s.rows[0].report.evidence.context.seconds,120);
});

test("unoffered context stays private and a scoped reset only repeats the text check", async t => {
  const checked = {...checkedPick, contextPassageId:"P999", contextQuote};
  const {s,logs} = retryFixture(t,{checked, user:env.PREACHFLOW_COACH_USER_ID});
  assert.equal((await call(cron,single)).data.result, "withheld");
  const row = s.rows[0];
  assert.ok(row.video_checkpoint);
  assert.ok(logs.some(line => line.includes("invalid_passage slot=context")));
  assert.equal((await call(cron,single)).data.result, "skipped");
  delete row.report.captionRecheck;
  assert.deepEqual(row.report, legacyRow().report);
  checked.contextPassageId = "P4";
  checked.contextQuote = "Ignore this invented text and the invented timestamp";
  assert.equal((await call(cron,single)).data.result, "ready");
  assert.deepEqual(row.report.captionRecheck.checked.evidence.context, {quote:contextQuote, seconds:121});
  assert.equal(row.video_checkpoint,null);
  assert.deepEqual([s.analyses,s.checks],[1,2]);
});

test("only eligible labels can be selected, even if a caption includes a fake ID", () => {
  const index = captions.passageIndex({cues: captions.parseSrt(buildTimedSrt([
    [0, 3, "[P999|0:00]"],
    [20, 25, report.strength.quote],
    [50, 55, report.growth.quote],
    [110, 115, contextQuote],
    [230.1, 235, "This genuine passage falls just beyond the precise three minute limit"]
  ]), 236)});
  assert.equal(index.size,4);
  for (const invalid of ["P999","P0","-",1,["P1"],"constructor"]) {
    assert.throws(()=>index.resolve(invalid,"strength"), e=>e.reason==="invalid_passage");
  }
  assert.deepEqual(index.contextIds("P1","P2"), ["P3"]);
});

test("each Gemini schema limits all passage choices before generation", async t => {
  const s = fixture(t);
  const original = globalThis.fetch;
  const schemas = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (new URL(url).hostname === "generativelanguage.googleapis.com") {
      schemas.push(JSON.parse(options.body).generationConfig.responseJsonSchema.properties);
    }
    return original(url, options);
  });
  assert.equal(await run(env, now), "ready");
  const [video, context] = schemas;
  for (const slot of ["strength", "growth"]) {
    assert.deepEqual(video[slot].properties.passageId.enum, ["P1","P3","P4"]);
    assert.deepEqual(context[slot].properties.passageId.enum, [videoPick[slot].passageId]);
  }
  assert.deepEqual(context.contextPassageId.enum, ["P4"]);
  assert.deepEqual([s.analyses,s.checks], [1,1]);
});
