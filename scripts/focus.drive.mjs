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
  assert.ok(requests[0].includes(quote) && requests[0].includes("Example mentor"));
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
  assert.deepEqual(errors,[]);
  console.log("PASS search focus, responsive layout, self-rating, exact quotes, history, privacy and manuscript integrity");
} finally { await browser.close(); }
