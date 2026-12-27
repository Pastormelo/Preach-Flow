// Browser drive for the v2 visual language and the interactions it touches.
//
// Run it against a local server:
//   PORT=4173 node server.mjs &
//   node test/visual.drive.mjs
//
// It needs Playwright and a Chromium binary. On this project's remote
// sessions that is PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers; set
// PF_CHROMIUM to point somewhere else if your machine differs. If Playwright
// is not installed the drive exits 0 with a note, so it never blocks `npm test`.

const BASE = process.env.PF_BASE || "http://127.0.0.1:4173";
const EXEC = process.env.PF_CHROMIUM || "/opt/pw-browsers/chromium";
const SHOTS = process.env.PF_SHOTS || "";

let chromium;
try {
  ({ chromium } = await import("playwright"));
} catch {
  console.log("SKIP  playwright is not installed; skipping the visual drive");
  process.exit(0);
}

const results = [];
const errors = [];
const check = (name, ok, detail = "") => results.push(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` - ${detail}` : ""}`);

const browser = await chromium.launch({ executablePath: EXEC });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
page.on("console", (msg) => {
  if (msg.type() === "error" && !/net::|Failed to load resource/.test(msg.text())) errors.push(`console: ${msg.text()}`);
});

const shot = async (name) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
};
const go = async (view) => {
  await page.evaluate((v) => {
    window.__pf.state.view = v;
    window.__pf.render();
    window.scrollTo(0, 0);
  }, view);
  await page.waitForTimeout(320);
};

// WCAG contrast of every piece of text against its own painted background.
// Returns only what falls short of AA (4.5:1, or 3:1 for large bold text).
const CONTRAST_AUDIT = `(() => {
  const parse = (value) => {
    const m = String(value).match(/rgba?\\(([^)]+)\\)/);
    if (!m) return null;
    const p = m[1].split(",").map((n) => parseFloat(n));
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  };
  const over = (fg, bg) => ({
    r: fg.r * fg.a + bg.r * (1 - fg.a),
    g: fg.g * fg.a + bg.g * (1 - fg.a),
    b: fg.b * fg.a + bg.b * (1 - fg.a),
    a: 1,
  });
  const lum = (c) =>
    [c.r, c.g, c.b]
      .map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      })
      .reduce((acc, v, i) => acc + v * [0.2126, 0.7152, 0.0722][i], 0);
  const ratio = (a, b) => {
    const l1 = lum(a);
    const l2 = lum(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };
  const bgOf = (el) => {
    let node = el;
    let acc = null;
    while (node && node !== document.documentElement) {
      const c = parse(getComputedStyle(node).backgroundColor);
      if (c && c.a > 0) {
        acc = acc ? over(acc, c) : c;
        if (c.a >= 1) return acc;
      }
      node = node.parentElement;
    }
    return acc || { r: 255, g: 255, b: 255, a: 1 };
  };
  const out = [];
  for (const el of document.querySelectorAll("*")) {
    const block = el.matches(".pf-pulpit-section .pf-b");
    if (!block && ![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 1)) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || cs.display === "none" || Number(cs.opacity) < 0.4) continue;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    const fg = parse(cs.color);
    if (!fg) continue;
    const bg = bgOf(el);
    if (block) {
      const label = getComputedStyle(el, "::before");
      const ink = parse(label.color);
      if (!ink || label.content === "none" || ratio(over(ink, bg), bg) < 4.5 || Number(cs.opacity) < 1) {
        out.push("Unreadable Pulpit label or faded text in " + el.className);
      }
    }
    const flat = fg.a < 1 ? over(fg, bg) : fg;
    const size = parseFloat(cs.fontSize);
    const weight = Number(cs.fontWeight) || 400;
    const need = size >= 24 || (size >= 18.66 && weight >= 700) ? 3 : 4.5;
    const cr = ratio(flat, bg);
    if (cr >= need) continue;
    out.push(\`\${Math.round(cr * 100) / 100}:1 (need \${need}) \${Math.round(size)}px \${(el.className && String(el.className).slice(0, 30)) || el.tagName} "\${el.textContent.trim().slice(0, 24)}"\`);
  }
  return [...new Set(out)];
})()`;

await page.route(/^https:\/\//, route => route.abort());
await page.goto(`${BASE}/app`, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(800);

// ---------- 1. the language itself ----------
check("Home has one primary action and no duplicate grid", await page.locator(".desk .pf-btn-primary").count() === 1 && await page.locator(".pf-tool-cards").count() === 0);
check("No slide on refresh", await page.evaluate(() => !document.getAnimations().some(a => a.animationName === "pfFade")));

const fonts = await page.evaluate(() => {
  const family = (sel) => {
    const el = document.querySelector(sel);
    return el ? getComputedStyle(el).fontFamily : "";
  };
  return {
    nav: family(".pf-nav-btn"),
    h1: family(".desk h1"),
    body: getComputedStyle(document.body).fontFamily,
  };
});
check("navigation uses a reading face", /system-ui/i.test(fonts.nav), fonts.nav);
check("headings use the display face", /Montserrat/i.test(fonts.h1), fonts.h1);
check("body copy stays in the reading face", /Mulish/i.test(fonts.body), fonts.body);

const headerCells = await page.evaluate(() => {
  const bar = document.querySelector(".pf-topbar");
  const cs = getComputedStyle(bar);
  return { height: Math.round(bar.getBoundingClientRect().height), border: cs.borderBottomWidth, sticky: cs.position };
});
check("header is a 58px sticky bar with a thin rule", headerCells.height === 58 && headerCells.sticky === "sticky" && headerCells.border === "1px", JSON.stringify(headerCells));

// ---------- 2. the app still works ----------
await page.click('[data-action="new-sermon"]');
await page.waitForTimeout(400);
await page.fill("#new-passage", "Ephesians 3:1-13");
await page.fill("#new-title", "The Church on Display");
await page.fill("#new-series", "Family Matters");
await page.click("button[type=submit]");
await page.waitForTimeout(700);
check("a new sermon opens four preparation stages", (await page.locator(".flow-stages button").count()) === 4);
{
  const original = page.viewportSize();
  await page.locator(".flow-stages button").nth(2).click();
  const card = page.locator(".pf-writer-card");
  check("Prep spellchecks the shared manuscript", await card.locator("[contenteditable]").evaluate(el => el.spellcheck));
  for (const [width,height] of [[320,568],[390,844],[568,320],[768,1024]]) {
    await page.setViewportSize({width,height});
    const trigger = card.locator('[data-editor-menu="style"]');
    await trigger.evaluate(el => el.scrollIntoView({block:"center"}));
    await trigger.click();
    const bounds = await card.locator("#writing-style").evaluate(menu => {
      const box = menu.getBoundingClientRect();
      const parent = menu.closest(".pf-writer-card").getBoundingClientRect();
      const buttons = [...menu.querySelectorAll("button")].filter(btn => btn.offsetWidth);
      const reachable = buttons.every(button => {
        button.scrollIntoView({block:"nearest"});
        const r = button.getBoundingClientRect();
        return button.contains(document.elementFromPoint(r.x + r.width/2, r.y + r.height/2));
      });
      return {fits:box.left >= Math.max(0,parent.left) && box.right <= Math.min(innerWidth,parent.right) &&
        box.bottom <= Math.min(innerHeight,parent.bottom) && menu.scrollWidth <= menu.clientWidth,
        left:box.left, right:box.right, reachable, buttons:buttons.length};
    });
    check("All Prep styles fit inside the card at " + width, bounds.fits && bounds.reachable &&
      bounds.buttons === (width < 600 ? 6 : 2), JSON.stringify(bounds));
    await page.keyboard.press("Escape");
  }
  await page.setViewportSize(original);
  await page.locator(".flow-stages button").first().click();
}
await page.click('[data-action="flow-guide"]');
check("the optional detailed guide opens", (await page.locator(".pf-ws-grid").count()) === 1);
check("compact strip identifies the sermon", /Ephesians 3:1-13/.test(await page.locator(".sermon-switch").innerText()));
check("sermon actions are grouped", await page.locator(".sermon-links > button").count() === 3);

check("movement tabs replace the old journey dots", (await page.locator(".pf-move-tab").count()) === 4);
check("the active movement is an inverted block", await page.evaluate(() => {
  const tab = document.querySelector(".pf-move-tab.active");
  const inv = getComputedStyle(document.querySelector(".pf-root")).getPropertyValue("--pf-inv-bg").trim();
  return Boolean(tab) && getComputedStyle(tab).backgroundColor !== "rgba(0, 0, 0, 0)" && inv.length > 0;
}));
check("phase rows carry their global number", /^0?1$/.test((await page.locator(".pf-phase-num").first().innerText()).trim()));
await shot("drive-workspace");

const secondPhase = page.locator(".pf-phase-row").nth(1);
const secondName = (await secondPhase.locator(".pf-phase-name").innerText()).trim();
await secondPhase.click();
await page.waitForTimeout(400);
check("the rail still switches phases", (await page.locator(".pf-phase-title").innerText()).trim().toLowerCase() === secondName.toLowerCase());

await page.locator(".pf-check-item").first().click();
await page.waitForTimeout(400);
check("checklist items still toggle", (await page.locator(".pf-check-box.done").count()) >= 1);
check("checkboxes are square", await page.evaluate(() => getComputedStyle(document.querySelector(".pf-check-box")).borderRadius === "0px"));

// ---------- 3. pipeline is a table ----------
await go("pipeline");
check("pipeline has a column header row", (await page.locator(".pf-row-head").count()) === 1);
check("sermons render as rows, not cards", (await page.locator(".pf-row[data-sermon-card]").count()) === 1 && (await page.locator(".pf-card[data-sermon-card]").count()) === 0);
check("status tags are outlined, not filled", await page.evaluate(() => {
  const tag = document.querySelector(".pf-row-status .pf-tag");
  if (!tag) return false;
  const cs = getComputedStyle(tag);
  return cs.backgroundColor === "rgba(0, 0, 0, 0)" && cs.borderStyle === "solid";
}));
await shot("drive-pipeline");
await page.locator(".pf-row[data-sermon-card]").first().click();
await page.waitForTimeout(500);
check("clicking a row still opens the sermon", (await page.locator(".pf-ws-grid").count()) === 1);

// ---------- 3b. one writing document across every phase ----------
await go("workspace");
check("the work box says it is one document", /one document/i.test(await page.locator(".pf-writer-note").innerText()));
await page.click('[data-action="phase-editor"]');
await page.keyboard.type("Carried across the phases.");
await page.waitForTimeout(600);
await page.locator(".pf-phase-row").nth(2).click();
await page.waitForTimeout(500);
check("the writing carries into another phase", (await page.locator('[data-action="phase-editor"]').innerText()).includes("Carried across the phases"));
await go("editor");
check("the Sermon Editor holds the same document", (await page.locator(".pf-doc-canvas").innerText()).includes("Carried across the phases"));
const stored = await page.evaluate(() => {
  const sermon = window.__pf.state.sermons[0];
  return {
    docs: Object.keys(sermon.notes).filter((key) => !key.includes("::")).length,
    logged: Object.keys(sermon.workLog || {}).length,
  };
});
check("only one document is stored", stored.docs === 1, `${stored.docs} documents`);
check("writing is attributed to the phase it happened in", stored.logged >= 1, `${stored.logged} phases logged`);

// ---------- 4. every screen renders in both themes ----------
const views = ["home", "pipeline", "library", "editor", "journal", "sharing", "impact", "map", "series", "diet", "profile", "ahead", "lens", "debrief", "workspace"];
for (const theme of ["light", "dark"]) {
  await page.evaluate((t) => {
    window.__pf.state.theme = t;
    window.__pf.render();
  }, theme);
  for (const view of views) {
    await go(view);
    const painted = await page.evaluate(() => {
      const root = document.querySelector(".pf-root");
      return Boolean(root) && root.getBoundingClientRect().height > 200 && document.body.innerText.trim().length > 40;
    });
    check(`${view} renders in ${theme}`, painted);
  }
  const themedBody = await page.evaluate(() => document.body.dataset.theme);
  check(`the page behind the app follows the ${theme} theme`, themedBody === theme, themedBody);

  // Legibility is a promise, not a preference: every piece of text has to
  // clear WCAG AA against whatever it is actually painted on.
  const failures = new Map();
  for (const view of views) {
    await go(view);
    for (const line of await page.evaluate(CONTRAST_AUDIT)) failures.set(line, view);
  }
  check(
    `every piece of text clears AA contrast in ${theme}`,
    failures.size === 0,
    [...failures.entries()].slice(0, 4).map(([line, view]) => `${view}: ${line}`).join(" | "),
  );
}
await shot("drive-dark");

// ---------- 5. narrow screens ----------
await page.setViewportSize({ width: 390, height: 844 });
await page.evaluate(() => {
  window.__pf.state.theme = "light";
  window.__pf.render();
});
await go("workspace");
const mobile = await page.evaluate(() => {
  const grid = getComputedStyle(document.querySelector(".pf-ws-grid")).gridTemplateColumns;
  const rail = getComputedStyle(document.querySelector(".pf-rail")).position;
  const bar = document.querySelector(".pf-topbar").getBoundingClientRect();
  const strip = document.querySelector(".pf-sermon-strip").getBoundingClientRect();
  return { cols: grid.split(" ").length, rail, overlap: Math.round(bar.bottom - strip.top), width: document.documentElement.scrollWidth };
});
check("workspace is one column on a phone", mobile.cols === 1, mobile.cols);
check("the rail unsticks on a phone", mobile.rail === "static", mobile.rail);
check("the header does not cover the strip", mobile.overlap <= 1, `${mobile.overlap}px`);
check("nothing forces sideways scrolling", mobile.width <= 391, `${mobile.width}px`);
await go("pipeline");
check("pipeline drops to passage and status on a phone", (await page.locator(".pf-row-hide").first().isVisible()) === false);
await shot("drive-mobile");

// ---------- 6. Pulpit stays legible and keeps the preacher's place ----------
await page.setViewportSize({ width: 834, height: 1112 });
await go("editor");
check("More lines up with the sermon tabs", await page.evaluate(() => {
  const centers = [...document.querySelectorAll(".sermon-links > button, .sermon-links .pf-nav-group-btn")]
    .map(btn => btn.getBoundingClientRect().top + btn.offsetHeight / 2);
  return centers.length === 4 && Math.max(...centers) - Math.min(...centers) <= 2;
}));
for (const selector of ['.pf-nav-btn[data-view="journal"]', '.pf-nav-btn[data-view="library"]', '.pf-avatar']) {
  await page.locator(selector).click();
  await page.locator(".sermon-return").click({ timeout: 3000 });
  check("Back to sermon from " + selector, await page.locator(".pf-doc-canvas").isVisible());
}
// A long sermon is still a single document. Moving between the tools and
// the text should neither replace the selection nor send inserts to the end.
{
  const editor = page.locator(".pf-doc-canvas");
  const menu = name => page.locator('[data-editor-menu="' + name + '"]');
  const action = name => page.locator('[data-action="' + name + '"]').first();
  await page.evaluate(() => {
    const { state, render } = window.__pf;
    const s = state.sermons[0];
    s.title = "A longer sermon title that must leave room for the timer and controls";
    s.notes.manuscript = "<h2>Opening</h2>" + "<p>Go back to the text and see how the sentence begins.</p>".repeat(550)
      + '<div class="pf-b pf-b-note">Private reminder.</div><div class="pf-b pf-b-illustration">An example.</div><div class="pf-b pf-b-application">A question.</div>';
    render();
  });
  for (const theme of ["dark", "light"]) {
    await page.evaluate(theme => {
      window.__pf.state.theme = theme;
      window.__pf.render();
    }, theme);
    const failures = await page.evaluate(CONTRAST_AUDIT);
    check("The Editor distinguishes stories from applications in " + theme, !failures.length && await editor.evaluate(el =>
      getComputedStyle(el.querySelector(".pf-b-illustration")).borderLeftStyle !==
      getComputedStyle(el.querySelector(".pf-b-application")).borderLeftStyle), failures.join(" | "));
  }
  for (const [width,height] of [[320,568],[390,844],[568,320],[667,375],[768,1024],[834,1112],[1024,768],[1440,900]]) {
    await page.setViewportSize({width,height});
    const result = await page.evaluate(() => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelector(".pf-doc-canvas h2"));
      const firstLine = range.getBoundingClientRect().top;
      const controls = [...document.querySelectorAll(".pf-topbar button,.sermon-bar button,.writing-tools button")];
      const missed = controls.filter(button => {
        const r = button.getBoundingClientRect();
        return r.width && (r.width < 44 || r.height < 44 || r.left < -1 || r.right > innerWidth + 1 ||
          !button.contains(document.elementFromPoint(r.x + r.width/2, r.y + r.height/2)));
      });
      return { firstLine, missed:missed.map(b=>b.title||b.innerText), height:document.querySelector(".writing-tools").offsetHeight,
        overflow:document.documentElement.scrollWidth-innerWidth };
    });
    check("One row of writing tools, controls reachable and manuscript visible at " + width,
      result.height <= 55 && result.firstLine < 230 && result.overflow <= 1 && !result.missed.length, JSON.stringify(result));
    if (height <= 568) {
      await menu("style").click();
      const fits = await page.locator("#writing-style").evaluate(el => {
        el.scrollTop = el.scrollHeight;
        const r = el.getBoundingClientRect();
        const last = [...el.querySelectorAll("button")].filter(b=>b.offsetWidth).at(-1);
        return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && last.getBoundingClientRect().bottom <= r.bottom + 1;
      });
      check("Last text style is reachable at " + width, fits);
      await page.keyboard.press("Escape");
    }
  }
  await page.setViewportSize({width:390,height:844});
  await action("editor-nav").click();
  check("App navigation remains available in the phone Editor", await page.locator('.pf-nav [data-view="journal"]').isVisible());
  await page.keyboard.press("Escape");
  const mark = () => editor.evaluate(el => {
    const paragraph = el.children[48];
    paragraph.scrollIntoView({block:"center"});
    el.focus({preventScroll:true});
    window.getSelection().setBaseAndExtent(paragraph.firstChild,0,paragraph.firstChild,7);
    return window.scrollY;
  });
  for (const [shortcut, panel] of [["open-assessment","[data-report]"],["open-skill","[data-craft]"]]) {
    const from = await mark();
    await page.locator('.sermon-links [data-action="nav-menu"]').click();
    await action(shortcut).click();
    const ready = await page.locator(panel).evaluate(el => el.open && document.activeElement === el.querySelector("summary"));
    await page.evaluate(reload => {
      const {state, render} = window.__pf;
      if (reload) state.sermons = structuredClone(state.sermons);
      else state.theme = state.theme === "light" ? "dark" : "light";
      render();
    }, shortcut === "open-skill");
    const kept = await page.locator(".back-to-writing").isVisible() &&
      await page.locator(panel).evaluate(el => el.open && el.previousElementSibling.matches(".back-to-writing"));
    check(shortcut + " keeps the open panel and return after a redraw", kept);
    if (!kept) continue;
    await page.locator(".back-to-writing").click();
    check(shortcut + " opens the existing panel and returns to the same selection", ready &&
      await page.evaluate(y => scrollY === y && getSelection().toString() === "Go back", from));
  }
  // Observe the selected paragraph as well as the viewport. A toolbar can
  // change the document layout even if the window never scrolls.
  const position = () => editor.evaluate(el => ({
    y: scrollY, top: el.children[48].getBoundingClientRect().top,
    selected: getSelection().toString(), focused: document.activeElement === el
  }));
  const stayedPut = (before, after) => before.y === after.y && Math.abs(before.top - after.top) < 1 &&
    after.selected === "Go back" && after.focused;
  await mark();
  const before = await position();
  await menu("style").click();
  const style = await position();
  await menu("export").click();
  const exported = await position();
  const expanded = await page.locator(".writing-tools [aria-expanded=true]").count();
  const formats = await page.locator("#writing-export button:visible").count();
  check("Only one writing menu opens and the selection stays put", expanded === 1 && formats === 4 &&
    stayedPut(before, style) && stayedPut(before, exported), JSON.stringify({before, style, exported, expanded, formats}));
  await page.keyboard.press("Escape");
  await page.locator('.writing-tools [data-format="bold"]').click();
  check("Bold affects the selected words only", await editor.evaluate(el => el.children[48].querySelector("b,strong")?.textContent === "Go back"));
  const formatted = await position();
  await menu("bible").click();
  const bible = await position();
  await action("open-scripture").click();
  await action("scripture-text").fill("Temporary verse");
  const dialogY = await page.evaluate(() => scrollY);
  await page.locator('button[data-action="scripture-close"]').click();
  const canceled = await position();
  check("Cancel restores the selection inside formatted text", stayedPut(formatted, bible) && stayedPut(formatted, canceled),
    JSON.stringify({formatted, bible, dialogY, canceled}));
  for (const [format,close] of [["doc","Cancel"],["pdf","backdrop"],["pdf","Escape"]]) {
    await menu("export").click();
    await action("editor-export-" + format).click();
    const overlay = page.locator('[data-overlay][data-action="export-confirm-cancel"]');
    const privateByDefault = !await overlay.locator("input").isChecked();
    if (close === "Escape") await page.keyboard.press("Escape");
    else if (close === "backdrop") await overlay.click({position:{x:3,y:3}});
    else await overlay.getByRole("button", {name:"Cancel"}).click();
    const closed = !await overlay.isVisible();
    check("Dismissing " + format + " via " + close + " restores the selected words and focus",
      privateByDefault && closed && stayedPut(canceled, await position()));
  }
  await menu("bible").click();
  await action("open-scripture").click();
  await action("scripture-text").fill("Test passage for the manuscript.");
  await action("scripture-insert").click();
  await editor.waitFor();
  await page.waitForFunction(() => document.activeElement?.matches(".pf-doc-canvas"));
  const count = await page.locator("[data-editor-words]").innerText();
  await page.keyboard.type("Continue here.");
  check("Scripture and the next sentence stay by the selected paragraph", await editor.evaluate(el =>
    el.children[49].matches(".pf-b-scripture") && el.children[50].textContent === "Continue here." &&
    el.children[51].textContent.startsWith("Go back") && el.lastElementChild.textContent === "A question."));
  const twoMoreWords = last => {
    const asNumber = text => Number(text.replace(/\D/g, ""));
    return asNumber(document.querySelector("[data-editor-words]").textContent) === asNumber(last) + 2;
  };
  const counted = await page.waitForFunction(twoMoreWords, count, {timeout:3000}).catch(() => false);
  check("Live word count includes the last two typed words", Boolean(counted));
  check("Writing retains the assessment and practice panels", await page.locator("[data-report], [data-craft]").count()===2);
  await page.locator('.sermon-links [data-action="nav-menu"]').click();
  await action("open-skill").click();
  await page.evaluate(() => {
    const { state, render } = window.__pf;
    state.sermons[0].notes.manuscript += "<p>A newer draft.</p>";
    render();
  });
  check("Coaching discards the previous return point when the draft changes",
    await page.locator(".back-to-writing").isHidden() && (await editor.innerText()).endsWith("A newer draft."));
  await page.evaluate(()=>scrollTo(0,0));
  await page.setViewportSize({width:834,height:1112});
}

await page.evaluate(() => {
  const { state, render } = window.__pf;
  state.sermons[0].title = "No Condemnation, Living by the Spirit and Walking in Freedom";
  state.sermons[0].notes.manuscript = [
    "<h2>Opening</h2>",
    '<div class="pf-b pf-b-note"><p>Pause here.</p></div>',
    '<div class="pf-b pf-b-scripture" data-pulpit="1"><div class="pf-scripture-ref">John 1:1</div><p>In the beginning</p></div>',
    '<div class="pf-b pf-b-scripture" data-pulpit="0">Study only</div>',
    '<div class="pf-b pf-b-cue">Play video</div>',
    '<div class="pf-b pf-b-slide">Show the text</div>',
    '<div class="pf-b pf-b-illustration">Picture a dark street.</div>',
    '<div class="pf-b pf-b-application">Consider the question.</div>',
    '<div class="pf-b pf-b-quote">A quotation</div>',
    "<p>IF TIME: extra illustration</p>",
    "<p>Return to this paragraph.</p>",
    "<p>This paragraph gives us room to scroll while reading a long manuscript.</p>".repeat(12),
    "<h2>IF TIME: example</h2><p>Example</p><h2>Closing</h2><p>Response</p>",
  ].join("");
  render();
});
await page.locator('.sermon-links [data-view="pulpit"]').click();
for (const appTheme of ["light", "dark"]) {
  for (const theme of ["light", "dark", "contrast"]) {
    await page.evaluate(([outer, reader]) => {
      const { state, ui, render } = window.__pf;
      state.theme = outer;
      state.pulpitPrefs.theme = reader;
      ui.pulpit.panel = "display";
      render();
    }, [appTheme, theme]);
    const failures = await page.evaluate(CONTRAST_AUDIT);
    check("Pulpit text, labels and controls clear AA in " + appTheme + "/" + theme,
      await page.locator(".pf-pulpit-section .pf-b:visible").count() === 7 && !failures.length, failures.join(" | "));
    check("Illustration and application have distinct labels and borders in " + appTheme + "/" + theme,
      await page.evaluate(() => {
        const story = document.querySelector(".pf-b-illustration");
        const application = document.querySelector(".pf-b-application");
        return getComputedStyle(story, "::before").color !== getComputedStyle(application, "::before").color &&
          getComputedStyle(story).borderLeftStyle !== getComputedStyle(application).borderLeftStyle;
      }));
  }
}
await page.keyboard.press("Escape");
for (const [width, height] of [[320,568], [390,844], [568,320], [667,375], [844,390], [834,1112], [1024,768], [1112,834], [1280,800], [1440,900]]) {
  await page.setViewportSize({width, height});
  const fits = await page.evaluate(() => {
    const reader = document.querySelector("[data-pulpit-body]");
    const controls = document.querySelectorAll('.pf-pulpit-bar button, [data-practice-timer]');
    return reader.clientHeight > innerHeight * 0.45 && reader.scrollWidth <= reader.clientWidth + 1 &&
      [...controls].every(el => {
        const r = el.getBoundingClientRect();
        return !r.width || (r.left >= -1 && r.right <= innerWidth + 1 && r.top >= 0 && r.bottom <= innerHeight + 1);
      });
  });
  check("Pulpit fits " + width + "x" + height, fits);
  const arrow = await page.locator('[data-action="pulpit-exit"] svg').boundingBox();
  check("Exit arrow keeps its full size at " + width, arrow?.width >= 21 && arrow.height >= 21, arrow?.width);
  if (height <= 568) {
    await page.locator('[data-action="pulpit-settings"]').click();
    check("Settings leave the timer accessible at " + width, await page.evaluate(() => {
      const panel = document.querySelector(".pf-pulpit-settings");
      const button = document.querySelector(".pf-pulpit-start");
      const r = button.getBoundingClientRect();
      const visible = button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      panel.scrollTop = panel.scrollHeight;
      return visible && panel.getBoundingClientRect().bottom <= document.querySelector(".pf-pulpit-bar.bottom").getBoundingClientRect().top &&
        panel.lastElementChild.getBoundingClientRect().bottom <= panel.getBoundingClientRect().bottom;
    }));
    await page.keyboard.press("Escape");
  }
}
await page.setViewportSize({width:390, height:844});
const anchor = page.getByText("Return to this paragraph.", {exact:true});
await anchor.evaluate(el => el.scrollIntoView({block:"start"}));
const anchored = () => anchor.evaluate(el =>
  Math.abs(el.getBoundingClientRect().top - el.closest("main").getBoundingClientRect().top) < 3);
await page.locator(".pf-pulpit-start").click();
await page.waitForTimeout(3800);
check("Timer runs and controls remain visible after idle", await page.evaluate(() => {
  const controls = ['[data-action="pulpit-exit"]', '[data-practice-timer]', '.pf-pulpit-start', '.pf-pulpit-nav'];
  return document.querySelector('[data-practice-timer]').textContent !== "0:00" &&
    controls.every(sel => document.querySelector(sel).checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }));
}));
await page.locator("[data-practice-timer]").click();
check("Tapping the clock pauses without losing the reading position",
  await page.locator(".pf-pulpit-start").innerText() === "Resume" && await anchored());
