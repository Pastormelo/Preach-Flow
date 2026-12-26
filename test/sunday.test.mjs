import test from "node:test";
import assert from "node:assert/strict";
import handler from "../api/sunday.js";
const { sunday, run, youtubeId, validate, discover } = handler.internals;
const env = {
  PREACHFLOW_COACH_USER_ID: "12345678-1234-1234-1234-123456789012",
  SUPABASE_URL: "https://db.invalid", SUPABASE_ANON_KEY: "anon", SUPABASE_SERVICE_ROLE_KEY: "server-only",
  PCO_APP_ID: "pco", PCO_SECRET: "secret", PCO_CHANNEL_ID: "11", PCO_SPEAKER_ID: "21", PCO_SPEAKER_TYPE: "Person",
  SUNDAY_COACH_ENABLED: "true", CRON_SECRET: "scheduled", GEMINI_API_KEY: "video", SERMON_VIDEO_MODEL: "fixture"
};
const now = Date.now();
const ep = { type: "Episode", id: "120", attributes: {
  published_to_library_at: new Date(now - 30000).toISOString(), title: "Sunday | Speaker",
  library_video_url: "https://youtu.be/ABCDE_12345?feature=shared", description: "do not transmit"
} };
const report = { usable: true, skill: "Conclusion", exercise: "Rehearse the ending.", question: "What will they remember?",
  strength: { seconds: 90, quote: "Listen closely.", feedback: "Clear focus." },
  growth: { seconds: 870, quote: "Finally", feedback: "Connect the ideas." } };
const json = o => new Response(JSON.stringify(o));
function fixture(t, { episodes = [ep], type = "Person", speakers = 1, result = report, user = "other" } = {}) {
  const state = { rows: [], analyses: 0, calls: [] };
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
    if (u.hostname === "generativelanguage.googleapis.com") {
      state.analyses++;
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
    const matches = state.rows.filter(row => [...u.searchParams].every(([k,v]) => !v.startsWith("eq.") || v === "eq." + row[k]));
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
  assert.equal(s.rows[0].lease_id,null);
  const read = await call({"x-preachflow-auth":"session"});
  assert.equal(read.data.reports[0].report.exercise,report.exercise);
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
  const quote = "a".repeat(221);
  const s = fixture(t, {result: {...report, strength: { ...report.strength, quote: "  " + quote + " ",
    feedback: "b".repeat(555) }, question: " ".repeat(300) + "Why?" }});
  assert.equal(await run(env,now),"ready");
  assert.equal(s.rows[0].report.strength.quote, quote);
  assert.equal(s.rows[0].report.question, "Why?");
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
