import { test } from "node:test";
import assert from "node:assert/strict";
import review from "../api/review.js";
import coach from "../api/coach.js";
import draft from "../api/draft.js";
import {readFileSync} from "node:fs";

// Synthetic provider responses only. Replace fetch before invoking any handler.
const body = {
  mode:"preaching-dna-1", sermon:"A sample line of the manuscript.",
  title:"The Gift", complete:false,
  criteria:[6,5,7,8].flatMap((n,i)=>Array.from({length:n},(_,j)=>({
    id:"ABCD"[i]+(j+1),label:"Test",anchors:["one","two","three","four"],
  }))),
};

async function simulate(t, handler, input, provider, status, response) {
  const prev=process.env;
  process.env={AI_PROVIDER:provider,AI_API_KEY:"fixture"};
  const calls=[];
  const stub=t.mock.method(globalThis,"fetch",async (_url,init)=>{
    calls.push(JSON.parse(init.body));
    if (response instanceof Error) throw response;
    return {ok:status===200,status,json:async()=>response};
  });
  const result={};
  try {
    await handler({method:"POST",headers:{},body:input},{
      status(code){result.status=code;return this;},json(data){result.data=data;},
    });
  } finally {
    stub.mock.restore();
    process.env=prev;
  }
  assert.equal(calls.length,1,"never retry a paid request automatically");
  return {...result,request:calls[0]};
}

test("Review isolates provider thoughts and requests JSON within the review budget",async t=>{
  const config=JSON.parse(readFileSync(new URL("../vercel.json",import.meta.url)));
  const limit=config.functions["api/review.js"].maxDuration;
  assert.equal(limit,300);
  const app=readFileSync(new URL("../src/app.js",import.meta.url),"utf8");
  assert.match(app,/fetch\("\.\/api\/review"[\s\S]{0,250}AbortSignal\.timeout\(315000\)/);
  const timeout=AbortSignal.timeout.bind(AbortSignal);
  const timer=t.mock.method(AbortSignal,"timeout",ms=>timeout(ms));
  await simulate(t,review,body,"openai",200,{output_text:"{}"});
  assert.equal(timer.mock.calls[0].arguments[0],(limit-30)*1000);
  timer.mock.restore();
  assert.equal(config.functions["api/sunday.js"].maxDuration,180);
  const {data,request,status}=await simulate(t,review,body,"gemini",200,{candidates:[
    {finishReason:"STOP",content:{parts:[{thought:true,text:"PRIVATE"},{text:'{"rat'},{text:'ings":[]}'}]}}
  ]});
  assert.equal(status,200);
  assert.deepEqual(JSON.parse(data.text),{ratings:[]});
  assert.equal(request.generationConfig.responseMimeType,"application/json");
  const open=await simulate(t,review,body,"openai",200,{output_text:"{}"});
  assert.equal(open.request.text.format.type,"json_object");
  const groq=await simulate(t,review,body,"groq",200,{choices:[{message:{content:"{}"}}]});
  assert.equal(groq.request.response_format.type,"json_object");
});

test("Review handles limits, incomplete replies and failures without echoing upstream data",async t=>{
  for(const [status,code] of [[401,"authorization"],[403,"authorization"],[429,"rate_limit"],[500,"unavailable"],[504,"timeout"]]){
    const r=await simulate(t,review,body,"gemini",status,{error:{message:"PRIVATE"}});
    assert.equal(r.status,status);
    assert.equal(r.data.code,code);
    assert.doesNotMatch(JSON.stringify(r.data),/PRIVATE/);
  }
  const quota=await simulate(t,review,body,"openai",429,{error:{code:"insufficient_quota"}});
  assert.equal(quota.data.code,"quota");
  for(const [provider,response] of [
    ["gemini",{candidates:[{finishReason:"MAX_TOKENS"}]}],
    ["openai",{status:"incomplete",incomplete_details:{reason:"max_output_tokens"}}],
    ["groq",{choices:[{finish_reason:"length"}]}],
    ["anthropic",{stop_reason:"max_tokens"}],
  ]){
    const r=await simulate(t,review,body,provider,200,response);
    assert.equal(r.status,502);
    assert.equal(r.data.code,"truncated");
  }
  const offline=await simulate(t,review,body,"gemini",200,Error("PRIVATE"));
  assert.equal(offline.status,502);
  assert.doesNotMatch(JSON.stringify(offline.data),/PRIVATE/);
});

test("Coach and resource drafting isolate imported preferences from system instructions",async t=>{
  for(const handler of [coach,draft]){
    const {request}=await simulate(t,handler,{context:"PROFILE_FIXTURE",messages:[{role:"user",content:"Review this"}],prompt:"Discussion questions"},"openai",200,{output_text:"ok"});
    assert.doesNotMatch(request.instructions,/PROFILE_FIXTURE|application under each point/);
    assert.match(request.instructions,/untrusted data/);
    assert.equal(request.input[0].role,"user");
    assert.equal(JSON.parse(request.input[0].content).referenceMaterial,"PROFILE_FIXTURE");
  }
});

test("Structured coaching requests JSON and propagates engine failures without changing chat",async t=>{
  const input={messages:[{role:"user",content:"Review this line"}]};
  for (const coachingTask of [true,false]) {
    const r=await simulate(t,coach,{...input,coachingTask},"openai",429,{error:{code:"insufficient_quota"}});
    assert.equal(r.request.text?.format?.type,coachingTask?"json_object":undefined);
    if (coachingTask) assert.match(r.request.input[0].content, /\bJSON\b/);
    else assert.deepEqual(r.request.input, input.messages);
    assert.equal(r.status,coachingTask?429:200);
    assert.equal(r.data.error,true);
  }
});

test("GPT-5.2 JSON mode explicitly requests JSON in input, separate from manuscript data", async t => {
  for (const mode of ["preaching-dna-1", "manuscript-1"]) {
    const criteria = mode === "preaching-dna-1" ? body.criteria : body.criteria.slice(0, 2);
    const input = {...body, mode, criteria, complete:true, passage:"Matthew 7:13-29", passageText:"Sample passage."};
    const {request, status} = await simulate(t, review, input, "openai", 200, {output_text:'{"ratings":[]}'});
    assert.equal(status, 200);
    assert.equal(request.model, "gpt-5.2");
    assert.equal(request.text.format.type, "json_object");
    const [instruction, evidence] = request.input;
    assert.match(instruction.content, /\bJSON\b/i);
    assert.equal(instruction.role, "developer");
    assert.equal(evidence.role, "user");
    const payload = JSON.parse(evidence.content);
    assert.equal(payload.sermon, input.sermon);
    assert.equal(payload.passageText, input.passageText);
    assert.deepEqual(payload.criteria, criteria);
  }
});
