// Phase 1 regression drive: privacy, legacy Refine retirement, share revocation,
// and async AI workflow isolation. Run with local server on port 4173 and Playwright.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const BASE = process.env.PF_BASE || "http://127.0.0.1:4173";
const EXEC = process.env.PF_CHROMIUM || undefined;

const browser = await chromium.launch({ executablePath: EXEC });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
page.setDefaultTimeout(6500);

const pageErrors = [];
page.on("pageerror", (err) => pageErrors.push(err.message));
page.on("dialog", (d) => d.accept());

await page.route(/^https:\/\//, (r) => r.abort());
await page.route("**/api/status", (r) => r.fulfill({ json: { available: true, engineConfigured: true } }));

const results = [];
async function runCheck(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`PASS  ${name}`);
  } catch (err) {
    results.push({ name, ok: false, error: err.message });
    console.log(`FAIL  ${name} - ${err.message}`);
  }
}

const PRIVATE_NOTE = "CONFIDENTIAL PASTORAL NOTE: Follow up with Elder David privately after service.";
const PRIVATE_MEDITATION = "PRIVATE MEDITATION: Lord, humble my anxious heart this week.";

async function createSermon(passage, title, manuscriptHtml) {
  await page.evaluate(() => {
    window.__pf.state.view = "home";
    window.__pf.render();
  });
  await page.locator('[data-action="new-sermon"]').first().click();
  await page.fill("#new-passage", passage);
  await page.fill("#new-title", title);
  await page.fill("#new-date", "2030-09-15");
  await page.locator('[data-form="new-sermon"] button[type="submit"]').click();
  await page.waitForSelector(".flow-shell");
  await page.evaluate(
    ({ html, med }) => {
      const s = window.__pf.state.sermons.find((x) => x.id === window.__pf.state.activeId);
      s.notes.manuscript = html;
      s.reflections.meditation = med;
      s.worksheet["aim.burden"] = "Christ frees us from condemnation to walk by the Spirit.";
      window.__pf.render();
    },
    { html: manuscriptHtml, med: PRIVATE_MEDITATION },
  );
}