for (const selector of ['[data-action="pulpit-font"][data-delta="1"]', '[data-action="pulpit-theme"]', '.pf-optional']) {
  await page.locator(selector).click();
  check("Keep the same paragraph after " + selector, await anchored());
}
await page.locator('[data-action="pulpit-settings"]').click();
check("Changing theme from an open panel redraws the manuscript only once", await page.evaluate(() => {
  const observer = new MutationObserver(() => {});
  observer.observe(document.getElementById("app"), {childList:true});
  document.querySelector('[data-action="pulpit-theme"]').click();
  const updates = observer.takeRecords().filter(record => record.addedNodes.length);
  observer.disconnect();
  return updates.length === 1 && !document.querySelector(".pf-pulpit-settings");
}));
await page.locator('[data-action="pulpit-settings"]').click();
await page.locator('[data-key="showCues"]').click();
check("Hide both slide and media cues without losing position",
  await page.locator(".pf-pulpit-section :is(.pf-b-slide, .pf-b-cue):visible").count() === 0 && await anchored());
await page.locator('.pf-pulpit-settings [data-mode="scroll"]').click();
await page.keyboard.press("Escape");
await page.emulateMedia({ reducedMotion: "reduce" });
await page.locator('.pf-pulpit-nav [data-action="pulpit-next"]').click();
await page.locator(".pf-pulpit-section.current").filter({hasText: "Closing"}).waitFor({timeout:3000});
check("Scroll to a short final section with IF TIME hidden", await page.locator(".pf-pulpit-count").innerText() === "2 / 2");
await page.locator('[data-aid="none"]').click();
await page.locator('[data-aid="text"]').click();
check("Switching aids keeps the section", await page.locator(".pf-pulpit-count").innerText() === "2 / 2");
await page.locator('[data-action="pulpit-exit"]').click();
check("Exit returns to the Editor after an aid change", await page.locator(".pf-doc-canvas").isVisible());
await page.setViewportSize({width:320,height:568});
const entry = await page.evaluate(() => {
  const {state,render} = window.__pf;
  const s = state.sermons[0];
  s.notes.manuscript = "<h2>Opening</h2><p>What if time stood still?</p>" + "<p>A longer sermon.</p>".repeat(80);
  s.hideOptional = false;
  render();
  window.scrollTo(0,1200);
  const button = document.querySelector('.sermon-links [data-view="pulpit"]');
  const r = button.getBoundingClientRect();
  return { y: scrollY, accessible: button.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)),
    phase: s.activePhase, guided:s.guided, runs:s.practice.runs };
});
check("Pulpit is reachable mid-manuscript", entry.y > 0 && entry.accessible);
await page.locator('.sermon-links [data-view="pulpit"]').click();
check("Hide IF TIME is absent without optional text", await page.locator(".pf-optional").count() === 0);
await page.evaluate(() => {
  const {state,render} = window.__pf;
  state.sermons[0].notes.manuscript += "<h2>IF TIME</h2><p>Extra illustration</p>";
  render();
});
await page.locator(".pf-optional").click();
check("A standalone IF TIME heading can be hidden", await page.locator(".pf-pulpit-count").innerText() === "1 / 1");
await page.locator(".pf-optional").click();
check("Show IF TIME restores the optional section", await page.locator(".pf-pulpit-count").innerText() === "1 / 2");
const elapsedSeconds = await page.evaluate(() => {
  const {state,ui,render} = window.__pf;
  ui.practice.seconds = state.sermons[0].maximum * 60 + 15;
  render();
  return ui.practice.seconds;
});
check("Over-limit timer stays separate from Resume at 320px", await page.evaluate(() =>
  document.querySelector(".pf-pulpit-start").getBoundingClientRect().left -
    document.querySelector("[data-practice-timer]").getBoundingClientRect().right >= 4));
