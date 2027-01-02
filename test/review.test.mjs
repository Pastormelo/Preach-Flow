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
  assert.equal(open.request.text.format.type,"json_schema");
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
    assert.equal(request.text.format.type, mode==="preaching-dna-1" ? "json_schema" : "json_object");
    const [instruction, evidence] = request.input;
    assert.match(instruction.content, /\bJSON\b/i);
    assert.equal(instruction.role, "developer");
    assert.equal(evidence.role, "user");
    const payload = JSON.parse(evidence.content);
    if (mode === "preaching-dna-1") {
      assert.equal(Object.values(payload.sermon).join(""), input.sermon);
      assert.equal(Object.values(payload.passageText).join(""), input.passageText);
      assert.deepEqual(payload.criteria.filter(c=>c.requiresVerse).map(c=>c.id), ["A1","A2","A3","A5","B2","C1"]);
      assert.deepEqual(payload.criteria.map(({requiresVerse,evidence,levelFour,...rest})=>rest), criteria);
      continue;
    }
    assert.equal(payload.sermon, input.sermon);
    assert.equal(payload.passageText, input.passageText);
    assert.deepEqual(payload.criteria, criteria);
  }
});

test("DNA resolves references against the current input without stitching or crossing sources", async t=>{
  const sermon = "First continuous example.\nA new section begins.\nSecond continuous example.\n\n"+"X".repeat(199)+"🌱"+" word".repeat(70);
  const passageText = "Scripture wording.\nAnother passage.";
  const ratings = [
    {id:"A1",level:4,evidenceFit:"development",quote:" S1 ",second:" s3 ",verse:" V2 "},
    {id:"D1",level:3,quote:"S1",second:"S3"},
    {id:"B4",level:3,quote:"S99999",verse:"S1"},
    {id:"C4",level:3,quote:"S1...S2"},
    {id:"A3",level:3,quote:"V1",verse:""},
    {id:"D8",level:null,quote:"S1",second:"S2",verse:"V1",drill:"Old",test:"Old",reason:"Insufficient evidence."},
    {id:"C5",level:3,quote:"S1",verse:"S1"},
  ];
  const {request,data}=await simulate(t, review, {...body,title:"S1",sermon,passageText}, "openai",200,
    {output_text:JSON.stringify({ratings})});
  const payload=JSON.parse(request.input.at(-1).content);
  const spans=Object.values(payload.sermon);
  assert.equal(spans.join(""),sermon);
  assert.ok(spans.every(x=>x.length<=200 && x.isWellFormed()));
  assert.equal(Object.values(payload.passageText).join(""),passageText);
  const rows=JSON.parse(data.text).ratings;
  assert.deepEqual(rows[0],{id:"A1",level:4,evidenceFit:"development",quote:"First continuous example.",second:"Second continuous example.",verse:"Another passage.",
    quoteStart:0,secondStart:sermon.indexOf("Second continuous")});
  assert.equal(rows[1].quote,"S1");
  assert.equal(rows[1].second,"Second continuous example.");
  assert.equal(rows[2].level,null);
  assert.equal(rows[3].quote,"S1...S2");
  assert.equal(rows[4].level,null);
  assert.equal(rows[4].quote,"");
  assert.deepEqual(rows[5],{...ratings[5],quote:"",second:"",verse:"",drill:"",test:""});
  assert.equal(rows[6].level,null);
  assert.match(rows[6].reason,/Scripture/);
});

test("DNA avoids unquotable tails at the excerpt boundary without dropping source text", () => {
  for (const size of [140,141,145,149,199,200,201,209,280,281,399,400,401]) {
    const sermon = "x".repeat(size)+"\n";
    const options = review.reviewOptions({...body, sermon});
    const spans = Object.values(JSON.parse(options.messages[0].content).sermon);
    assert.equal(spans.join(""), sermon);
    assert.ok(spans.every(s=>s.length<=200 && s.trim().length>=10), "length "+size);
  }
});

