// With the local server on port 4173 and Playwright installed, run node scripts/phone.drive.mjs.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
const browser=await chromium.launch({executablePath:process.env.PF_CHROMIUM||undefined});
const p=await browser.newPage({viewport:{width:834,height:1112},hasTouch:true,isMobile:true});
const errors=[];
p.setDefaultTimeout(8500);
p.on("pageerror",e=>errors.push(e.message));
p.on("dialog",d=>d.accept());
await p.route(/^https:\/\//,r=>r.abort());
const $=sel=>p.locator(sel);
const act=name=>$('[data-action="'+name+'"]').first().click();
const view=name=>$('[data-view="'+name+'"]').first().click();
const tab=i=>$('.flow-stages button').nth(i).click();
const check=async(name)=>{
  await p.evaluate(()=>window.scrollTo(0,0));
  const width=await p.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
  assert.ok(width<=1,name+" overflow "+width);
  if(process.env.PF_SHOTS)await p.screenshot({path:process.env.PF_SHOTS+"/"+name+".png",animations:"disabled"});
  console.log("PASS",name);
};
try{
  await p.goto("http://127.0.0.1:4173/app");
  await view("home");await act("new-sermon");
  await $("#new-passage").fill("1 John 1:5-10");
  await $("#new-date").fill("2030-06-09");
  await $("#new-format").selectOption({label:"No notes"});
  await $('[data-form=new-sermon] button[type=submit]').click();
  await $(".flow-main").waitFor();await check("tablet-study");
  await $('.flow-main summary').filter({hasText:"Personal meditation"}).click();
  await $('#private-meditation').fill("Confidential sample");
  await $('[data-study]').fill("Study observations");
  await tab(1);await $('[data-phase=aim][data-key=burden]').fill("God is light.");
  await act("outline-add");await $('[data-action=outline-title]').fill("Walk in the light.");
  await check("tablet-shape");
  await tab(2);assert.equal((await $('[data-action=phase-editor]').innerText()).trim(),"");
  await $('[data-action=phase-editor]').fill("Opening\nIF TIME: extra example\nFinal application");
  await check("tablet-write");await tab(3);
  for(const name of ["Opening","Closing"]){
    await $('.flow-cue-form [name=hint]').fill(name);
    await $('.flow-cue-form textarea').fill("My "+name);
    await $('.flow-cue-form button').click();
  }
  await act("flow-weak");await act("flow-weak-only");
  assert.match(await $("body").innerText(),/Cue 1 of 1/);
  await act("pulpit-rescue");assert.match(await $("body").innerText(),/My Opening/);
  await $('[data-aid=none]').click();assert.doesNotMatch(await $("body").innerText(),/Confidential|My Opening/);
  await act("practice-toggle");await p.waitForFunction(()=>document.querySelector("[data-practice-timer]").textContent!=="0:00");
  await act("practice-toggle");await check("tablet-recall");
  await $('[data-aid=text]').click();await act("flow-optional");
  assert.doesNotMatch(await $("body").innerText(),/extra example|Confidential/);
  assert.match(await $("body").innerText(),/Final application/);await check("tablet-pulpit");
  await act("pulpit-exit");await view("editor");
  await $('[data-editor-menu="export"]').click();
  const [doc]=await Promise.all([p.waitForEvent("download"),act("editor-export-doc")]);
  const data=await readFile(await doc.path(),"utf8");
  assert.doesNotMatch(data,/Confidential/);assert.match(data,/Final application/);
  await p.setViewportSize({width:390,height:844});await view("workspace");
  for(let i=0;i<4;i++){await tab(i);await check("phone-"+i);}
  await act("capture-open");await $("#pf-capture-body").fill("flashlight");
  await $("[data-capture-close]").click();await act("capture-open");
  assert.equal(await $("#pf-capture-body").inputValue(),"flashlight");
  await check("quick-note");await $("#pf-capture button[type=submit]").click();
  await view("journal");await $('[data-action=notes-query]').fill("flashlight");
  assert.match(await $("body").innerText(),/1 match for/i);
  await view("library");await act("lib-import-open");
  const refs=["John 1:1-5","1 John 1:5–10","John 4:1-15"];
  await $('[data-action=lib-import-files]').setInputFiles(refs.map((ref,i)=>({name:`2026-11-0${i+1} ${ref} - Test.txt`,mimeType:"text/plain",buffer:Buffer.from(ref+"\n\n"+(i===1?"lantern":"river"))})));
  await $('[data-field=passage]').nth(2).waitFor();
  assert.deepEqual(await $('[data-field=passage]').evaluateAll(els=>els.map(e=>e.value)),refs.map(x=>x.replace("–","-")));
  for(let i=0;i<3;i++)await $('[data-field=series]').nth(i).fill(i===2?"Water":"Light");
  await act("lib-import-apply");await $('[data-action=library-query]').fill("lantern");
  assert.match(await $("body").innerText(),/1 John 1:5-10/i);await act("library-clear");
  await $('[data-kind=book]').selectOption("John");await $('[data-kind=series]').selectOption("Light");
  assert.match(await $("body").innerText(),/John 1:1-5/i);await check("phone-library");
  await view("home");await view("workspace");await tab(0);
  for(const [width,height] of [[320,568],[768,1024],[1024,768],[844,390],[1366,900]]){
    await p.setViewportSize({width,height});await check("width-"+width);
  }
  await p.setViewportSize({width:390,height:844});await tab(3);await act("flow-silent");
  await check("phone-recall");
  await p.waitForFunction(()=>!!navigator.serviceWorker.controller);
  await p.context().setOffline(true);await p.reload({waitUntil:"domcontentloaded"});
  if(!await $('[data-practice-timer]').count())await view("pulpit");
  await $('[data-practice-timer]').waitFor();await act("pulpit-rescue");
  assert.match(await $("body").innerText(),/My Opening/);
  assert.deepEqual(errors,[]);
  console.log("PASS offline reload and recall");
}finally{await browser.close();}