for (const aid of ["cues", "none"]) {
  await page.locator('[data-aid="' + aid + '"]').click();
  const previousTheme = await page.locator(".pf-recall").getAttribute("class");
  await page.locator('[data-action="pulpit-theme"]').click();
  check("Timer and theme controls in " + aid, await page.evaluate(() =>
    !!document.querySelector(".pf-recall-timer.limit") && !!document.querySelector(".pf-pulpit-start.go") &&
    document.querySelector(".pf-recall").scrollWidth <= innerWidth) &&
    await page.locator(".pf-recall").getAttribute("class") !== previousTheme);
}
await page.locator('[data-action="flow-finish"]').click();
check("Finish saves exactly one run and restores the original Editor position and prep phase",
  await page.evaluate(({entry,elapsedSeconds}) => {
    const {state,ui} = window.__pf;
    const s = state.sermons[0];
    return state.view === "editor" && window.scrollY === entry.y && s.activePhase === entry.phase && s.guided === entry.guided &&
      s.practice.runs === (entry.runs || 0) + 1 && s.practice.lastSeconds === elapsedSeconds &&
      s.practice.history.at(-1).seconds === elapsedSeconds && !ui.practice.seconds;
  }, {entry,elapsedSeconds}));
await page.emulateMedia({ reducedMotion: "no-preference" });