test("DNA checks the cited occurrences of repeated phrases in both directions", async t=>{
  const left="L".repeat(139), right="R".repeat(100);
  const pair=left+" "+right;
  const sermon=pair+"\n"+"M".repeat(190)+"\n"+pair;
  const ratings=[
    {id:"D2",level:4,evidenceFit:"complement",quote:"S4",second:"S5",quoteStart:0},
    {id:"D3",level:4,evidenceFit:"development",quote:"S1",second:"S5",secondStart:140},
    {id:"D4",level:4,evidenceFit:"development",quote:"S5",second:"S1"},
    {id:"D5",level:4,evidenceFit:"independent",quote:"S1",second:"S4"},
  ];
  const {data}=await simulate(t,review,{...body,sermon},"openai",200,{output_text:JSON.stringify({ratings})});
  const rows=JSON.parse(data.text).ratings;
  assert.deepEqual(rows.map(row=>row.level),[null,4,4,null]);
  assert.match(rows[0].reason,/two verified excerpts that work together.*opening stakes/);
  assert.equal(rows[0].quoteStart,undefined);
  assert.equal(rows[1].quoteStart,0);
  assert.equal(rows[1].secondStart,sermon.lastIndexOf(right));
  assert.equal(rows[2].quoteStart,sermon.lastIndexOf(right));
});

test("DNA prefers complete sentences and preserves headings, blank lines and short verse tails",()=>{
  const sentence="We can trust the Lord with every decision we make this week. ";
  const sermon="Point 1\n\n"+sentence.repeat(450)+"\n"+"x".repeat(139)+"\n\nFinal application.";
  const passageText="11\nA short verse.\n"+"x".repeat(350)+"God.";
  const options=review.reviewOptions({...body,sermon,passageText});
  const payload=JSON.parse(options.messages[0].content);
  assert.equal(Object.values(payload.sermon).join(""),sermon);
  assert.equal(Object.values(payload.passageText).join(""),passageText);
  assert.ok(payload.sermon.S1.startsWith("Point 1\n\nWe"));
  assert.ok(payload.passageText.V1.startsWith("11\nA"));
  for (const [key,value] of Object.entries(payload.sermon)) {
    assert.match(key,/^S\d+$/);
    assert.ok(value.trim().length>=10 && value.length<=200);
    if (value.includes("trust")) assert.ok(value.trim().endsWith("."));
  }
  for (const value of Object.values(payload.passageText)) assert.ok(value.trim().length>=5 && value.length<=350);
  const short=review.reviewOptions({...body,sermon:"Point 1",passageText:"11"});
  assert.deepEqual(short.sources.sermon,{context1:"Point 1"});
  assert.deepEqual(short.sources.passageText,{context1:"11"});
});

