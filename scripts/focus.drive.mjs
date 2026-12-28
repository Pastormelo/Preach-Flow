// Run with the same local server and Chromium configuration as phone.drive.mjs.
// Network fixtures exercise the UI contract without sending sermon material.
import { chromium } from "playwright";
import assert from "node:assert/strict";
const browser = await chromium.launch({executablePath:process.env.PF_CHROMIUM || undefined});
const p = await browser.newPage({ viewport:{width:390,height:844}, hasTouch:true, isMobile:true });
p.setDefaultTimeout(5500);
const errors = [], requests = [];
p.on("pageerror", e => errors.push(e.message));
await p.route(/^https:/, r=>r.abort());
await p.route("**/api/status", r=>r.fulfill({json:{engineConfigured:true}}));
const quote="A second sentence at the end of the sermon.";
let excerpt=quote;
await p.route("**/api/coach", r=>{
  requests.push(r.request().postData());
  return r.fulfill({json:{text:JSON.stringify({level:3,quote:excerpt,reason:"Test reason",drill:"Test exercise",test:"Another passage?"})}});
});
const act = name=>p.locator('[data-action="'+name+'"]').first();
const view = async name=>p.locator('[data-view="'+name+'"]').first().click();
const go = async name=>p.evaluate(view=>{window.__pf.state.view=view;window.__pf.render()},name);
async function create(passage){
  await view("home");await act("new-sermon").click();
  await p.fill("#new-passage",passage);
  await p.fill("#new-date","2030-06-09");
  await p.locator("[data-form=new-sermon] button[type=submit]").click();
}
try {
  await p.goto("http://127.0.0.1:4173/app");
  await p.waitForFunction(()=>window.__pf?.ui.serverStatus.engineConfigured);
  await act("open-account").click();
  await p.locator('[data-action=profile-tab][data-tab=guide]').click();
  await p.fill("#influences","Example mentor, transitions");
  await create("John 1:1-5");
  await p.locator("summary").filter({hasText:"Personal meditation"}).first().click();
  await p.fill("#private-meditation","DO NOT SEND");
  await p.locator(".flow-stages button").nth(2).click();
  const editor = act("phase-editor");
  const top = (await editor.boundingBox()).y;
  assert.ok(top < 405, "writing area must appear before mid-screen");
  console.log("Write editor top at 390px",top);
  await editor.fill("An opening. ".repeat(450)+quote);
  await view("editor");
  await p.locator(".craft>summary").click();
  await act("craft-review").click();
  assert.equal(requests.length,0);
  await p.selectOption("[data-self]","2");
  await act("craft-review").click();
  await p.locator(".craft-review").waitFor();
  assert.ok(requests[0].includes(quote) && !requests[0].includes("Example mentor"));
  assert.ok(!requests[0].includes("DO NOT SEND"));
  await p.reload();await p.locator(".desk-buttons .pf-btn-primary").click();await view("editor");
  assert.equal(await p.locator(".craft-review").count(),1);
  assert.ok((await editor.innerText()).endsWith(quote));
  await create("Luke 1:1-4");await view("editor");
  await editor.fill("A fresh attempt on a different passage.");
  await p.locator(".craft>summary").click();
  assert.match(await p.locator("[data-craft-prior]").innerText(),/John 1/);
  excerpt="Invented quote is never in this manuscript.";
  await p.evaluate(()=>window.__pf.state.preachingProfile.useProfile=false);
  await p.selectOption("[data-self]","3");await act("craft-review").click();
  await p.getByText(/No grade saved/).waitFor();
  assert.ok(!requests[1].includes("Example mentor"));
  assert.equal(await p.locator("[data-craft-current] .craft-review").count(),0);
  await p.locator(".sermon-links [data-action=nav-menu]").click();
  await p.locator('.sermon-links [data-view=sharing]').click();
  assert.ok(p.url().endsWith("#sharing"));
  await p.evaluate(()=>window.__pf.state.sermons[0].preached=true);
  for(const [name,field] of [["journal","notes"],["library","library"],["pipeline","pipeline"],["debrief","debrief"],["editor","switcher"]]){
    await go(name);
    if(field==="switcher") await act("open-switcher").click();
    const input=act(field+"-query");
    const node=await input.elementHandle();
    await input.pressSequentially("John");
    assert.ok(await node.evaluate(el=>el.isConnected && document.activeElement===el && el.value==="John"),field);
    await input.fill("");
  }
  for(const width of [320,375,390,430,768,834,940,1024,1280]){
    await p.setViewportSize({width,height:844});
    await p.reload();
    for(const v of ["home","workspace","editor","library","pipeline","journal","debrief"]){
      await go(v);
      const excess=await p.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
      assert.ok(excess<=1,v+" "+width+" overflow "+excess);
    }
  }
  // Import must preserve existing preferences, stay local until applied and reject non-profile fields.
  const guide = async () => {
    await act("open-account").click();
    await p.locator('[data-action=profile-tab][data-tab=guide]').click();
  };
  const preset = async preferences => {
    await act("guide-file").setInputFiles({ name:"practice.json",mimeType:"application/json",
      buffer:Buffer.from(JSON.stringify({format:"preach-flow-profile-v1",preferences})) });
  };
  const getProfile = () => p.evaluate(()=>window.__pf.state.preachingProfile);
  const field = k => p.locator('[data-action="profile-field"][data-key="'+k+'"]');
  const memory = p.locator(".guide-memory");
  await guide();
  await p.locator('[data-preset] summary').click();
  await preset({sermons:[]});
  await p.getByText(/No settings changed/).waitFor();
  await preset({practiceSkill:"Transitions",influences:"Changed mentor",philosophy:"Test <strong>example</strong>",growthFocus:"Why does this follow?"});
  await act("guide-apply").waitFor();
  assert.equal((await getProfile()).practiceSkill,"");
  assert.equal(await p.locator(".guide-choice strong").count(),0);
  assert.equal(await p.locator('[value="influences"]').isChecked(),false);
  await act("guide-apply").click();
  assert.equal((await getProfile()).influences,"Example mentor, transitions");
  assert.equal((await getProfile()).useProfile,false);
  await p.locator('[data-key="useProfile"]').check();
  await p.reload();
  await guide();
  assert.equal(await field("practiceSkill").inputValue(),"Transitions");
  const attempt = p.locator("[data-attempt]");
  excerpt = quote;
  const review = async (passage,sourceType) => {
    await create(passage);
    await view("editor");
    await editor.fill("The comparison for "+passage+". "+quote);
    await p.locator(".craft>summary").click();
    assert.equal(await act("craft-skill").inputValue(),"Transitions");
    await attempt.selectOption(sourceType);
    await p.selectOption("[data-self]","1");
    await act("craft-review").click();
    await p.locator("[data-craft-current] .craft-review").waitFor();
    assert.ok(!requests.at(-1).includes("Test <strong>example"));
    assert.ok(!requests.at(-1).includes("PRIVATE reflection"));
  };
  await review("Acts 1:1-2","first");
  assert.equal(await attempt.inputValue(),"revised");
  await review("Acts 2:1-2","first");
  await review("Acts 3:1-2","revised");
  await guide();
  await memory.locator(":scope > summary").click();
  assert.match(await memory.innerText(),/2 of 3 passages/);
  assert.equal(await act("growth-choice").count(),0);
  await review("Acts 4:1-2","first");
  await guide();
  await memory.locator(":scope > summary").click();
  assert.match(await memory.innerText(),/Possible strength/);
  const choice = c => p.locator('[data-choice="'+c+'"]');
  await choice("dismissed").click();
  assert.match(await memory.innerText(),/Dismissed strength/);
  await choice("forget").click();
  await choice("confirmed").click();
  assert.match(await memory.innerText(),/Confirmed strength/);
  const latestRow = memory.locator("[data-review-time]").first();
  await latestRow.locator("summary").click();
  await act("growth-note").fill("PRIVATE reflection");
  await p.reload();
  await guide();
  await memory.locator(":scope > summary").click();
  assert.match(await memory.innerText(),/Confirmed strength/);
  await latestRow.locator("summary").click();
  assert.equal(await act("growth-note").inputValue(),"PRIVATE reflection");
  await view("home"); await p.locator(".desk-buttons .pf-btn-primary").click();
  await view("editor");
  await p.locator(".craft>summary").click();
  await p.selectOption("[data-self]","1");
  await act("craft-review").click();
  await p.getByText(/Saved with this draft/).waitFor();
  assert.ok(!requests.at(-1).includes("PRIVATE reflection") && !requests.at(-1).includes("strength"));
  await guide();
  await memory.locator(":scope > summary").click();
  await memory.locator("[data-review-time]").nth(1).locator("summary").click();
  await memory.locator("[data-review-time]").nth(1).locator("[data-action=growth-dispute]").click();
  assert.match(await memory.innerText(),/2 of 3 passages/);
  assert.deepEqual((await getProfile()).practiceDecisions,{});
  await latestRow.locator("summary").click();
  p.once("dialog",d=>d.accept());
  await latestRow.locator("[data-action=growth-remove]").click();
  assert.equal(await memory.locator("[data-review-time]").count(),4);
  await act("growth-filter").selectOption("Conclusion");
  assert.match(await memory.innerText(),/0 of 3 passages/);
  for (const width of [320,390,768,1280]) {
    await p.setViewportSize({width,height:844});
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),"profile overflow "+width);
  }
  // The optional Guide uses stage-scoped evidence. No requests on navigation
  // or blank work, and no invented quotes or stale responses on screen.
  const turns = [];
  let mode = "ok", release;
  await p.route("**/api/coach", async route=>{
    const {context,messages} = route.request().postDataJSON();
    const input = JSON.parse(messages[0].content);
    turns.push({context,input});
    assert.equal(messages.length,1);
    const result = {
      quote:mode==="invented"?"Invented excerpt":Object.values(input.work)[0].slice(0,26),
      verse:input.passageText ? (mode==="verse"?"Invented verse":"sample Scripture wording") : "",
      observation:"An observation <strong>as text</strong>", question:"What carries the argument?",
      exercise:"Try explaining it aloud.",
    };
    if(mode==="slow") await new Promise(r=>release=r);
    await route.fulfill({json:{text:JSON.stringify(result)}});
  });
  const switchStage = i=>p.locator(".flow-stages button").nth(i).click();
  const stagePanel=p.locator(".stage-guide");
  const openStage=async()=>{if(await stagePanel.getAttribute("open")===null)await stagePanel.locator(":scope > summary").click();};
  const ask=()=>act("stage-ask").click();
  const response=p.locator("[data-stage-result]");
  const stepStatus=p.locator("[data-stage-status]");
  const setWork=async()=>p.evaluate(()=>{
    const {state,render}=window.__pf;
    const s=state.sermons.find(x=>x.id===state.activeId);
    s.reflections.meditation="PRIVATE meditation";
    s.reflections.heart="PRIVATE heart";
    s.studyNotes="One repeated word in this passage.";
    s.passageMap.verses=[{ref:"1",html:"sample Scripture wording"}];
    s.worksheet["aim.burden"]="The central claim in my words";
    s.worksheet["gospel.grace"]="Grace makes this response possible";
    s.worksheet["application.Believer"]="Concrete response for Monday";
    s.outline=[{title:"First movement",sub:"",parts:[]}];
    s.notes.manuscript="<p>The opening of the manuscript.</p><div class='pf-b-note'><p>PRIVATE personal note</p></div><p>Last sentence.</p>";
    s.practice.lastSeconds=3600;
    s.delivery.memoryCues=[{hint:"Opening",text:"An actual cue."}];
    state.preachingProfile.useProfile=true;
    state.preachingProfile.practiceSkill="Transitions";
    render();
  });
  await create("Luke 10:25-37");
  await openStage();
  await ask();
  assert.match(await stepStatus.innerText(),/Try the question/);
  assert.equal(turns.length,0);
  await setWork();
  await openStage();
  const preview=p.locator("[data-stage-preview]");
  await p.locator(".stage-preview>summary").click();
  await preview.getByText(/sample Scripture wording/).waitFor();
  assert.doesNotMatch(await preview.innerText(),/PRIVATE|manuscript/);
  mode="verse";await ask();
  await stepStatus.getByText(/couldn’t verify/).waitFor();
  assert.equal(await response.innerText(),"");
  mode="invented";await ask();
  await stepStatus.getByText(/couldn’t verify/).waitFor();
  assert.equal(await response.innerText(),"");
  mode="ok";
  for (const [stage,keys] of [["reading","sources"],["idea","structure","gospel","response"],
    ["clarity","transitions","illustration","application","conclusion"],["recall","timing","readiness"]].entries()) {
    if(stage>0) {await switchStage(stage);await openStage();}
    if(stage===2) assert.equal(await act("stage-focus").inputValue(),"transitions");
    if(stage===3) assert.equal(await act("stage-focus").inputValue(),"timing");
    for(const key of keys){
      await act("stage-focus").selectOption(key);
      await ask();
      await response.getByText("Try aloud",{exact:false}).waitFor();
      assert.equal(await response.locator("p strong").count(),0);
      const {input,context}=turns.at(-1);
      assert.ok(Object.keys(input.work).length>0);
      assert.doesNotMatch(JSON.stringify(input),/PRIVATE|DO NOT SEND/);
      assert.doesNotMatch(context,/One repeated word|Test <strong>|The central claim/);
      if(stage===0)assert.deepEqual(Object.keys(input.work),["study"]);
      if(stage===1)assert.equal(input.work.manuscript,undefined);
      if(stage===2)assert.ok(input.work.manuscript.includes("Last sentence."));
      if(key==="recall")assert.equal(input.work.manuscript,undefined);
      if(key==="timing")assert.equal(input.timing.rehearsalSeconds,3600);
    }
    await p.setViewportSize({width:320,height:780});
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),"Guide overflow");
    await p.setViewportSize({width:390,height:844});
  }
  assert.equal(new Set(turns.map(t=>t.context)).size,14);
  await switchStage(2);
  await openStage();
  await p.evaluate(()=>window.__pf.state.preachingProfile.useProfile=false);
  await act("stage-custom").check();
  await act("stage-excerpt").fill("A completely separate excerpt.");
  await ask();
  await response.getByText("Try aloud",{exact:false}).waitFor();
  assert.deepEqual(turns.at(-1).input.work,{excerpt:"A completely separate excerpt."});
  assert.equal(turns.at(-1).input.preferences,undefined);
  await act("stage-retry").click();
  assert.equal(await act("stage-excerpt").inputValue(),"A completely separate excerpt.");
  await p.evaluate(()=>window.__pf.render());
  assert.equal(await act("stage-custom").isChecked(),true);
  assert.equal(await act("stage-excerpt").inputValue(),"A completely separate excerpt.");
  mode="slow";
  const pending=p.waitForRequest("**/api/coach");
  await ask();await pending;
  await act("stage-excerpt").fill("Revised after the request.");
  release();
  await stepStatus.getByText(/work or focus changed/).waitFor();
  assert.equal(await response.innerText(),"");
  assert.match(await editor.innerText(),/Last sentence/);
  const moving=p.waitForRequest("**/api/coach");
  await ask();await moving;
  await switchStage(1);release();
  await openStage();
  assert.equal(await response.innerText(),"");
  console.log("PASS all 14 stage tasks, privacy, request scope, evidence and stale work");
  // The full review is independent of self ratings and private coaching data.
  const assessments=[];
  let reply="ok", unblock, received;
  await p.route("**/api/review",async route=>{
    const input=route.request().postDataJSON();
    assessments.push(input);
    const ratings=input.criteria.map(({id})=>({id,level:id==="illustration"?4:3,
      quote:id==="gospel"?"This quotation is invented.":"The opening of the manuscript.",
      verse:id==="faithful"?(reply==="badverse"?"Invented Scripture":"sample Scripture wording"):"",
      second:"",reason:"A <b>specific</b> test observation.",drill:"Trace the argument aloud.",test:"Can you repeat this unaided?"}));
    if (input.mode==="preaching-dna-1") for (const r of ratings) {
      if (["A1","A2","A3","B2","C1"].includes(r.id) && input.passageText) r.verse="sample Scripture wording";
      if (reply==="concern" && r.id==="B3") r.level=2;
    }
    if (reply==="slow") await new Promise(r=>{unblock=r;received();});
    return route.fulfill({json:{text:JSON.stringify({ratings:reply==="partial"?ratings.slice(1):ratings})}});
  });
  const report=p.locator("[data-report]");
  const form=report.locator(".report-form");
  const card=report.locator(".report-card").first();
  const status=report.locator("[data-report-status]");
  const row=id=>card.locator('[data-criterion="'+id+'"]');
  const openReport=async()=>{
    await view("editor");
    await report.locator(":scope > summary").click();
  };
  const config=async type=>{
    await form.locator("[data-report-attempt]").selectOption(type);
    await act("report-focus").selectOption("application");
    await form.locator("[data-report-self]").selectOption("2");
  };
  const submit=()=>act("report-run").click();
  const saved=()=>status.getByText(/Saved with this sermon/).waitFor();
  await p.evaluate(()=>{
    const profile=window.__pf.state.preachingProfile;
    profile.rubric={tone:false};
    profile.rubricCustom=["A custom standard"];
  });
  await setWork();
  await switchStage(2);
  if (!await stagePanel.evaluate(el=>el.open)) await openStage();
  await act("open-assessment").click();
  await submit();
  assert.equal(assessments.length,0);
  await config("first");
  await form.locator("[data-report-map]").check();
  await submit();await saved();
  assert.deepEqual(Object.keys(assessments[0]).sort(),["criteria","mode","passage","passageText","sermon"]);
  assert.doesNotMatch(JSON.stringify(assessments[0]),/PRIVATE|strong>|Changed mentor|Guide 3|One repeated word/);
  assert.match(assessments[0].passageText,/sample Scripture/);
  assert.ok(assessments[0].criteria.some(c=>c.label==="A custom standard"));
  assert.ok(!assessments[0].criteria.some(c=>["tone","length"].includes(c.id)));
  assert.match(await card.innerText(),/Guide 3\/4.*You 2\/4/);
  assert.match(await row("faithful").innerText(),/3\/4/);
  assert.match(await row("gospel").innerText(),/Unassessed/);
  assert.match(await row("illustration").innerText(),/Unassessed/);
  assert.equal(await card.locator(".report-focus p b").filter({hasText:"specific"}).count(),0);
  await card.getByText("Record the result",{exact:true}).click();
  await act("report-outcome").fill("PRIVATE result");
  await act("report-listener").fill("PRIVATE listener");
  await row("application").locator("summary").click();
  await row("application").locator("textarea").fill("PRIVATE reason");
  await row("application").locator("[data-action=report-dispute]").click();
  assert.match(await row("application").innerText(),/Disputed/);
  await row("application").locator("[data-action=report-dispute]").click();
  for(const width of [320,390,768,1280]) {
    await p.setViewportSize({width,height:844});
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),"assessment overflow "+width);
  }
  await p.reload();await go("editor");
  await report.locator(":scope > summary").click();
  await card.getByText("Record the result",{exact:true}).click();
  assert.equal(await act("report-outcome").inputValue(),"PRIVATE result");
  assert.equal(await act("report-listener").inputValue(),"PRIVATE listener");
  assert.match(await editor.innerText(),/PRIVATE personal note/);
  await editor.fill("The opening of the manuscript. My own revision.");
  await report.getByText("Review another draft",{exact:true}).click();
  assert.equal(await form.locator('[value="first"]').count(),0);
  await config("revised");await form.locator("[data-report-map]").check();
  reply="partial";await submit();await status.getByText(/No assessment saved/).waitFor();
  assert.equal(await report.locator(".report-card").count(),1);
  reply="slow";
  const hold=async()=>{
    unblock=null;
    const ready=new Promise(r=>received=r);
    await submit();await ready;
    assert.ok(unblock);
  };
  await hold();await editor.fill("The opening of the manuscript. Changed draft.");unblock();
  await status.getByText(/changed/).waitFor();
  await hold();await p.evaluate(()=>window.__pf.ui.auth.user={id:"different"});unblock();
  await status.getByText(/changed/).waitFor();
  await p.evaluate(()=>window.__pf.ui.auth.user=null);
  assert.equal(await report.locator(".report-card").count(),1);
  reply="badverse";await submit();await saved();
  assert.doesNotMatch(JSON.stringify(assessments.at(-1)),/PRIVATE|Trace the argument/);
  assert.match(await row("faithful").innerText(),/Unassessed/);
  assert.match(await card.innerText(),/Before revision/);
  assert.equal(await report.locator(".report-card").count(),2);
  await row("application").locator("summary").click();
  await row("application").locator("[data-action=report-history]").click();
  assert.match(await memory.innerText(),/1 of 3 passages/);
  await go("editor");await report.locator(":scope > summary").click();
  p.once("dialog",d=>d.accept());
  await act("report-delete").click();
  assert.equal(await report.locator(".report-card").count(),1);
  assert.match(await editor.innerText(),/Changed draft/);
  for (const [passage,type] of [["Mark 1:1-3","first"],["Acts 10:1-4","delivered"],["Luke 10:25–37","first"],["Titus 2:11-14","first"]]) {
    await create(passage);await setWork();await openReport();
    await config(type);await submit();await saved();
    assert.equal(assessments.at(-1).passageText,"");
    assert.match(await row("faithful").innerText(),/Unassessed/);
  }
  await row("application").locator("summary").click();
  await row("application").locator("[data-action=report-history]").click();
  assert.match(await memory.innerText(),/3 of 3 passages/);
  assert.match(await memory.innerText(),/Possible strength/);
  const samples=await memory.locator("ol").innerText();
  assert.doesNotMatch(samples,/Acts 10/);
  assert.match(samples,/Mark 1/);
  console.log("PASS versioned assessments, quote and map checks, stale requests, private follow-up, independent comparison");
  // DNA is opt-in. Neither the preset nor a review can silently change a legacy rating.
  await guide();
  await p.locator("[data-preset] summary").click();
  await preset({dnaRubric:true,preserve:"PRIVATE warmth",watchFor:"PRIVATE repetition"});
  await act("guide-apply").click();
  assert.equal(await p.locator(".dna-standards > details").count(),5);
  assert.equal(await p.locator(".dna-standards details details").count(),34);
  await field("influences").fill("Example preacher | Open with tension\nSecond mentor | Clarity");
  await p.reload();
  assert.equal((await getProfile()).dnaRubric,true);
  assert.match((await getProfile()).influences,/Second mentor/);
  await go("home");
  await create("John 3:16-18");
  await setWork();
  await p.evaluate(()=>{const {state,render}=window.__pf;
    state.sermons.find(x=>x.id===state.activeId).title="The gift"; render();});
  await openReport();
  const dnaSubmit=async (map=true)=>{
    await form.locator("[data-report-attempt]").selectOption("first");
    await act("report-focus").selectOption("D8");
    await form.locator("[data-report-self]").selectOption("3");
    if (map) await form.locator("[data-report-map]").check();
    await form.locator("[data-report-complete]").check();
    await submit(); await saved();
  };
  reply="dna";
  await dnaSubmit();
  const request=assessments.at(-1);
  assert.equal(request.mode,"preaching-dna-1");
  assert.equal(request.complete,true);
  assert.equal(request.criteria.length,26);
  assert.equal(request.title,"The gift");
  assert.doesNotMatch(JSON.stringify(request),/PRIVATE|Second mentor|Example preacher|A custom standard|Physical presence/);
  const {reviewOptions}=await import("../api/review.js");
  const options=reviewOptions({...request,watchFor:"PRIVATE"});
  assert.doesNotMatch(JSON.stringify(options),/PRIVATE|application under each point/);
  assert.throws(()=>reviewOptions({...request,criteria:request.criteria.concat(request.criteria[0])}));
  assert.throws(()=>reviewOptions({...request,criteria:request.criteria.map(c=>({...c,id:"E1"}))}));
  const totals=card.locator(".dna-score");
  assert.match(await totals.innerText(),/63.8 \/ 85 points observed/);
  assert.match(await totals.innerText(),/Recording only/);
  assert.match(await card.locator(".dna-strength").innerText(),/Strength to preserve/);
  assert.match(await card.innerText(),/The gift · Confirmed complete/);
  assert.match(await card.locator(".report-focus").innerText(),/Conclusion and resolution/);
  await row("B3").locator("summary").click();
  await row("B3").locator("[data-action=report-dispute]").click();
  assert.match(await totals.innerText(),/60.8 \/ 81 points observed/);
  assert.match(await totals.innerText(),/Foundational review incomplete/);
  await p.reload();await go("editor");await report.locator(":scope > summary").click();
  assert.match(await totals.innerText(),/60.8 \/ 81 points observed/);
  await create("John 4:1-10"); await setWork(); await openReport();
  reply="concern";
  await dnaSubmit(false);
  assert.match(await totals.innerText(),/Review first.*Gospel clarity/);
  assert.match(await totals.innerText(),/Foundational review incomplete/);
  assert.match(await row("A1").innerText(),/Unassessed/);
  assert.match(await card.locator(".report-focus").innerText(),/Gospel clarity/);
  for (const width of [320,390,768,1280]) {
    await p.setViewportSize({width,height:844});
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),"DNA overflow "+width);
  }
  await guide(); await p.locator('[data-key="useProfile"]').uncheck();
  await go("editor"); await report.locator(":scope > summary").click();
  assert.match(await totals.innerText(),/Review first/);
  assert.equal(await form.locator("[data-report-complete]").count(),0);
  console.log("PASS Preaching DNA, opt-in, weights, evidence, foundation checks, disputes, reload and privacy");

  assert.deepEqual(errors,[]);
  console.log("PASS search focus, responsive layout, self-rating, exact quotes, history, privacy and manuscript integrity");
} finally { await browser.close(); }