// Sunday coach uses a fixture. No remote auth, media or model requests.
const sundayFixture = {
  title: "Hope <img> | Pastor | 12.20.2026", published_at: "2026-12-20T14:09:00Z",
  status: "ready", video_id: "v1dEo123456",
  report: { skill: "Transitions", exercise: "Practice the bridge.", question: "What connects these ideas?",
    evidence: {version:1, kind:"ASR", context:{seconds:4550,quote:"A second example <img> from this message"}},
    strength: { seconds: 92, quote: "Read the passage", feedback: "You anchored the point." },
    growth: { seconds: 4504, quote: "Moving on", feedback: "Name the connection." } }
};
let resolveLate;
let recoveryHits = 0;
const delayed = new Promise(resolve => { resolveLate = resolve; });
await page.route("**/api/sunday", async route => {
  const token = route.request().headers()["x-preachflow-auth"];
  if (token === "pending") await delayed;
  if (token === "recover" && ++recoveryHits === 1) return route.fulfill({status:503, json:{}});
  await route.fulfill({ json: { reports: token === "other" ? [] : [sundayFixture,
    {...sundayFixture, report:{...sundayFixture.report,evidence:undefined}, video_id:"earlier_123", title:"Earlier", published_at:"2026-12-13T14:09:00Z"}] } });
});
await page.evaluate(() => {
  const {state, ui, render} = window.__pf;
  state.view = "home";
  state.sermons[0].date = "2026-12-20";
  state.preachingProfile.onboarded = true;
  state.sermons[0].title = "Hope <img>";
  ui.auth.user = {id:"fixture", email:"fixture@example.invalid"};
  ui.auth.accessToken = "fixture";
  render();
});
const coach = page.locator(".sunday-coach");
await coach.locator("summary").first().click({timeout:4000});
check("Private feedback escapes titles and links to the matching sermon and recording",
  await coach.locator("img").count() === 0 && await coach.locator("[data-sermon-card]").count() === 1 &&
  await coach.locator("a").first().getAttribute("href") === "https://www.youtube.com/watch?v=v1dEo123456&t=92s");