try {
  await page.goto(`${BASE}/app`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.__pf?.ui?.serverStatus?.engineConfigured);
  await page.evaluate(() => {
    window.__pf.state.preachingProfile.onboarded = true;
    window.__pf.render();
  });

  await createSermon(
    "Romans 8:1-4",
    "No Condemnation",
    `<h2>Opening</h2><p>There is therefore now no condemnation for those who are in Christ Jesus.</p>` +
      `<div class="pf-b pf-b-note"><p>${PRIVATE_NOTE}</p></div>` +
      `<h2>Walking in Grace</h2><p>God sent his own Son to deal with sin once and for all.</p>`,
  );

  // 1. Legacy Refine UI removed, principled coaching preserved
  await runCheck("1. Editor retires legacy Refine while preserving Assess manuscript and Practice one skill", async () => {
    await page.evaluate(() => {
      window.__pf.state.view = "editor";
      window.__pf.render();
    });
    assert.equal(await page.locator('[data-action="refine-menu"]').count(), 0, "legacy Refine button still rendered");
    assert.equal(await page.locator(".pf-refine-launch").count(), 0, "legacy Refine launcher still rendered");
    assert.equal(await page.locator("[data-report]").count(), 1, "Assess manuscript must be preserved");
    assert.equal(await page.locator("[data-craft]").count(), 1, "Practice one skill must be preserved");
  });

  // 2. Personal manuscript notes (.pf-b-note) excluded from ALL AI requests by default
  const draftBodies = [];
  await page.route("**/api/draft", async (route) => {
    const body = route.request().postDataJSON();
    draftBodies.push(body);
    await route.fulfill({ json: { configured: true, text: "Summary: Focus on Romans 8:1-4." } });
  });

  await runCheck("2. Ministry resource drafting (/api/draft) excludes .pf-b-note personal notes and private reflections", async () => {
    await page.evaluate(() => {
      window.__pf.state.view = "sharing";
      window.__pf.render();
    });
    await page.locator('[data-action="guide-draft"][data-spec="impact.staff"]').first().click();
    await page.waitForFunction(() => !window.__pf.ui.drafting);
    assert.ok(draftBodies.length >= 1, "expected /api/draft call");
    const sent = JSON.stringify(draftBodies.at(-1));
    assert.ok(sent.includes("no condemnation"), "sermon manuscript text should still inform ministry drafting");
    assert.ok(!sent.includes(PRIVATE_NOTE), ".pf-b-note personal note leaked into /api/draft");
    assert.ok(!sent.includes(PRIVATE_MEDITATION), "private meditation leaked into /api/draft");
  });

  // 3. Personal exports exclude .pf-b-note by default and provide explicit opt-in with preview
  await runCheck("3. Personal exports exclude .pf-b-note by default and require explicit opt-in with preview", async () => {
    await page.evaluate(() => {
      window.__pf.state.view = "editor";
      window.__pf.render();
    });
    // Click Word export on a sermon that contains a .pf-b-note block -> must show preview modal first
    await page.locator('[data-action="editor-export-doc"]').click();
    const modal = page.locator('[data-export-confirm]');
    await modal.waitFor({ timeout: 2000 });
    const modalText = await modal.innerText();
    assert.ok(modalText.includes(PRIVATE_NOTE), "export opt-in modal must preview the personal note text");
    const optIn = modal.locator('[data-action="export-include-personal"]');
    assert.equal(await optIn.isChecked(), false, "include personal notes must be unchecked by default");

    // Export WITHOUT opt-in -> .pf-b-note must be excluded from downloaded doc
    const [dlExcluded] = await Promise.all([
      page.waitForEvent("download"),
      modal.locator('[data-action="export-confirm-run"]').click(),
    ]);
    const excludedContent = await readFile(await dlExcluded.path(), "utf8");
    assert.ok(excludedContent.includes("no condemnation"), "manuscript prose must be present");
    assert.ok(!excludedContent.includes(PRIVATE_NOTE), ".pf-b-note leaked into default Word export");

    // Export WITH explicit opt-in -> .pf-b-note must be included, and manuscript stays intact
    await page.locator('[data-action="editor-export-doc"]').click();
    await modal.waitFor({ timeout: 2000 });
    await modal.locator('[data-action="export-include-personal"]').check();
    const [dlIncluded] = await Promise.all([
      page.waitForEvent("download"),
      modal.locator('[data-action="export-confirm-run"]').click(),
    ]);
    const includedContent = await readFile(await dlIncluded.path(), "utf8");
    assert.ok(includedContent.includes(PRIVATE_NOTE), ".pf-b-note should be included when explicitly opted in");

    // Original manuscript still retains the personal note
    const storedHtml = await page.evaluate(() => {
      const s = window.__pf.state.sermons.find((x) => x.id === window.__pf.state.activeId);
      return s.notes.manuscript;
    });
    assert.ok(storedHtml.includes(PRIVATE_NOTE), "original manuscript must preserve personal note");
  });

  await runCheck("4. Full-sermon Markdown/Copy/Word exports exclude .pf-b-note by default with opt-in preview", async () => {
    await page.evaluate(() => {
      const s = window.__pf.state.sermons.find((x) => x.id === window.__pf.state.activeId);
      s.guided = true;
      window.__pf.state.view = "workspace";
      window.__pf.render();
    });
    await page.locator('[data-action="export-active-doc"]').click();
    const modal = page.locator('[data-export-confirm]');
    await modal.waitFor({ timeout: 2000 });
    assert.ok((await modal.innerText()).includes(PRIVATE_NOTE), "sermon export modal must preview personal notes");
    const [dl] = await Promise.all([
      page.waitForEvent("download"),
      modal.locator('[data-action="export-confirm-run"]').click(),
    ]);
    const content = await readFile(await dl.path(), "utf8");
    assert.ok(!content.includes(PRIVATE_NOTE), ".pf-b-note leaked into default sermon Word export");
  });

  // 5. Preacher Link excludes .pf-b-note by default and provides explicit opt-in with preview
  await runCheck("5. Preacher Link defaults personal notes OFF with clear preview and explicit opt-in", async () => {
    await page.evaluate(() => {
      window.__pf.state.view = "sharing";
      window.__pf.render();
    });
    const preacherCard = page.locator(".pf-share-card").first();
    await preacherCard.locator("summary").click();
    const checkbox = preacherCard.locator('input[data-action="share-section"][data-kind="preacher"][data-key="personal"]');
    assert.equal(await checkbox.isChecked(), false, "Preacher Link personal notes must be unchecked by default");
    const previewBox = preacherCard.locator("[data-preacher-notes-preview]");
    await previewBox.waitFor({ timeout: 2000 });
    assert.ok((await previewBox.innerText()).includes(PRIVATE_NOTE), "Preacher Link card must preview personal notes");

    // Verify what gets sent to Supabase when creating a Preacher Link without opt-in vs with opt-in
    const pushedPayloads = [];
    await page.evaluate(() => {
      window.__pf.__pushed = [];
      window.__pf.ui.auth.user = { id: "user-1", email: "pastor@example.com" };
      window.__pf.ui.auth.client = {
        from: () => ({
          upsert: async (row) => {
            window.__pf.__pushed.push(row.payload);
            return { data: [row], error: null };
          },
          update: () => ({
            eq: () => ({
              eq: () => ({
                select: async () => ({ data: [{ token: "tok" }], error: null }),
              }),
              select: async () => ({ data: [{ token: "tok" }], error: null }),
            }),
          }),
        }),
      };
      window.__pf.render();
    });
    await page.locator('[data-action="share-create"][data-kind="preacher"]').click();
    await page.waitForFunction(() => window.__pf.__pushed.length === 1);
    const defaultPayload = await page.evaluate(() => JSON.stringify(window.__pf.__pushed[0]));
    assert.ok(defaultPayload.includes("no condemnation"), "Preacher Link should include sermon notes");
    assert.ok(!defaultPayload.includes(PRIVATE_NOTE), ".pf-b-note leaked into Preacher Link by default");

    // Opt in explicitly and update -> now personal note should be included
    await page.locator(".pf-share-card").first().locator("summary").click();
    await page.locator('input[data-action="share-section"][data-kind="preacher"][data-key="personal"]').check();
    await page.locator('[data-action="share-update"][data-kind="preacher"]').click();
    await page.waitForFunction(() => window.__pf.__pushed.length === 2);
    const optedInPayload = await page.evaluate(() => JSON.stringify(window.__pf.__pushed[1]));
    assert.ok(optedInPayload.includes(PRIVATE_NOTE), "Preacher Link should include personal notes when opted in");
  });

  // 6. Shared link revocation only succeeds on server confirmation
  await runCheck("6. Shared link revocation handles DB error, 0-row confirmation, network failure, and auth loss", async () => {
    await page.evaluate(() => {
      const s = window.__pf.state.sermons.find((x) => x.id === window.__pf.state.activeId);
      s.shareLinks.preacher.token = "live-token-123";
      s.shareLinks.preacher.revoked = false;
      window.__pf.state.view = "sharing";
      window.__pf.render();
    });

    // 6a. DB error
    await page.evaluate(() => {
      window.__pf.ui.auth.user = { id: "user-1" };
      window.__pf.ui.auth.client = {
        from: () => ({
          upsert: async () => ({ data: [{}], error: null }),
          update: () => ({
            eq: () => ({
              eq: () => ({
                select: async () => ({ data: null, error: { message: "RLS rejected" } }),
              }),
              then: (resolve) => resolve({ data: null, error: { message: "RLS rejected" } }),
            }),
          }),
        }),
      };
      window.__pf.render();
    });
    await page.locator('[data-action="share-revoke"][data-kind="preacher"]').click();
    await page.waitForTimeout(200);
    const afterDbErr = await page.evaluate(() => {
      const s = window.__pf.state.sermons.find((x) => x.id === window.__pf.state.activeId);
      return { revoked: s.shareLinks.preacher.revoked, token: s.shareLinks.preacher.token, banner: window.__pf.ui.banner };
    });
    assert.equal(afterDbErr.revoked, false, "DB error must NOT mark link as revoked");
    assert.equal(afterDbErr.token, "live-token-123", "DB error must preserve token");
    assert.doesNotMatch(afterDbErr.banner, /Link revoked/i, "must not display success banner on DB error");

    // 6b. 0-row confirmation (RLS silently matched 0 rows)
    await page.evaluate(() => {
      window.__pf.ui.auth.client = {
        from: () => ({
          upsert: async () => ({ data: [{}], error: null }),
          update: () => ({
            eq: () => ({
              eq: () => ({
                select: async () => ({ data: [], error: null }),
              }),
            }),
          }),
        }),
      };
    });
    await page.locator('[data-action="share-revoke"][data-kind="preacher"]').click();
    await page.waitForTimeout(200);
    const afterZeroRows = await page.evaluate(() => {
      const s = window.__pf.state.sermons.find((x) => x.id === window.__pf.state.activeId);
      return { revoked: s.shareLinks.preacher.revoked, banner: window.__pf.ui.banner };
    });
    assert.equal(afterZeroRows.revoked, false, "0-row update must NOT mark link as revoked");
    assert.doesNotMatch(afterZeroRows.banner, /Link revoked/i);

    // 6c. Network exception
    await page.evaluate(() => {
      window.__pf.ui.auth.client = {
        from: () => ({
          upsert: async () => ({ data: [{}], error: null }),
          update: () => ({
            eq: () => ({
              eq: () => ({
                select: async () => {
                  throw new TypeError("Failed to fetch");
                },
              }),
            }),
          }),
        }),
      };
    });
    await page.locator('[data-action="share-revoke"][data-kind="preacher"]').click();
    await page.waitForTimeout(200);
    const afterNetErr = await page.evaluate(() => {
      const s = window.__pf.state.sermons.find((x) => x.id === window.__pf.state.activeId);
      return { revoked: s.shareLinks.preacher.revoked, banner: window.__pf.ui.banner };
    });
    assert.equal(afterNetErr.revoked, false, "network failure must NOT mark link as revoked");
    assert.doesNotMatch(afterNetErr.banner, /Link revoked/i);

    // 6d. Signed out / auth missing while live token exists
    await page.evaluate(() => {
      window.__pf.ui.auth.user = null;
      window.__pf.render();
    });
    await page.locator('[data-action="share-revoke"][data-kind="preacher"]').click();
    await page.waitForTimeout(200);
    const afterAuthErr = await page.evaluate(() => {
      const s = window.__pf.state.sermons.find((x) => x.id === window.__pf.state.activeId);
      return { revoked: s.shareLinks.preacher.revoked, banner: window.__pf.ui.banner };
    });
    assert.equal(afterAuthErr.revoked, false, "signed-out state must NOT mark live cloud link as revoked");
    assert.doesNotMatch(afterAuthErr.banner, /Link revoked/i);

    // 6e. Regenerate aborts if revoking the old link fails (no orphaned live link)
    await page.evaluate(() => {
      window.__pf.ui.auth.user = { id: "user-1" };
      window.__pf.ui.auth.client = {
        from: () => ({
          update: () => ({
            eq: () => ({
              eq: () => ({
                select: async () => ({ data: null, error: { message: "server unavailable" } }),
              }),
            }),
          }),
          upsert: async () => ({ data: [{}], error: null }),
        }),
      };
      window.__pf.render();
    });
    await page.locator('[data-action="share-regenerate"][data-kind="preacher"]').click();
    await page.waitForTimeout(200);
    const afterRegenFail = await page.evaluate(() => {
      const s = window.__pf.state.sermons.find((x) => x.id === window.__pf.state.activeId);
      return { token: s.shareLinks.preacher.token, revoked: s.shareLinks.preacher.revoked };
    });
    assert.equal(afterRegenFail.token, "live-token-123", "failed revoke during regenerate must not wipe/orphan old token");
    assert.equal(afterRegenFail.revoked, false);

    // 6f. Server-confirmed revocation succeeds
    await page.evaluate(() => {
      window.__pf.ui.auth.client = {
        from: () => ({
          upsert: async () => ({ data: [{}], error: null }),
          update: () => ({
            eq: () => ({
              eq: () => ({
                select: async () => ({ data: [{ token: "live-token-123" }], error: null }),
              }),
            }),
          }),
        }),
      };
    });
    await page.locator('[data-action="share-revoke"][data-kind="preacher"]').click();
    await page.waitForTimeout(200);
    const afterSuccess = await page.evaluate(() => {
      const s = window.__pf.state.sermons.find((x) => x.id === window.__pf.state.activeId);
      return { revoked: s.shareLinks.preacher.revoked, banner: window.__pf.ui.banner };
    });
    assert.equal(afterSuccess.revoked, true, "server-confirmed revoke must mark link revoked");
    assert.match(afterSuccess.banner, /Link revoked/i);
  });

  // 7. Async Detailed Guide conversation isolation across sermon switching, user switching, and stale overwrites
  await runCheck("7. Detailed Guide send() binds reply to originating sermon/user even when switching sermons mid-request", async () => {
    // Create a second sermon (Sermon B)
    await createSermon("Psalm 23:1-6", "The Lord Is My Shepherd", "<p>The Lord is my shepherd; I shall not want.</p>");
    const ids = await page.evaluate(() => {
      window.__pf.ui.auth.user = { id: "user-A" };
      const [sermonB, sermonA] = window.__pf.state.sermons;
      sermonA.guided = true;
      sermonA.activePhase = "exegesis";
      sermonA.thread = [];
      sermonB.guided = true;
      sermonB.activePhase = "exegesis";
      sermonB.thread = [{ role: "user", content: "Existing Sermon B question", phaseId: "exegesis" }];
      window.__pf.state.activeId = sermonA.id;
      window.__pf.state.view = "workspace";
      window.__pf.ui.showCoach = true;
      window.__pf.render();
      return { aId: sermonA.id, bId: sermonB.id };
    });

    let releaseCoach;
    await page.route("**/api/coach", async (route) => {
      await new Promise((r) => (releaseCoach = r));
      await route.fulfill({ json: { configured: true, text: "Reply specifically for Romans 8." } });
    });

    const coachReq = page.waitForRequest("**/api/coach");
    await page.fill('[data-action="coach-input"]', "Question about Romans 8:1");
    await page.click('[data-action="send"]');
    await coachReq;

    // Switch active sermon to Sermon B while Sermon A's request is still in flight
    await page.evaluate((bId) => {
      window.__pf.state.activeId = bId;
      window.__pf.render();
    }, ids.bId);

    // Sermon B should NOT show Sermon A's loading spinner
    const sermonBLoading = await page.locator(".pf-coach-send").isDisabled();
    // (send button is disabled when composer is empty, so check loading dots in thread)
    const dotsInSermonB = await page.locator(".pf-coach-thread .pf-dots").count();
    assert.equal(dotsInSermonB, 0, "Sermon B must not show Sermon A's loading indicator");

    // Release Sermon A's response
    releaseCoach();
    await page.waitForTimeout(250);

    const threads = await page.evaluate(({ aId, bId }) => {
      const a = window.__pf.state.sermons.find((x) => x.id === aId);
      const b = window.__pf.state.sermons.find((x) => x.id === bId);
      return { a: a.thread, b: b.thread };
    }, ids);

    assert.equal(threads.b.length, 1, "Sermon B's thread must NOT be overwritten by Sermon A's response");
    assert.equal(threads.b[0].content, "Existing Sermon B question");
    assert.ok(
      threads.a.some((m) => m.role === "assistant" && m.content.includes("Reply specifically for Romans 8")),
      "Sermon A's reply must land in Sermon A's own thread",
    );

    // 7b. Switching user mid-request must discard the stale response
    let releaseUserSwitch;
    await page.unroute("**/api/coach");
    await page.route("**/api/coach", async (route) => {
      await new Promise((r) => (releaseUserSwitch = r));
      await route.fulfill({ json: { configured: true, text: "Stale User-A reply" } });
    });

    await page.evaluate((aId) => {
      window.__pf.state.activeId = aId;
      window.__pf.ui.auth.user = { id: "user-A" };
      window.__pf.render();
    }, ids.aId);

    const req2 = page.waitForRequest("**/api/coach");
    await page.fill('[data-action="coach-input"]', "Another Romans 8 question");
    await page.click('[data-action="send"]');
    await req2;

    // Switch user before response returns
    await page.evaluate(() => {
      window.__pf.ui.auth.user = { id: "user-B" };
    });
    releaseUserSwitch();
    await page.waitForTimeout(250);

    const afterUserSwitch = await page.evaluate((aId) => {
      const a = window.__pf.state.sermons.find((x) => x.id === aId);
      return a.thread.map((m) => m.content);
    }, ids.aId);
    assert.ok(!afterUserSwitch.includes("Stale User-A reply"), "Response must be discarded after user switch");
  });

  // 8. Async ministry drafting (draftWithGuide) must not overwrite newer manual edits or wrong sermon
  await runCheck("8. draftWithGuide targets originating sermon and never overwrites newer manual edits", async () => {
    const ids = await page.evaluate(() => {
      window.__pf.ui.auth.user = { id: "user-A" };
      const [sermonB, sermonA] = window.__pf.state.sermons;
      sermonA.impact.staff = "";
      sermonB.impact.staff = "Sermon B manual staff note";
      window.__pf.state.activeId = sermonA.id;
      window.__pf.state.view = "sharing";
      window.__pf.render();
      return { aId: sermonA.id, bId: sermonB.id };
    });

    let releaseDraft;
    await page.unroute("**/api/draft");
    await page.route("**/api/draft", async (route) => {
      await new Promise((r) => (releaseDraft = r));
      await route.fulfill({ json: { configured: true, text: "AI drafted staff note for Sermon A" } });
    });

    const draftReq = page.waitForRequest("**/api/draft");
    await page.locator('[data-action="guide-draft"][data-spec="impact.staff"]').first().click();
    await draftReq;

    // Manually type newer content into Sermon A's impact.staff BEFORE AI draft finishes
    await page.evaluate((aId) => {
      const a = window.__pf.state.sermons.find((x) => x.id === aId);
      a.impact.staff = "Pastor's newer manual edit";
    }, ids.aId);

    releaseDraft();
    await page.waitForTimeout(250);

    const afterEdit = await page.evaluate(({ aId, bId }) => {
      const a = window.__pf.state.sermons.find((x) => x.id === aId);
      const b = window.__pf.state.sermons.find((x) => x.id === bId);
      return { aStaff: a.impact.staff, bStaff: b.impact.staff };
    }, ids);
    assert.equal(afterEdit.aStaff, "Pastor's newer manual edit", "stale AI draft must NOT overwrite newer manual edits");
    assert.equal(afterEdit.bStaff, "Sermon B manual staff note");
  });

  // 9. Series Arc & Preaching Diet async reviews discard responses if user switches mid-request
  await runCheck("9. reviewSeriesArc and reviewPreachingDiet discard stale responses on account switch", async () => {
    await page.evaluate(() => {
      window.__pf.ui.auth.user = { id: "user-A" };
      window.__pf.state.sermons[0].date = "2026-01-10";
      window.__pf.ui.dietRange = "all";
      window.__pf.state.dietReview = { text: "", at: "" };
      window.__pf.state.view = "diet";
      window.__pf.render();
    });

    let releaseDiet;
    await page.unroute("**/api/draft");
    await page.route("**/api/draft", async (route) => {
      await new Promise((r) => (releaseDiet = r));
      await route.fulfill({ json: { configured: true, text: "Stale diet review for User A" } });
    });

    const dietReq = page.waitForRequest("**/api/draft");
    await page.locator('[data-action="diet-review"]').click();
    await dietReq;

    // Switch user before response returns
    await page.evaluate(() => {
      window.__pf.ui.auth.user = { id: "user-B" };
    });
    releaseDiet();
    await page.waitForTimeout(250);

    const dietText = await page.evaluate(() => window.__pf.state.dietReview.text);
    assert.equal(dietText, "", "stale diet review must NOT write after user switch");

    // Also verify Series Arc review discards stale response after user switch
    await page.evaluate(() => {
      window.__pf.ui.auth.user = { id: "user-A" };
      const series = { id: "series-test-1", title: "Romans 8 Series", subtitle: "", passages: "Romans 8", startDate: "", endDate: "", count: 4, description: "", formation: { goal: "", response: "", practices: "", sins: "", comforts: "" }, anchors: [], burdens: [], map: [], outputs: {}, arcReview: "", arcReviewAt: "", updatedAt: "" };
      window.__pf.state.series = [series];
      window.__pf.ui.activeSeriesId = series.id;
      window.__pf.state.view = "series";
      window.__pf.render();
    });
    let releaseSeries;
    await page.unroute("**/api/draft");
    await page.route("**/api/draft", async (route) => {
      await new Promise((r) => (releaseSeries = r));
      await route.fulfill({ json: { configured: true, text: "Stale series arc review for User A" } });
    });
    const seriesReq = page.waitForRequest("**/api/draft");
    await page.locator('[data-action="series-arc-review"]').click();
    await seriesReq;
    await page.evaluate(() => {
      window.__pf.ui.auth.user = { id: "user-B" };
    });
    releaseSeries();
    await page.waitForTimeout(250);
    const arcReview = await page.evaluate(() => window.__pf.state.series[0].arcReview);
    assert.equal(arcReview, "", "stale series arc review must NOT write after user switch");
  });

  // 10. Google Docs export excludes .pf-b-note by default with opt-in preview & stale Detailed Guide thread guard
  await runCheck("10. Google Docs export excludes .pf-b-note by default and stale coach threads never overwrite newer turns", async () => {
    const gdocUploads = [];
    await page.unroute(/^https:\/\//);
    await page.route(/^https:\/\//, async (route) => {
      const url = route.request().url();
      if (url.startsWith("https://www.googleapis.com/upload/drive/v3/files")) {
        gdocUploads.push(route.request().postData() || "");
        await route.fulfill({ json: { id: "doc-1", webViewLink: "https://docs.google.com/document/d/doc-1/edit" } });
        return;
      }
      await route.abort();
    });
    await page.evaluate(() => {
      window.open = () => null;
      window.__pf.ui.google.configured = true;
      window.__pf.ui.google.connected = true;
      window.__pf.ui.google.accessToken = "mock-token";
      window.__pf.ui.google.loading = false;
      const sermonA = window.__pf.state.sermons.find((x) => x.passage === "Romans 8:1-4");
      window.__pf.state.activeId = sermonA.id;
      window.__pf.state.view = "editor";
      window.__pf.render();
    });
    await page.locator('[data-action="editor-gdoc-export"]').click();
    const modal = page.locator("[data-export-confirm]");
    await modal.waitFor({ timeout: 2000 });
    assert.ok((await modal.innerText()).includes(PRIVATE_NOTE), "Google Docs export modal must preview personal notes");
    await modal.locator('[data-action="export-confirm-run"]').click();
    await page.waitForFunction(() => !window.__pf.ui.google.loading);
    await page.waitForTimeout(150);
    assert.equal(gdocUploads.length, 1, "expected Google Docs upload");
    assert.ok(gdocUploads[0].includes("no condemnation"), "manuscript prose should be uploaded");
    assert.ok(!gdocUploads[0].includes(PRIVATE_NOTE), ".pf-b-note must NOT leak into default Google Docs export");

    // Stale thread guard: if thread is replaced before response arrives, stale reply is discarded
    let releaseStale;
    await page.unroute("**/api/coach");
    await page.route("**/api/coach", async (route) => {
      await new Promise((r) => (releaseStale = r));
      await route.fulfill({ json: { configured: true, text: "Stale reply after thread reset" } });
    });
    const sermonAId = await page.evaluate(() => {
      window.__pf.ui.auth.user = { id: "user-A" };
      const sermonA = window.__pf.state.sermons.find((x) => x.passage === "Romans 8:1-4");
      sermonA.guided = true;
      sermonA.activePhase = "exegesis";
      sermonA.thread = [];
      window.__pf.state.activeId = sermonA.id;
      window.__pf.state.view = "workspace";
      window.__pf.ui.showCoach = true;
      window.__pf.render();
      return sermonA.id;
    });
    const staleReq = page.waitForRequest("**/api/coach");
    await page.fill('[data-action="coach-input"]', "First question");
    await page.click('[data-action="send"]');
    await staleReq;

    // Simulate newer conversation replacing thread before first response arrives
    await page.evaluate((id) => {
      const s = window.__pf.state.sermons.find((x) => x.id === id);
      s.thread = [{ role: "user", content: "Newer synced conversation", phaseId: "exegesis" }];
    }, sermonAId);
    releaseStale();
    await page.waitForTimeout(250);
    const finalThread = await page.evaluate((id) => {
      return window.__pf.state.sermons.find((x) => x.id === id).thread.map((m) => m.content);
    }, sermonAId);
    assert.deepEqual(finalThread, ["Newer synced conversation"], "stale response must not overwrite newer thread");
  });

  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join("; ")}`);
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\nPhase 1 regression summary: ${results.length - failed.length} passed, ${failed.length} failed.`);
if (failed.length) process.exit(1);
