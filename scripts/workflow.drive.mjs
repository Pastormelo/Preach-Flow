import {fifthInput,replayFifth} from "./fifth-replay.mjs";
// Local regression check. Install jsdom as a development-only tool to run it.
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {JSDOM} from "jsdom";
import reviewHandler from "../api/review.js";
const criterion={id:"bigidea",label:"One main idea",anchors:["a","b","c","d"]};
const input={mode:"manuscript-1",sermon:"The manuscript.",passage:"James 1",criteria:[criterion]};
const options=reviewHandler.reviewOptions({...input,self:1,listener:"PRIVATE",history:"PRIVATE"});
assert.doesNotMatch(JSON.stringify(options),/PRIVATE/);
assert.equal(JSON.parse(options.messages[0].content).sermon,input.sermon);
assert.match(options.system,/MANUSCRIPT ASSESSMENT/);
assert.throws(()=>reviewHandler.reviewOptions({...input,sermon:" "}));
assert.match(reviewHandler.reviewOptions({sermon:"A prior client"}).messages[0].content,/A prior client/);
const script=readFileSync("src/dna-evidence.js","utf8")+"\n"+readFileSync("src/app.js","utf8");
const dom=new JSDOM('<div id="app"></div>',{runScripts:"outside-only",url:"http://localhost/app",pretendToBeVisual:true});
const w=dom.window,d=w.document,errors=[];
w.addEventListener("error",e=>errors.push(e.message));
w.scrollTo=()=>{};w.HTMLElement.prototype.scrollIntoView=()=>{};
w.HTMLDialogElement.prototype.showModal=function(){this.open=true};
w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event("close"));};
w.fetch=async()=>({json:async()=>({}),ok:true});
w.confirm=()=>true;w.alert=msg=>{throw Error(msg);};
const $=sel=>{const el=d.querySelector(sel);if(!el)throw Error("Missing "+sel+" on "+d.body.textContent.trim().slice(0,150));return el;};
const act=(name,sel="")=>$('[data-action="'+name+'"]'+sel).click();
const tab=i=>act("flow-stage",'[data-index="'+i+'"]');
const fill=(sel,x)=>{const el=$(sel);el.value=x;el.dispatchEvent(new w.Event("input",{bubbles:true}));};
const view=name=>{w.__pf.state.view=name;w.__pf.render()};
const start=(ref,date,style)=>{
  view("home");act("new-sermon");fill("#new-passage",ref);fill("#new-date",date);fill("#new-format",style);fill("#new-series","Light");
  assert.equal($("#new-length").value,"42");assert.equal($("#flow-max").value,"45");
  $('[data-form="new-sermon"] button[type=submit]').click();
  assert.equal(d.querySelectorAll('.flow-stages button').length,4);
};
try {
  w.eval(script+'\nwindow.qa={dnaPriority,dnaSummary,parseAssessment,assessmentExcerpt,DNA_VERSION,initSupabase,accountKey,LAST_OWNER,mentorRow,saveMentors,reportResult,practiceEvidence,profileSummaryLines,getActive,librarySearchText,guessImportMeta,buildSharePayload,SHARE_KINDS,normalizeSermon,elapsed,timeAdvice,ui,render,phaseNoteText,manuscriptPhaseDef};');
  // Let the initial status and Bible picker requests settle before simulating input.
  await new Promise(resolve=>setImmediate(resolve));
  const qa=w.qa;
  // Exercise the actual grading boundary with synthetic evidence only.
  {
    const ids = [6,5,7,8].flatMap((size,i)=>Array.from({length:size},(_,j)=>"ABCD"[i]+(j+1)));
    const sermon = "The first movement.\nA second part.\n\nAn intervening discussion.\nAnother movement starts here.";
    const source = {mode:qa.DNA_VERSION, complete:true, title:"The gift", sermon,
      passage:"James 1", passageText:"A sample mapped passage.",
      criteria:ids.map(id=>({...criterion,id}))};
    const rows = ids.map(id=>({id,level:3,quote:"The first movement.",second:"",
      verse:["A1","A2","A3","A5","B2","C1"].includes(id)?source.passageText:"",
      drill:"Rehearse it.",test:"What changes?",reason:"Supported."}));
    // Replay the 20/26 failure through the actual API and report parser.
    const originalFetch=globalThis.fetch, originalEnv=process.env;
    try {
      process.env={AI_PROVIDER:"openai",AI_API_KEY:"fixture"};
      for (const scenario of ["unmapped","keyed","duplicate","duplicateKey","missing","unknown"]) {
        const mapped=scenario!=="unmapped";
        let calls=0, response;
        globalThis.fetch=async (_,init)=>{
          calls++;
          const request=JSON.parse(init.body);
          assert.equal(request.text.format.type,"json_schema");
          const payload=JSON.parse(request.input.at(-1).content);
          assert.equal(payload.passageText.V1,source.passageText);
          const ratings=payload.criteria.map(({id,requiresVerse},index)=>({
            ...rows[index],evidenceFit:"",quote:id==="D1"?source.title:"S1",second:id==="D1"?"S2":"",
            verse:requiresVerse && mapped?"V1":""
          }));
          const keyed=Object.fromEntries(ratings.reverse().map(({id,...value})=>[id,value]));
          if (scenario==="keyed") {
            Object.assign(keyed.D7,{level:4,quote:"S1",second:"S2",evidenceFit:"complement"});
            Object.assign(keyed.C7,{level:4,quote:"S4",second:"",evidenceFit:"complete"});
          }
          if (scenario==="missing") delete keyed.D8;
          if (scenario==="unknown") keyed.PRIVATE=keyed.D8;
          // Production failure: four repetitions of the six mapped rows plus A1 and A2.
          const six=["A1","A2","A3","A5","B2","C1"];
          const repeated=Array.from({length:26},(_,i)=>{
            const id=six[i%6];
            return {id,...keyed[id],level:i%6<3?3:4};
          });
          const output=scenario==="duplicate"?repeated:mapped?keyed:ratings;
          let output_text=JSON.stringify({ratings:output,growthPriority:""});
          if (scenario==="duplicateKey") output_text=output_text.replace('"ratings":{','"ratings":{"\\u00411":null,');
          return {ok:true,status:200,json:async()=>({output_text})};
        };
        await reviewHandler({method:"POST",headers:{},body:source},{
          status(code){assert.equal(code,200);return this;},json(data){response=data;}
        });
        assert.equal(calls,1);
        const parseResponse=()=>qa.parseAssessment(response.text,source,"C4",3,"revised");
        if (scenario==="duplicateKey") {
          assert.throws(parseResponse,{message:"Repeated standards: A1."});
          continue;
        }
        if (scenario==="duplicate") {
          assert.throws(parseResponse,/Missing standards: A4, A6, B1, B3, B4, B5, C2, C3, C4, C5, C6, C7, D1, D2, D3, D4, D5, D6, D7, D8\. Repeated standards: A1, A2, A3, A5, B2, C1\./);
          continue;
        }
        if (scenario==="missing" || scenario==="unknown") {
          assert.throws(parseResponse,{message:scenario==="missing"?"Missing standards: D8.":"The reply included an unknown standard."});
          continue;
        }
        const replay=parseResponse();
        if (scenario==="keyed") {
          assert.equal(replay.rows.find(r=>r.id==="D7").second,"A second part.");
          assert.equal(replay.rows.find(r=>r.id==="C7").level,4);
        }
        assert.deepEqual(Array.from(replay.rows,r=>r.id),ids);
        assert.equal(replay.rows.filter(r=>r.level).length,mapped?26:20);
        for (const r of replay.rows.filter(r=>["A1","A2","A3","A5","B2","C1"].includes(r.id))) {
          assert.equal(r.verse,mapped?source.passageText:"");
          if (!mapped) assert.match(r.reason,/No mapped Scripture/);
        }
      }
    } finally {
      globalThis.fetch=originalFetch;
      process.env=originalEnv;
    }
    console.log("PASS mocked handler to report, 20/26 without citations and 26/26 with verified mapped IDs");
    const set=(id,changes)=>Object.assign(rows.find(r=>r.id===id),
      changes.level===4 ? {evidenceFit:id==="D3" ? "development" : "complement"} : {},changes);
    set("D1",{quote:source.title,second:"The first movement."});
    for (const id of ["A2","A3"]) set(id,{verse:""});
    for (const id of ["A5","B2","B4","B5","C1","C4","C5","D2","D7"])
      set(id,{quote:"The first...A second part."});
    for (const id of ["A4","C7","D8"])
      set(id,{level:4,quote:"The first movement. A second part.",second:"Another movement starts here."});
    // Flattening the line break must not make a restatement a second example.
    set("D3",{level:4,quote:"A second part.",second:"The first movement. A second part."});
    const parse=()=>qa.parseAssessment(JSON.stringify({ratings:rows}),source,"C4",3,"first");
    const report=parse();
    assert.equal(report.rows.filter(r=>r.level).length,14);
    assert.equal(report.rows.find(r=>r.id==="A4").quote,"The first movement.\nA second part.");
    assert.match(report.rows.find(r=>r.id==="D3").reason,/two verified excerpts/);
    assert.match(report.rows.find(r=>r.id==="A2").reason,/Scripture citation/);
    source.sermon += "\nThe first\u00a0movement.";
    set("D3",{level:4,quote:"The first movement.",second:"The first\u00a0movement."});
    assert.equal(parse().rows.find(r=>r.id==="D3").level,null);
    const withheld=report.rows.find(r=>r.id==="C4");
    assert.equal(withheld.self,3);
    assert.equal(withheld.level,null);
    assert.equal(withheld.quote,"");
    assert.equal(qa.assessmentExcerpt("First line. Next line.","First line.\nNext line. First line.\tNext line.",10,140),"");
    assert.equal(qa.assessmentExcerpt("Take this step.","Take this other step.",10,140),"");
    assert.equal(qa.assessmentExcerpt("Take this step.","Take this step!",10,140),"");
    assert.equal(qa.assessmentExcerpt("Take this step.","Take"+" ".repeat(150)+"this step.",10,140),"");
    assert.equal(qa.assessmentExcerpt("One (test) + two.","One (test)\u00a0+ two.",10,140),"One (test)\u00a0+ two.");
    const row=id=>parse().rows.find(r=>r.id===id);
    source.title="God’s “Good” Gift";
    set("D1",{quote:"  God's   \"Good\" Gift  "});
    assert.equal(row("D1").quote,source.title);
    set("D1",{quote:"God's \"Good\" Gift!"});
    assert.equal(row("D1").level,null);
    set("C7",{level:null,quote:"S1",reason:"No explicit call to respond yet."});
    assert.equal(row("C7").reason,"No explicit call to respond yet.");
    assert.equal(row("C7").quote,"");
    const quote="A recurring refrain",second="followed by a response";
    const pair=quote+" "+second;
    source.sermon=pair+"\n"+sermon+"\n"+"x".repeat(180)+"\n"+pair;
    set("D3",{level:4,quote,second,quoteStart:0,secondStart:source.sermon.lastIndexOf(second)});
    assert.equal(row("D3").level,4);
    set("D3",{quoteStart:source.sermon.lastIndexOf(quote)});
    assert.equal(row("D3").level,null);
    set("D3",{quoteStart:1});
    assert.equal(row("D3").level,null);
    // Raw excerpts can start inside a bullet. Test both orders and a long gap.
    const left="Love your enemies.",right="Pray for persecutors.";
    set("C5",{level:3,quote:left});
    for (const [a,b] of [["- ","- "],["1. ","2) "],["• ","  * "],["(1) ","(2) "]]) {
      source.sermon="Obedience looks like:\n"+a+left+"\n"+b+right+"\n- Forgive.";
      for (const [quote,second] of [["Obedience looks like:\n"+a+left,b+right+"\n- Forgive."],[right,left],[left,right]]) {
        set("C1",{level:4,quote,second,verse:source.passageText});
        assert.match(row("C1").reason,/two verified excerpts/);
      }
      source.sermon=a+left+"\r\n\r\n  - "+"More detail. ".repeat(18)+"\r\n"+b+right;
      assert.equal(row("C1").level,null);
      source.sermon=a+left+"\nA separate movement begins here.\n"+b+right;
      assert.equal(row("C1").level,4);
    }
    source.sermon="Where can we turn when hope fades? Open John to see the answer.";
    set("C5",{level:3,quote:"Open John to see the answer."});
    set("D2",{level:4,quote:"Where can we turn when hope fades?",second:"Open John to see the answer."});
    assert.equal(row("D2").level,4);
    set("D2",{quote:"Where can we turn",second:"when hope fades?"});
    assert.equal(row("D2").level,null);
    // Fourth assessment replay, using substitute text for the private manuscript.
    const four = new Set(["A5","C5","C7","D1","D2","D3","D5","D7","D8"]);
    const primary="Main idea: Patient listening makes room for wisdom.";
    const echo="Remember this. Patient listening makes room for wisdom!";
    const start="The first story reveals the cost of haste.";
    const next="The letter opens with that same problem.";
    const end="Tomorrow, give your coworker time to finish speaking.";
    source.sermon=[primary,start,next,"Notice how the writer develops the command.",echo,end].join("\n");
    source.title="Who is listening?";
    source.passageText="Be quick to listen.\nBe slow to speak.";
    const replayRows=ids.map(id=>({id,level:four.has(id)?4:3,reason:"Supported.",drill:"Rehearse.",test:"What changes?",
      quote:id==="D1"?source.title:start,second:four.has(id)?end:"",
      evidenceFit:four.has(id)?({D3:"development",D5:"independent"}[id] || "complement"):"",
      verse:["A1","A2","A3","A5","B2","C1"].includes(id)?"Be quick to listen.":""}));
    const replay=(focus="C4",growthPriority="B2")=>qa.parseAssessment(JSON.stringify({ratings:replayRows,growthPriority}),source,focus,3,"revised");
    const priority=a=>qa.dnaPriority(a,qa.dnaSummary(a)).id;
    assert.equal(qa.dnaSummary(replay()).earned,69.25);
    assert.equal(priority(replay()),"B2");
    assert.equal(priority(replay("D3")),"B2");
    assert.equal(priority(replay("D3","D8")),"A1");
    const change=(id,edit)=>Object.assign(replayRows.find(r=>r.id===id),edit);
    change("D3",{quote:primary,second:echo});
    change("D2",{quote:start,second:next});
    change("A3",{reason:"The phrase “slow to speak” supplies the contrast."});
    change("B2",{quote:"24 Be quick to listen."});
    source.sermon+="\n24 Be quick to listen.";
    const guarded=replay();
    assert.equal(qa.dnaSummary(guarded).earned,62.25);
    assert.equal(qa.dnaSummary(guarded).covered,77);
    assert.equal(guarded.rows.find(r=>r.id==="D2").level,4);
    for(const id of ["D3","B2"]) assert.equal(guarded.rows.find(r=>r.id===id).level,null);
    assert.equal(guarded.rows.find(r=>r.id==="A3").checkVerse,true);
    assert.equal(priority(guarded),"A1");
    change("B3",{level:2});
    assert.equal(priority(replay()),"B3");
    // Use a literal response as well as the server's ID path. A malformed
    // second excerpt must never become a valid one-excerpt rating.
    const first="Call your brother this week and ask him for forgiveness.";
    const again="Before Friday, phone your sibling and apologize for the argument.";
    const contrast="A parent forgives a child after an argument.";
    const reversal="A child forgives a parent after an argument.";
    source.sermon=[first,"(Pause for effect)",again,contrast,"Consider a different relationship.",reversal].join("\n");
    change("C4",{level:4,quote:first,second:again,evidenceFit:"repetition"});
    change("D5",{level:4,quote:contrast,second:reversal});
    change("C7",{level:4,quote:first,second:"",evidenceFit:"complete"});
    const evidence=replay();
    assert.equal(evidence.rows.find(r=>r.id==="C4").level,null);
    assert.equal(evidence.rows.find(r=>r.id==="D5").level,4);
    assert.equal(evidence.rows.find(r=>r.id==="C7").level,4);
    change("C7",{second:"A fabricated response.",evidenceFit:"complement"});
    assert.equal(replay().rows.find(r=>r.id==="C7").level,null);
    // Verify literal fallbacks against the original text, without server offsets.
    const lead="Only a life built on Jesus will stand.";
    const close="Only a life built on Jesus will stand, so your plans may fall apart and you will still have hope.";
    const turn="Watch how this warning unfolds across the passage.";
    const control="The preacher speaks to the crowd.";
    change("C2",{quote:control});
    function check(id,a,b,fit,gap,expected) {
      source.sermon=[a+gap+b,control].join("\n");
      for (const [quote,second] of b?[[a,b],[b,a]]:[[a,""]]) {
        change(id,{level:4,quote,second,evidenceFit:fit});
        assert.equal(replay().rows.find(r=>r.id===id).level,expected,id+" "+a+" / "+b);
      }
    }
    const space="\n"+turn+"\n";
    check("D3",lead,close,"development",space,4);
    check("D3",lead,lead.replace("Jesus","Christ"),"development",space,null);
    check("D7","A storm exposes a cracked foundation.","The builder in Matthew shows us what it means to obey.","complement"," ",4);
    check("D2","Look closely at Dr.","Martin Lloyd-Jones on this point.","complement"," ",null);
    check("D2","Notice carefully v.","24 where Jesus speaks.","complement"," ",null);
    check("D2",'The prophet cried, "Wake up!"',"while the crowd slept.","complement"," ",null);
    check("D2","Where can we turn in grief","when every human foundation fails us?","complement","\n",null);
    check("D2","C. S. Lewis writes about pride.","J. I. Packer explains its danger.","complement","\n\n",4);
    check("C4","Call your brother and pray for your sick aunt in the hospital.","Call your brother and pray before his major surgery next month.","complement","\n",4);
    check("C7","Trust Christ today and tell one friend.","","complete","",4);
    check("C7","We really need to think much more about this.","","insufficient","",null);
    console.log("PASS fourth assessment score, repetition, adjacent lines, verse relevance and independent coaching");
    await replayFifth(qa,fifthInput(source.criteria));
    console.log("PASS 26-standard evidence replay, source recovery, ambiguity, omissions and self-rating isolation");
  }
  start("1 John 1:5-10","2030-06-09","No notes");
  const active=qa.getActive;
  assert.equal(active().draftBy,"2030-06-06");
  fill("#private-meditation","SECRET TEXT");fill("[data-study]","study phrase");
  tab(1);fill('[data-phase="aim"][data-key="burden"]',"God is light.");act("outline-add");fill('[data-action="outline-title"]',"Walk in the light");
  tab(2);assert.equal($('[data-action="phase-editor"]').textContent.trim(),"");
  const editor=$('[data-action="phase-editor"]');editor.innerHTML="<p>Opening</p><p>IF TIME: extra story</p><p>Final application</p>";
  editor.dispatchEvent(new w.Event("input",{bubbles:true}));
  assert.match(active().notes.manuscript,/Final application/);
  for(const kind of qa.SHARE_KINDS)assert.doesNotMatch(JSON.stringify(qa.buildSharePayload(active(),kind.key)),/SECRET TEXT/);
  tab(3);
  for(const cue of ["Opening","Closing"]){fill('.flow-cue-form [name=hint]',cue);fill('.flow-cue-form textarea',"My "+cue);$('.flow-cue-form button').click();}
  act('flow-weak');act('flow-weak-only');assert.match(d.body.textContent,/Cue 1 of 1/);
  act('pulpit-rescue');assert.match(d.body.textContent,/My Opening/);
  act('pulpit-aid','[data-aid=none]');assert.doesNotMatch(d.body.textContent,/SECRET TEXT|My Opening/);
  act('practice-toggle');qa.ui.pulpit.startedAt=new Date(Date.now()-13e3).toISOString();act('practice-toggle');
  assert.equal(qa.ui.practice.seconds,13);act('pulpit-exit');view('pulpit');assert.equal(qa.ui.practice.seconds,13);
  assert.equal(qa.ui.pulpit.aid,"none");act('pulpit-aid','[data-aid=text]');act('flow-optional');assert.doesNotMatch(d.body.textContent,/extra story|SECRET TEXT/);assert.match(d.body.textContent,/Final application/);
  assert.equal(qa.timeAdvice(active(),2520),"Target reached");assert.equal(qa.timeAdvice(active(),2700),"Limit reached");
  act('pulpit-exit');act('flow-guide');$('.pf-ws-grid');act('flow-guide');
  start("Psalm 23","2030-06-12","Detailed outline");assert.match(d.body.textContent,/Wednesday/i);assert.match(d.body.textContent,/Previous in series/);
  view('pulpit');assert.equal(qa.ui.practice.seconds,0);act('practice-toggle');qa.ui.pulpit.startedAt=new Date(Date.now()-2700000).toISOString();act('flow-finish');assert.equal(active().practice.lastSeconds,2700);
  for(const ref of ["John 1:1-5","1 John 1:5–10","John 4:1-15"])assert.equal(qa.guessImportMeta("2026-11-01 "+ref+" - Test.txt").passage,ref.replace("–","-"));
  const migrated=qa.normalizeSermon({notes:{meditation:"personal",manuscript:"lantern"}});
  assert.equal(migrated.reflections.meditation,"personal");assert.doesNotMatch(qa.librarySearchText(migrated),/personal/);assert.match(qa.librarySearchText(migrated),/lantern/);
  act('capture-open');fill('#pf-capture-body','flashlight');fill('#pf-capture-kind','Quotation');$('#pf-capture button[type=submit]').click();
  view('journal');fill('[data-action=notes-query]',"flashlight");assert.match(d.body.textContent,/1 match for/);
  assert.equal(d.querySelectorAll('[value=cue]').length,0);
  fill('[name=source]',"Page 8");$('[name=verified]').checked=true;act("flow-source");$('[value=cue]').click();
  assert.ok(active().delivery.memoryCues.some(c=>c.text.includes("flashlight")));
  act("open-account");assert.equal(d.querySelectorAll('[data-action=flow-mark]').length,4);
  assert.equal($('[data-action=flow-mark][aria-pressed=true]').textContent,"01 Open Word");
  for(const i of [1,2,3,0]){act('flow-mark','[data-index="'+i+'"]');assert.equal(w.__pf.state.preachingProfile.mark,i);}
  // Only approved patterns may personalize the Guide. Revisions, repeated
  // passages and private notes must never become new evidence on their own.
  const profile = w.__pf.state.preachingProfile;
  profile.philosophy = "PRIVATE philosophy";
  const samples = w.__pf.state.sermons;
  const review = {level:1, skill:"Transitions", when:1, self:2, attempt:"first", quote:"PRIVATE excerpt",
    reflection:"PRIVATE reflection", reason:"PRIVATE reason", drill:"PRIVATE drill", test:"PRIVATE test"};
  active().craftReviews = [review];
  active().assessments = [{id:"demo",when:2,focus:"transitions",version:"manuscript-1",
    passage:"Romans 2",revision:"2-x",attempt:"first",rows:[{...review,id:"transitions",label:"Transitions",
      verse:"",second:"",outcome:"PRIVATE result",listener:"PRIVATE listener"}]}];
  assert.equal(qa.normalizeSermon(active()).assessments[0].rows[0].outcome,"PRIVATE result");
  for(const kind of qa.SHARE_KINDS) assert.doesNotMatch(JSON.stringify(qa.buildSharePayload(active(),kind.key)),/PRIVATE/);
  const original = samples.slice();
  const sample = (id,passage)=>({id,passage,craftReviews:[{...review,when:id}]});
  samples.splice(0,samples.length,sample(1,"Romans 1:1-5"),sample(2,"Romans 1:1–5"),sample(3,"Romans 2"));
  assert.equal(qa.practiceEvidence("Transitions").samples.length,2);
  samples.push(sample(4,"Romans 3"));
  const evidence = qa.practiceEvidence("Transitions");
  assert.equal(evidence.pattern,"growth area");
  assert.doesNotMatch(qa.profileSummaryLines().join(" "),/growth area/);
  profile.practiceDecisions.Transitions = {evidence:evidence.evidence,status:"confirmed"};
  const coaching = qa.profileSummaryLines().join(" ");
  assert.match(coaching,/Transitions · growth area/);
  assert.doesNotMatch(coaching,/PRIVATE (excerpt|reason|reflection|test|drill)/);
  profile.useProfile = false;
  assert.equal(qa.profileSummaryLines().length,0);
  profile.useProfile = true;
  samples.push(sample(5,"Romans 4"));
  samples.at(-1).craftReviews[0].level=4;
  assert.equal(qa.practiceEvidence("Transitions").pattern,"");
  assert.doesNotMatch(qa.profileSummaryLines().join(" "),/growth area/);
  samples.at(-1).craftReviews[0].version="manuscript-1";
  assert.equal(qa.practiceEvidence("Transitions").samples.length,1);
  samples.splice(0,samples.length,...original);
  const host=d.createElement("div");
  host.innerHTML=qa.mentorRow("Example | Ask a question");
  const technique=host.querySelector("textarea[data-action=mentor-skill]");
  assert.equal(technique.value,"Ask a question");
  technique.value="Ask a question\nthen pause";
  qa.saveMentors(host);
  assert.equal(w.__pf.state.preachingProfile.influences,"Example | Ask a question then pause");
  const row={id:"D1",level:4,label:"Title",quote:"Title",second:"Body <example>",test:"Try <another> passage"};
  host.innerHTML=qa.reportResult({}, {rows:[row],focus:row.id,version:"manuscript-1",when:0},"");
  assert.deepEqual([...host.querySelectorAll(".report-focus blockquote")].map(el=>el.textContent),[row.quote,row.second]);
  assert.ok(host.querySelector("[data-criterion]").textContent.includes(row.test));
  const config={supabaseUrl:"stub",supabaseAnonKey:"stub"};
  let session=null;
  w.supabase={createClient:()=>({
    auth:{getSession:async()=>({data:{session}}),onAuthStateChange(){}},
    from:()=>({select(){return this},eq(){return this},maybeSingle:async()=>({error:{message:"offline"}})})
  })};
  w.localStorage.setItem(qa.LAST_OWNER,"expired");
  w.localStorage.setItem(qa.accountKey("expired"),"private");
  w.localStorage.setItem(qa.accountKey("current"),JSON.stringify({view:"library"}));
  await qa.initSupabase(config);
  assert.equal(w.localStorage.getItem(qa.accountKey("expired")),null);
  assert.equal(w.localStorage.getItem(qa.LAST_OWNER),null);
  session={user:{id:"current"},access_token:"fixture"};
  await qa.initSupabase(config);
  assert.equal(w.__pf.state.view,"library");
  assert.deepEqual(errors,[]);
  console.log("PASS sermon workflow, private writing, all share payloads, notes, timers, imports, search, logos and rehearsal.");
}finally{await new Promise(resolve=>setImmediate(resolve));w.close();}
// Supabase reads implicit Google returns asynchronously, after the initial render.
for (const failConfig of [false,true]) {
  const callback="#access_token=fixture&refresh_token=fixture&token_type=bearer";
  const w=new JSDOM('<div id="app"></div>',{runScripts:"outside-only",url:"http://localhost/app"+callback,pretendToBeVisual:true}).window;
  try {
    w.scrollTo=()=>{};
    w.HTMLElement.prototype.scrollIntoView=()=>{};
    let release,seen=false;
    const ready=new Promise(resolve=>{release=resolve});
    w.fetch=async url=>{
      if(url==="./api/config"){
        await ready;
        if(failConfig) throw Error("offline");
        return {ok:true,json:async()=>({supabaseUrl:"stub",supabaseAnonKey:"mock"})};
      }
      return {ok:true,json:async()=>({})};
    };
    w.supabase={createClient:()=>({auth:{
      async getSession(){
        await Promise.resolve();
        seen=w.location.hash===callback;
        return {data:{session:null}};
      },
      onAuthStateChange(){}
    }})};
    w.eval(script);
    w.__pf.render();
    assert.ok(w.location.hash===callback,"startup replaced the sign-in fragment before session initialization");
    release();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(seen,!failConfig);
    assert.equal(w.location.hash,"#home");
    assert.equal(w.history.length,1);
  } finally { w.close(); }
}
console.log("PASS delayed sign-in callback and cleanup when configuration fails");