check("Caption evidence and context appear only for checked reports",
  await coach.getByText("Listen in context", {exact:true}).count() === 1 &&
  (await coach.locator("small").first().innerText()).includes("auto-captions") &&
  await coach.locator("a").nth(2).getAttribute("href") === "https://www.youtube.com/watch?v=v1dEo123456&t=4550s" &&
  (await coach.locator(".sunday-history small").textContent()).includes("Replay each moment"));
for (const width of [320,390,1024]) {
  await page.setViewportSize({ width, height: 780 });
  check("Sunday coach fits at " + width, await coach.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth));
}
await page.evaluate(() => {
  const {state,render} = window.__pf;
  state.sermons[0].date = "2026-12-27";
  state.sermons[0].guided = false;
  state.sermons[0].imported = false;
  state.view = "workspace"; render();
});
check("The next prep session offers the prior exercise", await page.locator("[data-sunday=prep]").textContent({timeout:3000}).then(t=>t.includes("Practice the bridge.")));
await page.locator("[data-sunday=prep] summary").click({timeout:4000});
for (const width of [320,390,1024,1440]) {
  await page.setViewportSize({width,height:820});
  check("Practice aligns with adjacent Prep sections at " + width, await page.locator("[data-sunday=prep]").evaluate(el => {
    const padding = node => parseFloat(getComputedStyle(node).paddingLeft);
    const box = el.querySelector("summary").getBoundingClientRect();
    return padding(el) > 0 && padding(el) === padding(el.previousElementSibling) &&
      box.left >= 12 && box.right <= innerWidth - 12 && el.scrollWidth <= el.clientWidth;
  }));
}
await page.evaluate(() => window.__pf.render());
check("Practice stays open on redraw", await page.locator("[data-sunday=prep] details[open]").count() === 1);
await page.evaluate(() => { window.__pf.state.view="debrief"; window.__pf.render(); });
check("Debrief header precedes and aligns with Sunday coach", await coach.evaluate(el => {
  const head = el.parentElement.previousElementSibling;
  return head?.matches(".pf-page-read > .pf-page-head") &&
    Math.abs(head.querySelector("h1").getBoundingClientRect().left-el.getBoundingClientRect().left) < 1 &&
    head.getBoundingClientRect().bottom <= el.getBoundingClientRect().top;
}));
for (const key of ["v1dEo123456","history","earlier_123"]) {
  await page.locator('[data-sunday-key="' + key + '"] > summary').click({timeout:4000});
}
await page.evaluate(() => { window.__pf.state.theme="dark"; window.__pf.render(); });
check("Debrief retains both reports and Earlier recordings on redraw", await coach.locator("details[open]").count() === 3);
check("Hour timestamps keep the exact YouTube offset", await coach.locator("a").nth(1).evaluate(a =>
  a.textContent.includes("1:15:04") && a.href.endsWith("t=4504s")));