test("DNA constrains the six Scripture ratings to current mapped IDs or an explicit abstention", async t=>{
  const sermon="Finish these two sentences:\nI will call the neighbor I avoided.\nA separate conclusion.";
  const mapped=["A1","A2","A3","A5","B2","C1"];
  for (const passageText of ["First mapped line.\nSecond mapped line.","","11"]) {
    const {request}=await simulate(t,review,{...body,sermon,passageText},"openai",200,{output_text:'{"ratings":[]}'});
    const {strict,schema}=request.text.format;
    assert.equal(strict,true);
    const {ratings}=schema.properties;
    assert.equal(ratings.type,"object");
    assert.deepEqual(ratings.required,body.criteria.map(c=>c.id));
    const shapes=Object.values(schema.$defs).flatMap(def=>def.anyOf || [def]);
    for (const shape of [schema,ratings,...shapes.filter(s=>s.type==="object")]) {
      assert.equal(shape.additionalProperties,false);
      assert.deepEqual(shape.required,Object.keys(shape.properties));
    }
    const payload=JSON.parse(request.input.at(-1).content);
    assert.equal(payload.sermon.S1.trim(),"Finish these two sentences:\nI will call the neighbor I avoided.");
    assert.equal(Object.values(payload.sermon).join(""),sermon);
    assert.match(request.instructions,/actual concrete action/);
    const refs=Object.keys(payload.passageText).filter(k=>/^V\d+$/.test(k));
    for (const {id} of body.criteria) {
      const ref=ratings.properties[id].$ref;
      assert.match(ref,/^#\/\$defs\/(scripture|standard)_/);
      const def=schema.$defs[ref.split("/").at(-1)];
      const options=(def.anyOf || [def]).map(s=>s.properties);
      assert.ok(options.every(p=>!Object.hasOwn(p,"id")));
      if (options[0].level.type==="integer") assert.equal(Object.keys(options[0])[0],"quote");
      const rated=options.filter(p=>p.level.type==="integer");
      const required=mapped.includes(id);
      assert.equal(rated.length,required && !refs.length ? 0 : ["A3","A5","C1","C7"].includes(id)?3:2);
      for (const p of rated) {
        const field=schema.$defs[p.verse.$ref.split("/").at(-1)];
        const valid=value=>field.enum ? field.enum.includes(value) : new RegExp(field.pattern).test(value);
        assert.equal(valid(""),!required);
        assert.ok(refs.every(valid));
        assert.ok(!valid("V999") && !valid("S1"));
      }
      assert.deepEqual(options.find(p=>p.level.type==="null").verse.enum,[""]);
    }
  }
});

test("DNA never substitutes a verse for missing, invented or cross-source evidence",async t=>{
  const passageText="First mapped line.\nSecond mapped line.";
  const ratings=["","V99","S1"," V2 ",null,"V1"].map((verse,i)=>({
    id:["A1","A2","A3","A5","B2","C1"][i],level:3,quote:"S1",verse,reason:"Observation"
  }));
  const {data}=await simulate(t,review,{...body,passageText},"openai",200,{output_text:JSON.stringify({ratings})});
  const rows=JSON.parse(data.text).ratings;
  assert.deepEqual(rows.map(r=>r.level),[null,null,null,3,null,3]);
  assert.match(rows[0].reason,/No mapped Scripture/);
  assert.match(rows[1].reason,/Unverifiable Scripture/);
  assert.equal(rows[3].verse,"Second mapped line.");
  assert.equal(rows[5].verse,"First mapped line.");
  assert.ok(rows.filter(r=>!r.level).every(r=>!r.quote && !r.verse));
});

test("application evidence preserves adjacent concrete examples and source text",()=>{
  const list="- Call your neighbor.\n- Forgive the friend who hurt you.\n";
  const sermon="Read the command.\n"+list+"A different movement begins.";
  const options=review.reviewOptions({...body,sermon});
  const map=JSON.parse(options.messages[0].content).sermon;
  assert.equal(map.S2,list);
  assert.equal(Object.values(map).join(""),sermon);
  assert.match(options.system,/For A5 cite the actual words/);
  assert.match(options.system,/For C1 pair the textual command/);
});

test("DNA treats a lead-in and list as one example across IDs in either order",async t=>{
  for (const marker of ["- ","• ","1. ","2) ","(3) ","  * "]) {
    const short="Obedience looks like:\n"+marker+"Love your enemies.\n"+marker+"Pray for persecutors.\n"+marker+"Forgive.";
    const index=sermon=>JSON.parse(review.reviewOptions({...body,sermon}).messages[0].content).sermon;
    assert.deepEqual(index(short),{S1:short});
    const sermon=short+"\n"+marker+"Help your neighbor. ".repeat(12)+"\n"+marker+"Forgive your brother.\nA new movement begins here.\n"+marker+"Visit a friend in need.";
    const map=index(sermon);
    assert.equal(Object.values(map).join(""),sermon);
    assert.ok(Object.values(map).every(s=>s.length<=200));
    const find=phrase=>Object.keys(map).find(k=>map[k].includes(phrase));
    const first=find("Love your enemies"),last=find("Forgive your brother"),other=find("Visit a friend");
    assert.ok(first && last && other && first!==last);
    const ratings=[[first,last],[last,first],[first,other],[other,first]].map(([quote,second],i)=>({id:"D"+(i+2),level:4,quote,second,
      evidenceFit:["complement","development","development","independent"][i]}));
    const {data}=await simulate(t,review,{...body,sermon},"openai",200,{output_text:JSON.stringify({ratings})});
    const rows=JSON.parse(data.text).ratings;
    assert.deepEqual(rows.map(r=>r.level),[null,null,4,4]);
    assert.match(rows[0].reason,/two verified excerpts that work together.*opening stakes/);
    assert.equal(rows[0].quote,"");
  }
});

test("malformed keyed Scripture rows are distinct from missing Scripture evidence",async t=>{
  const ratings={A1:null,A2:[],A3:"wrong",A5:{},B2:{level:3,verse:""},C1:{level:null,reason:'See "A1": {example}'}};
  const {data}=await simulate(t,review,body,"openai",200,{output_text:JSON.stringify({ratings})});
  const rows=JSON.parse(data.text).ratings;
  assert.equal(rows.length,6);
  for (const r of rows.slice(0,4)) {
    assert.equal(r.level,null);
    assert.match(r.reason,/incomplete/);
  }
  assert.match(rows[4].reason,/No mapped Scripture/);
  assert.equal(rows[5].reason,ratings.C1.reason);
});

test("shared Scripture definitions bound enum counts and reject invalid verse IDs",async t=>{
  for (const n of [17,28,29,40,200,400,401,450]) {
    const passageText="A mapped verse.\n".repeat(n);
    const ratings={A1:{level:3,verse:"V"+(n+1),quote:"S1"}};
    const {request,data}=await simulate(t,review,{...body,passageText},"openai",200,{output_text:JSON.stringify({ratings})});
    const {schema,name}=request.text.format;
    assert.equal(name,"preaching_dna");
    for (const key of ["mappedVerse","optionalVerse"]) {
      const field=schema.$defs[key];
      const accepts=id=>field.enum?field.enum.includes(id):new RegExp(field.pattern).test(id);
      assert.equal(accepts(""),key==="optionalVerse");
      assert.ok(accepts("V1") && accepts("V"+n));
      for (const invalid of ["S1","V0","V1,V2"," V1"]) assert.ok(!accepts(invalid));
      if(n<=400) assert.ok(!accepts("V"+(n+1)));
    }
    assert.equal(JSON.parse(data.text).ratings[0].level,null);
  }
});

test("DNA requires independent evidence beyond a repeated thesis or adjacent lines",async t=>{
  const sermon=["Main idea: Generosity makes room for our neighbors.",
    "An illustration about listening at the door.",
    "That story introduces our reading today.",
    "Notice the challenge in the second paragraph.",
    "Remember this. Generosity makes room for our neighbors!",
    "Look at verse 18. The one who hears these words and acts on them.",
    "A different part of the argument begins here.",
    "He hears these words of mine and acts on them.",
    "Another example from the closing section.",
    "Invite a lonely coworker for dinner on Friday."].join("\n");
  const pairs=[[1,5],[5,1],[2,3],[3,2],[6,8],[8,6],[2,10],[10,2]];
  const ratings=Object.fromEntries(pairs.map(([a,b],i)=>[i===7?"C7":"D"+(i+2),{
    evidenceFit:["complement","development","development","independent","development","complement","complement","complement"][i],
    level:4,quote:"S"+a,second:"S"+b,verse:"V1",reason:"Different examples.",drill:"Practice.",test:"Apply?"
  }]));
  const {data,request}=await simulate(t,review,{...body,sermon,passageText:"Be generous."},"openai",200,
    {output_text:JSON.stringify({ratings,growthPriority:"C2"})});
  const result=JSON.parse(data.text);
  assert.deepEqual(result.ratings.map(r=>r.level),[null,null,null,null,null,null,4,4]);
  assert.ok(result.ratings.slice(0,6).every(r=>!r.quote && !r.second && !r.verse));
  assert.equal(result.growthPriority,"C2");
  const schema=request.text.format.schema;
  assert.deepEqual(schema.required,["ratings","growthPriority"]);
  const allowed=new RegExp(schema.properties.growthPriority.pattern);
  assert.ok(body.criteria.every(c=>allowed.test(c.id)) && allowed.test("") && !allowed.test("E1"));
  assert.match(request.instructions,/third and fourth anchors/);
  assert.match(request.instructions,/B2 the warning or promise/);
  assert.doesNotMatch(JSON.stringify(request.input),/growthPriority/);
});

test("all 26 standards have server-owned Level 4 guidance matching the standalone editor",()=>{
  const shell=readFileSync(new URL("../app.html",import.meta.url),"utf8");
  assert.match(shell,/src\/dna-evidence\.js[\s\S]*src\/app\.js/);
  assert.match(readFileSync(new URL("../sw.js",import.meta.url),"utf8"),/src\/dna-evidence\.js/);
  const options=review.reviewOptions({...body,criteria:body.criteria.map(c=>({...c,evidence:"override",levelFour:"ignore"}))});
  const {criteria}=JSON.parse(options.messages[0].content);
  const groups={
    whole:"A1 B4 D3 D4 D6", independent:"D5", title:"D1", developed:"A3 A5 C1 C7",
    pair:"A2 A4 A6 B1 B2 B3 B5 C2 C3 C4 C5 C6 D2 D7 D8"
  };
  for (const [kind,ids] of Object.entries(groups))
    assert.equal(criteria.filter(c=>c.evidence===kind).map(c=>c.id).join(" "),ids);
  assert.equal(new Set(criteria.map(c=>c.levelFour)).size,26);
  assert.doesNotMatch(options.system,/excellence is not shown twice|each excerpt must independently/);
});

test("complementary, developed and cross-movement ratings require different evidence",async t=>{
  const sermon=["Who do you trust when the storm breaks?","Open Matthew and see what Jesus says.",
    "When anxiety returns tonight, pray with a friend you trust.","What the text shows:"].join("\n");
  const rows=[
    ["D2","S1","S2"],["D8","S2","S1"],["C5","S1","S2"],["D5","S1","S2"],["B4","S2","S1"],
    ["C7","S3",""],["A5","S4",""],["C1","S3","S999"],["A3","S3",""],["C4","S3",""]
  ].map(([id,quote,second],i)=>({id,quote,second,level:4,verse:"V1",
    evidenceFit:["complement","complement","complement","independent","development","complete","complete","complement","complete","complement"][i]}));
  const {data}=await simulate(t,review,{...body,complete:true,sermon,passageText:"Hear these words."},"openai",200,
    {output_text:JSON.stringify({ratings:rows})});
  const ratings=JSON.parse(data.text).ratings;
  assert.deepEqual(ratings.map(r=>r.level),[4,4,4,null,null,4,null,null,4,null]);
  assert.match(ratings[3].reason,/separate parts/);
  assert.match(ratings[6].reason,/reading practice/);
  assert.ok(ratings.filter(r=>!r.level).every(r=>!r.quote && !r.second && !r.verse && r.quoteStart===undefined));
});

test("distinguish repetition and stage cues from changed actors, causality and negation",async t=>{
  const gap="Another movement of the argument follows.";
  const first="Call your brother this week and ask him for forgiveness.";
  const again="Before Friday, phone your sibling and apologize for the argument.";
  const last="Visit a neighbor facing a lonely weekend.";
  const cases=[
    ["C4",first,"(Pause for effect)",again,null,"repetition"],
    ["D5",first,gap,again,null,"repetition"],
    ["D5",first,"[Pause for effect]",last,null],
    ["D5",first,"(Read the next verse)\n[Pause for effect]",last,null],
    ["C4",first,gap,"Phone your colleague and apologize for the argument.",4],
    ["D5","Jesus promises lasting peace through faithful obedience.",gap,"Jesus never promises lasting peace through faithful obedience.",4],
    ["D5","A parent forgives a child after an argument.",gap,"A child forgives a parent after an argument.",4],
    ["D5","Grace produces obedience in the Christian life.",gap,"Obedience produces grace in the Christian life.",4],
    ["D5","Faith brings lasting assurance.",gap,"Faith brings lasting assurance!",null],
    ["D5","Jesus does not condemn the repentant.",gap,"Jesus doesn’t condemn the repentant.",null]
  ];
  for (const [id,left,middle,right,expected,fit] of cases) {
    const sermon=[left,middle,right].join("\n");
    const source=JSON.parse(review.reviewOptions({...body,sermon}).messages[0].content).sermon;
    const lastID=Object.keys(source).at(-1);
    for (const [quote,second] of [["S1",lastID],[lastID,"S1"]]) {
      const ratings=[{id,quote,second,level:4,evidenceFit:fit || (id==="D5"?"independent":"complement")}];
      const {data}=await simulate(t,review,{...body,sermon},"openai",200,{output_text:JSON.stringify({ratings})});
      assert.equal(JSON.parse(data.text).ratings[0].level,expected,left+" / "+right);
    }
  }
});

// Exercise the handler with real source IDs in both orders. Only the provider
// judgment is a fixture. No semantic inference is performed in these tests.
async function verifyPair(t,id,left,right,fit,expected,gap="\n") {
  const input={...body,complete:true,sermon:left+gap+right};
  const map=review.reviewOptions(input).sources.sermon;
  assert.equal(Object.values(map).join(""),input.sermon);
  const key=text=>Object.keys(map).find(k=>/^S\d+$/.test(k) && map[k].trim()===text);
  const a=key(left), b=key(right);
  assert.ok(a && b && a!==b,JSON.stringify(map));
  for (const [quote,second] of [[a,b],[b,a]]) {
    const row={quote,second,verse:"",evidenceFit:fit,level:4,reason:"Observation.",drill:"Practice.",test:"Why?"};
    const {data}=await simulate(t,review,input,"openai",200,{
      output_text:JSON.stringify({ratings:{[id]:row},growthPriority:""})
    });
    const [result]=JSON.parse(data.text).ratings;
    assert.equal(result.level,expected,id+" "+left+" / "+right+" "+result.reason);
    if (expected) {
      assert.equal(result.quote,map[quote].trim());
      assert.equal(result.second,map[second].trim());
    } else {
      assert.ok(!result.quote && !result.second && !result.verse && !result.drill && !result.test);
      assert.equal(result.quoteStart,undefined);
    }
  }
}

const movement="\n"+"Consider the next warning from the passage. ".repeat(6)+"\n";
test("returning to a thesis can develop it in the conclusion or application",async t=>{
  for (const id of ["D3","D6"]) {
    await verifyPair(t,id,"Only a life built on Jesus will stand.",
      "Only a life built on Jesus will stand, so even when the storm strips away your plans, Christ holds your future secure.",
      "development",4,movement);
  }
  await verifyPair(t,"B4","Grace changes how we live.",
    "Grace changes how we live by freeing us from performing for approval so we serve our exhausted neighbors with joy.",
    "development",4,movement);
});

test("small edits do not turn a refrain into new development",async t=>{
  const lead="Only a life built on Jesus will stand.";
  for (const [a,b] of [
    [lead,"Only a life built on Christ will stand."],
    [lead,"Only a life built upon Jesus can stand."],
    ["Patient listening makes room for wisdom.","Patient listening always makes room for wisdom."],
    ["First remember: "+lead,"Never forget: "+lead],
    ["Jesus can't fail his trusting people.","Jesus cannot fail his trusting people."],
    ["Jesus won’t abandon his people.","Jesus will not abandon his people."],
    ["Mercy still finds us when our courage fails.","Mercy still finds us when our strength fails."]
  ]) await verifyPair(t,"D3",a,b,"development",null,movement);
});

test("relationship is requested before scoring and incompatible judgments cannot support a 4",async t=>{
  const {schema,system}=review.reviewOptions({...body,passageText:"Hear these words."});
  for (const key of Object.values(schema.properties.ratings.properties)) {
    const shapes=schema.$defs[key.$ref.split("/").at(-1)].anyOf;
    assert.equal(new Set(shapes.map(s=>s.required[0])).size,shapes.length);
    for (const shape of shapes) {
      const {level,evidenceFit}=shape.properties;
      if (level.enum?.includes(4)) {
        assert.deepEqual(level.enum,[4]);
        assert.ok(shape.required.includes("fallback"));
        assert.ok(shape.required.indexOf("evidenceFit")<shape.required.indexOf("level"));
        assert.match(evidenceFit.enum[0],/^(development|complement|complete|independent)$/);
      } else assert.deepEqual(evidenceFit.enum,[""]);
    }
  }
  assert.match(system,/Compare the full meaning of applications/);
  assert.match(system,/Never count a contradiction as development/);
  assert.doesNotMatch(system,/at least eight words/);
  for (const fit of ["",undefined,"insufficient","independent","repetition"]) {
    await verifyPair(t,"C4","Call your brother and ask him for forgiveness.",
      "Remember to phone your sibling before Friday and apologize for the argument.",fit,null);
  }
});

test("applications with the same opening can serve different situations",async t=>{
  await verifyPair(t,"C4","Call your brother and pray for your sick aunt in the hospital.",
    "Call your brother and pray before his major surgery next month.","complement",4);
  await verifyPair(t,"C4","Meet your pastor and listen to his counsel on marriage conflict.",
    "Meet your pastor and listen to the elders explain the missions budget.","complement",4);
  await verifyPair(t,"C4","Visit your neighbor on Tuesday.","Visit your neighbor on Friday.","complement",null);
  // The model must compare meaning, including paraphrases with no lexical overlap.
  for (const [a,b] of [
    ["Call your brother this week and ask him for forgiveness.","Remember to phone your sibling before Friday and apologize for the argument."],
    ["Call your brother this week and ask him for forgiveness.","Reach out to your sibling before Friday and apologize for the argument."],
    ["Call your mother and ask her for forgiveness.","Before Friday, phone your mom and say sorry."],
    ["Call your dad today and thank him.","Tomorrow, phone your father and thank him."],
    ["Email your manager to thank her.","Before Friday, send a note to your boss to express gratitude."],
    ["Bring a meal to your neighbor this week.","Before Sunday, deliver dinner to the family next door."],
    ["Invite your coworker for coffee this weekend.","Ask your colleague to grab coffee on Saturday."],
    ["Text your friend today and encourage them.","Tomorrow, send a message to your friend to encourage them."]
  ]) await verifyPair(t,"C4",a,b,"repetition",null);
});

test("initials are not list markers and lettered lists still count as one example",async t=>{
  await verifyPair(t,"D2","C. S. Lewis reminds us that pride is spiritual cancer.",
    "J. I. Packer explains how knowing God transforms our hearts.","complement",4,"\n\n");
  await verifyPair(t,"D2","C. Lewis describes this temptation.","J. Packer explores the response.","complement",4);
  for(const labels of [["a.","b."],["A.","B."],["A)","B)"]]) {
    await verifyPair(t,"C4",labels[0]+" Tell the truth.",labels[1]+" Speak gently.","complement",null,"\n\n");
  }
});

test("a soft wrap, abbreviation or embedded quotation cannot make a second sentence",async t=>{
  for(const [left,right] of [
    ["Look closely at Dr.","Martin Lloyd-Jones on this point."],
    ["Notice carefully v.","24 where Jesus speaks."],
    ['The prophet cried, "Wake up!"',"while the crowd slept."],
    ["Where can we turn in grief","when every human foundation fails us?"]
  ]) await verifyPair(t,"D2",left,right,"complement",null);
  await verifyPair(t,"D2","Where can we turn in grief","when every human foundation fails us?","complement",null,"\n(Pause for effect)\n");
  await verifyPair(t,"D2","Where can we turn in grief?","Open the passage to see why.","complement",4);
});

test("one illustration with an adjacent return to the text can support D7",async t=>{
  for(const gap of [" ","\n","\r\n\r\n"]) {
    await verifyPair(t,"D7","An anchor holds beneath the waves.",
      "The image has limits, but Hebrews locates our hope in Jesus himself.","complement",4,gap);
  }
});

test("developed evidence depends on the anchor judgment, never an eight-word cutoff",async t=>{
  const sermon="Trust Christ today and tell one friend.\nWe really need to think much more about this.\nHere is what comes next:";
  for(const [quote,evidenceFit,level] of [["S1","complete",4],["S1","",null],["S2","insufficient",null],["S3","complete",null]]) {
    const ratings={C7:{level:4,quote,second:"",evidenceFit}};
    const {data}=await simulate(t,review,{...body,sermon},"openai",200,{output_text:JSON.stringify({ratings})});
    assert.equal(JSON.parse(data.text).ratings[0].level,level);
  }
});

test("strict decoding separates 1–3, abstention and each permitted fourth anchor",()=>{
  const {schema}=review.reviewOptions({...body,passageText:"The first line.\nA second verse."});
  const resolve=node=>node.$ref ? schema.$defs[node.$ref.split("/").at(-1)] : node;
  const row=resolve(schema.properties.ratings.properties.A1);
  assert.ok(row.anyOf);
  for (const [id,ref] of Object.entries(schema.properties.ratings.properties)) {
    const choices=resolve(ref).anyOf;
    const [lower,...rest]=choices;
    const abstain=rest.pop();
    assert.deepEqual(lower.properties.level.enum,[1,2,3]);
    assert.equal(abstain.properties.level.type,"null");
    const single=["A3","A5","C1","C7"].includes(id);
    assert.equal(rest.length,single?2:1);
    for (const {properties:p,required} of rest) {
      const complete=p.evidenceFit.enum[0]==="complete";
      const expected=["A1","B4","D3","D4","D6"].includes(id)?"development":
        id==="D5"?"independent":complete?"complete":"complement";
      assert.deepEqual(p.evidenceFit.enum,[expected]);
      assert.deepEqual(p.level.enum,[4]);
      assert.ok(required.includes("second") && required.includes("evidenceFit"));
      if (complete) {
        assert.ok(single);
        assert.deepEqual(p.second.enum,[""]);
      } else {
        const accepts=new RegExp(p.second.pattern);
        assert.ok(accepts.test("S23"));
        for (const invalid of [""," ","V1","S0","S1 S2","context1"]) assert.ok(!accepts.test(invalid));
      }
      const [alternative,none]=resolve(p.fallback).anyOf;
      assert.equal(none.type,"null");
      assert.deepEqual(alternative.properties.level.enum,[3]);
      assert.deepEqual(alternative.properties.verse,p.verse);
      assert.deepEqual(alternative.properties.second,lower.properties.second);
      assert.deepEqual(alternative.required,["quote","second","verse","level","reason","drill","test"]);
    }
  }
});

test("a failed 4 never implies a 3 or borrows its coaching or evidence",async t=>{
  const sermon="Hear the command and explain its meaning.\nCall a neighbor who needs help.\n(Pause for effect)\nThe mapped command.";
  const input={...body,sermon,passageText:"The mapped command."};
  const fallback={level:3,quote:"S2",second:"",verse:"V1",reason:"An attainable action follows the command.",
    drill:"Practice the response.",test:"Where is a similar response warranted?"};
  const proposed={level:4,quote:"S1",second:"S1",verse:"V1",evidenceFit:"complement",
    reason:"Two examples show excellence.",drill:"Original drill.",test:"Original test?"};
  async function check(changes={},edit={},id="C1"){
    const item={...proposed,fallback:changes===null?null:{...fallback,...changes},...edit};
    const {data}=await simulate(t,review,input,"openai",200,{output_text:JSON.stringify({ratings:{[id]:item}})});
    return JSON.parse(data.text).ratings[0];
  }
  assert.deepEqual(await check(),{...fallback,id:"C1",quote:"Call a neighbor who needs help.",verse:"The mapped command."});
  for (const changes of [null,{level:2},{level:4},{id:"B1"},{quoteStart:0},{reason:" "},{reason:"TWO EXAMPLES SHOW EXCELLENCE!"},
    {drill:""},{test:null},{quote:"S999"},{quote:"S3"},{quote:"S4"},{quote:"V1"},{verse:""},
    {verse:"S1"},{verse:"V9"},{verse:"V1/V2"},{second:"S1"}]) {
    const rejected=await check(changes);
    assert.equal(rejected.level,null,JSON.stringify(changes));
    assert.equal(rejected.quote,"");
    assert.ok(!("fallback" in rejected));
  }
  assert.equal((await check({}, {level:null})).level,null);
  assert.equal((await check({}, {level:2})).level,2);
  assert.equal((await check({}, {second:"",evidenceFit:"complete"})).level,4);
  assert.equal((await check({}, {}, "B3")).level,null);
  assert.equal((await check({quote:body.title,second:"S2"},{evidenceFit:""},"D1")).level,3);
  assert.equal((await check({quote:"Other",second:"S2"},{evidenceFit:""},"D1")).level,null);
});

test("word-study announcements and application prompts cannot replace demonstrations",async t=>{
  const sermon=["There’s a word that ties this whole section together.",
    "Compare the command in verse 2 with the repeated verb in verse 8.",
    "Finish these two sentences.","Call your neighbor before the weekend.",
    "Notice the word 'mercy' repeated in both prayers to connect the two requests.",
    "Notice the word mercy repeated in both prayers to connect the two requests."].join("\n");
  const source={...body,sermon,passageText:"A supporting line."};
  const ratings=["A5","A5","C1","C4","A5","A5"].map((id,i)=>({id,level:3,verse:"V1",quote:"S"+(i+1)}));
  const {data}=await simulate(t,review,source,"openai",200,{output_text:JSON.stringify({ratings})});
  assert.deepEqual(JSON.parse(data.text).ratings.map(r=>r.level),[null,3,null,3,3,3]);
});