const offlineRead = page.waitForResponse(r => r.url().endsWith("/api/sunday") && r.status() === 503);
await page.evaluate(() => { window.__pf.ui.auth.accessToken = "recover"; window.__pf.render(); });
await (await offlineRead).finished();
await page.evaluate(() => { window.__pf.state.view = "home"; window.__pf.render(); });
await coach.waitFor({state:"visible",timeout:4000});
check("Transient read failures retry on the next visit", recoveryHits === 2);
const lateRequest = page.waitForRequest(r => r.url().endsWith("/api/sunday") && r.headers()["x-preachflow-auth"] === "pending");
await page.evaluate(() => {
  const {ui,state,render} = window.__pf;
  state.view="debrief"; ui.auth.accessToken="pending"; render();
});
await lateRequest;
await page.evaluate(() => {
  const {ui,render} = window.__pf;
  ui.auth.user={id:"other"}; ui.auth.accessToken="other"; render();
});
const lateResponse = page.waitForResponse(r => r.url().endsWith("/api/sunday") && r.request().headers()["x-preachflow-auth"] === "pending");
resolveLate();
await (await lateResponse).finished();
check("A delayed report stays private after an account switch", await coach.count() === 0);

// ---------- 7. the public pages carry the same language ----------
// The marketing homepage, the philosophy page, and a share link all have
// their own inline styles, so they are checked as their own pages.
const PUBLIC_PAGES = [
  ["landing", "/"],
  ["philosophy", "/philosophy.html"],
  ["share link", "/share.html?t=drive-demo"],
];
const DEMO_SHARE = {
  header: { passage: "Ephesians 3:1-13", series: "Family Matters", date: "Sunday", title: "The Church on Display", bigIdea: "The church itself is the display of God's wisdom." },
  label: "Production team link",
  blocks: [{ label: "Outline", text: "1. The mystery\n2. The minister\n3. The display" }],
  updatedAt: new Date().toISOString(),
};
for (const [label, url] of PUBLIC_PAGES) {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`${BASE}${url}`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(700);
  // A share link with no real token shows its error state; fill it with a
  // demo payload so the reading styles are the thing being checked.
  if (label === "share link") {
    await page.evaluate((payload) => {
      if (typeof renderPayload === "function") renderPayload(payload);
    }, DEMO_SHARE);
    await page.waitForTimeout(400);
  }
  // Scroll the whole page so anything that reveals on scroll is painted
  // before it is measured.
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  for (let y = 0; y < height; y += 600) {
    await page.evaluate((top) => window.scrollTo({ top, behavior: "instant" }), y);
    await page.waitForTimeout(90);
  }
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await page.waitForTimeout(300);

  const shape = await page.evaluate(() => {
    const rounded = [];
    const shadowed = [];
    for (const el of document.querySelectorAll("*")) {
      const cs = getComputedStyle(el);
      if (cs.borderRadius && !/^0px( 0px)*$/.test(cs.borderRadius)) rounded.push(el.className || el.tagName);
      if (cs.boxShadow !== "none" && !cs.boxShadow.includes("inset")) shadowed.push(el.className || el.tagName);
    }
    const face = (sel) => {
      const el = document.querySelector(sel);
      return el ? getComputedStyle(el).fontFamily : "";
    };
    return {
      rounded: rounded.slice(0, 4),
      shadowed: shadowed.slice(0, 4),
      display: face("h1"),
      mono: face(".eyebrow, .kind, .nav-links a, .meta"),
    };
  });
  check(`${label}: nothing rounded, nothing shadowed`, shape.rounded.length === 0 && shape.shadowed.length === 0, [...shape.rounded, ...shape.shadowed].join(", "));
  check(`${label}: display face on the headline`, /Montserrat/i.test(shape.display), shape.display);
  check(`${label}: labels are monospace`, /Plex Mono|monospace/i.test(shape.mono), shape.mono);
  const publicFailures = await page.evaluate(CONTRAST_AUDIT);
  check(`${label}: every piece of text clears AA contrast`, publicFailures.length === 0, publicFailures.slice(0, 3).join(" | "));
  await shot(`drive-public-${label.replace(/\s+/g, "-")}`);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  check(`${label}: no sideways scrolling on a phone`, width <= 391, `${width}px`);
}

await browser.close();
console.log(results.join("\n"));
console.log(`\nJS errors: ${errors.length}`);
errors.slice(0, 10).forEach((err) => console.log("  " + err));
process.exit(results.some((line) => line.startsWith("FAIL")) || errors.length ? 1 : 0);
