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
    await page.locator('[data-editor-menu="export"]').click();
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
    await page.locator('[data-editor-menu="export"]').click();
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
    await page.evaluate(() => {
      window.__pf.__pushed = [];
      window.__pf.ui.auth.user = { id: "user-1", email: "pastor@example.com" };
      window.__pf.ui.auth.client = {
        from: (table) => ({
          upsert: async (row) => {
            if (table === "preach_flow_shared_views") window.__pf.__pushed.push(row.payload);
            return { data: [row], error: null };
          },
          update: (patch) => {
            const chain = {
              eq: () => chain,
              select: async () => {
                if (table === "preach_flow_shared_views" && patch.payload) {
                  window.__pf.__pushed.push(patch.payload);
                }
                return { data: [{ token: "tok" }], error: null };
              },
            };
            return chain;
          },
        }),
      };
      window.__pf.render();
    });
    await page.locator('[data-action="share-create"][data-kind="preacher"]').click();
    await page.waitForFunction(() => window.__pf.__pushed.length === 1);
    const defaultPayload = await page.evaluate(() => JSON.stringify(window.__pf.__pushed[0]));
    assert.ok(defaultPayload.includes("no condemnation"), "Preacher Link should include sermon notes");
    assert.ok(!defaultPayload.includes(PRIVATE_NOTE), ".pf-b-note leaked into Preacher Link by default");

    // Opt in explicitly, update, and confirm the informed-consent modal -> now personal note should be included
    await page.locator(".pf-share-card").first().locator("summary").click();
    await page.locator('input[data-action="share-section"][data-kind="preacher"][data-key="personal"]').check();
    await page.locator('[data-action="share-update"][data-kind="preacher"]').click();
    const consentModal = page.locator("[data-share-personal-confirm]");
    await consentModal.waitFor({ timeout: 2000 });
    await consentModal.locator('[data-action="share-personal-ack"]').check();
    await consentModal.locator('[data-action="share-personal-with"]').click();
    await page.waitForFunction(() => window.__pf.__pushed.length === 2);
    const optedInPayload = await page.evaluate(() => JSON.stringify(window.__pf.__pushed[1]));
    assert.ok(optedInPayload.includes(PRIVATE_NOTE), "Preacher Link should include personal notes when explicitly confirmed");
  });

  // 6. Shared link revocation only succeeds on server confirmation
  await runCheck("6. Shared link revocation handles DB error, 0-row confirmation, network failure, and auth loss", async () => {
    await page.evaluate(() => {
      const s = window.__pf.state.sermons.find((x) => x.id === window.__pf.state.activeId);
      s.shareLinks.preacher.token = "live-token-123";
      s.shareLinks.preacher.revoked = false;
      s.shareLinks.preacher.sections.personal = false;
      s.shareLinks.preacher.personalConfirmed = false;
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
    await page.locator('[data-action="share-revoke"][data-kind="preacher"]').last().click();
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
    await page.locator('[data-action="share-revoke"][data-kind="preacher"]').last().click();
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
    await page.locator('[data-action="share-revoke"][data-kind="preacher"]').last().click();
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
    await page.locator('[data-action="share-revoke"][data-kind="preacher"]').last().click();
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
    await page.locator('[data-action="share-revoke"][data-kind="preacher"]').last().click();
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
    await page.locator('[data-editor-menu="export"]').click();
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

  // 11. Prevent revoked links from being reactivated by pending or in-flight Follow Live / background updates
  await runCheck("11. Revoked production links cannot be reactivated by pending or in-flight Follow Live updates", async () => {
    // 11c. Verify schema.sql and dedicated migration include server-side guard against reactivating revoked share links
    const schemaSql = await readFile("supabase/schema.sql", "utf8");
    assert.match(schemaSql, /preach_flow_prevent_share_reactivation|before update on public\.preach_flow_shared_views/i, "schema.sql must enforce server-side non-reactivation of revoked links");
    const migrationSql = await readFile("supabase/migrations/20261226_prevent_share_reactivation.sql", "utf8");
    assert.match(migrationSql, /create trigger preach_flow_no_share_reactivation/i, "dedicated migration must define preach_flow_no_share_reactivation trigger");
    assert.match(migrationSql, /drop trigger if exists preach_flow_no_share_reactivation/i, "dedicated migration must include rollback instructions");

    // 11a. Pending followLiveTimer must be cancelled when revoking the production link
    await page.evaluate(() => {
      window.__pf.ui.auth.user = { id: "user-A" };
      window.__pf.__serverRows = {
        "prod-live-tok": { token: "prod-live-tok", revoked: false, payload: {} },
      };
      window.__pf.__dbOps = [];
      window.__pf.ui.auth.client = {
        from: (table) => ({
          upsert: async (row) => {
            if (table === "preach_flow_shared_views") {
              window.__pf.__dbOps.push({ op: "upsert", token: row.token, revoked: row.revoked });
              window.__pf.__serverRows[row.token] = { ...row };
            }
            return { data: [row], error: null };
          },
          update: (patch) => {
            const filters = {};
            const chain = {
              eq: (col, val) => {
                filters[col] = val;
                return chain;
              },
              select: async () => {
                if (table === "preach_flow_shared_views") {
                  window.__pf.__dbOps.push({ op: "update", filters: { ...filters }, patch: { ...patch } });
                  const existing = window.__pf.__serverRows[filters.token];
                  if (!existing) return { data: [], error: null };
                  if ("revoked" in filters && existing.revoked !== filters.revoked) return { data: [], error: null };
                  Object.assign(existing, patch);
                  return { data: [{ token: existing.token }], error: null };
                }
                return { data: [{}], error: null };
              },
            };
            return chain;
          },
        }),
      };
      const sermonA = window.__pf.state.sermons.find((x) => x.passage === "Romans 8:1-4");
      sermonA.shareLinks.production = {
        token: "prod-live-tok",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
        expiresAt: "",
        revoked: false,
        dirty: false,
        sections: { bigidea: true, outline: true, slides: true, scripture: true, live: true },
      };
      window.__pf.state.activeId = sermonA.id;
      window.__pf.state.view = "pulpit";
      window.__pf.ui.pulpit.mode = "live";
      window.__pf.ui.pulpit.aid = "text";
      window.__pf.ui.pulpit.section = 0;
      window.__pf.render();
    });

    // Step section in Pulpit View to arm the 1500ms Follow Live timer
    await page.locator('[data-action="pulpit-next"]').last().click();

    // Immediately switch to Sharing Center and revoke the Production link before the 1500ms timer fires
    await page.evaluate(() => {
      window.__pf.state.view = "sharing";
      window.__pf.render();
    });
    await page.locator('[data-action="share-revoke"][data-kind="production"]').click();
    await page.waitForTimeout(150);

    // Wait past the 1500ms Follow Live debounce window
    await page.waitForTimeout(1750);

    const afterTimer = await page.evaluate(() => {
      const s = window.__pf.state.sermons.find((x) => x.passage === "Romans 8:1-4");
      return {
        localRevoked: s.shareLinks.production.revoked,
        serverRevoked: window.__pf.__serverRows["prod-live-tok"].revoked,
        ops: window.__pf.__dbOps,
      };
    });
    assert.equal(afterTimer.localRevoked, true, "local production link must remain revoked after Follow Live timer window");
    assert.equal(afterTimer.serverRevoked, true, "server production link must NOT be reactivated by pending Follow Live timer");
    assert.equal(
      afterTimer.ops.filter((o) => o.op === "upsert").length,
      0,
      "pending Follow Live update must not fire upsert after revocation",
    );

    // 11b. In-flight Follow Live / background update finishing AFTER revocation must not reactivate locally or on server
    await page.evaluate(() => {
      window.__pf.__serverRows["prod-race-tok"] = { token: "prod-race-tok", revoked: false, payload: {} };
      window.__pf.__dbOps = [];
      window.__pf.__releaseBgUpdate = null;
      window.__pf.ui.auth.client = {
        from: (table) => ({
          upsert: async (row) => {
            if (table === "preach_flow_shared_views") {
              window.__pf.__dbOps.push({ op: "upsert", token: row.token, revoked: row.revoked });
              if (row.token === "prod-race-tok") {
                await new Promise((r) => (window.__pf.__releaseBgUpdate = r));
              }
              window.__pf.__serverRows[row.token] = { ...row };
            }
            return { data: [row], error: null };
          },
          update: (patch) => {
            const filters = {};
            const chain = {
              eq: (col, val) => {
                filters[col] = val;
                return chain;
              },
              select: async () => {
                if (table === "preach_flow_shared_views") {
                  window.__pf.__dbOps.push({ op: "update", filters: { ...filters }, patch: { ...patch } });
                  if (patch.revoked !== true) {
                    await new Promise((r) => (window.__pf.__releaseBgUpdate = r));
                  }
                  const existing = window.__pf.__serverRows[filters.token];
                  if (!existing) return { data: [], error: null };
                  if ("revoked" in filters && existing.revoked !== filters.revoked) return { data: [], error: null };
                  Object.assign(existing, patch);
                  return { data: [{ token: existing.token }], error: null };
                }
                return { data: [{}], error: null };
              },
            };
            return chain;
          },
        }),
      };
      const sermonA = window.__pf.state.sermons.find((x) => x.passage === "Romans 8:1-4");
      sermonA.shareLinks.production = {
        token: "prod-race-tok",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
        expiresAt: "",
        revoked: false,
        dirty: false,
        sections: { bigidea: true, outline: true, slides: true, scripture: true, live: true },
      };
      window.__pf.state.activeId = sermonA.id;
      window.__pf.state.view = "pulpit";
      window.__pf.ui.pulpit.mode = "live";
      window.__pf.ui.pulpit.aid = "text";
      window.__pf.ui.pulpit.section = 0;
      window.__pf.render();
    });

    // Step section and wait until the background Follow Live request is actively in flight
    await page.locator('[data-action="pulpit-next"]').last().click();
    await page.waitForFunction(() => typeof window.__pf.__releaseBgUpdate === "function", { timeout: 3500 });

    // Revoke while the background Follow Live request is still in flight
    await page.evaluate(() => {
      window.__pf.state.view = "sharing";
      window.__pf.render();
    });
    await page.locator('[data-action="share-revoke"][data-kind="production"]').click();
    await page.waitForFunction(() => {
      const s = window.__pf.state.sermons.find((x) => x.passage === "Romans 8:1-4");
      return s.shareLinks.production.revoked === true;
    });

    // Release the stale in-flight background update AFTER revocation succeeded
    await page.evaluate(() => window.__pf.__releaseBgUpdate());
    await page.waitForTimeout(200);

    const afterRace = await page.evaluate(() => {
      const s = window.__pf.state.sermons.find((x) => x.passage === "Romans 8:1-4");
      return {
        localRevoked: s.shareLinks.production.revoked,
        serverRevoked: window.__pf.__serverRows["prod-race-tok"].revoked,
        ops: window.__pf.__dbOps,
      };
    });
    assert.equal(afterRace.localRevoked, true, "stale in-flight Follow Live response must NOT flip local revoked back to false");
    assert.equal(afterRace.serverRevoked, true, "stale in-flight Follow Live update must NOT reactivate revoked server row");
    assert.ok(
      afterRace.ops.some((o) => o.op === "update" && o.filters?.revoked === false),
      "updates to existing links must filter .eq('revoked', false) instead of un-revoking via upsert",
    );
  });

  // 12. Protect legacy personal note settings on unshared and published Preacher Links
  await runCheck("12. Legacy personal note defaults require explicit consent and show warning on existing published links", async () => {
    // 12a. Unshared legacy sermon with inherited sections.personal = true must NOT treat it as consent
    await page.evaluate(() => {
      window.__pf.ui.auth.user = { id: "user-A" };
      window.__pf.__publishedPayloads = [];
      window.__pf.ui.auth.client = {
        from: (table) => ({
          upsert: async (row) => {
            if (table === "preach_flow_shared_views") window.__pf.__publishedPayloads.push(row.payload);
            return { data: [row], error: null };
          },
          update: (patch) => {
            const filters = {};
            const chain = {
              eq: (col, val) => {
                filters[col] = val;
                return chain;
              },
              select: async () => {
                if (table === "preach_flow_shared_views" && patch.payload) {
                  window.__pf.__publishedPayloads.push(patch.payload);
                }
                return { data: [{ token: filters.token || "tok" }], error: null };
              },
            };
            return chain;
          },
        }),
      };
      const sermonA = window.__pf.state.sermons.find((x) => x.passage === "Romans 8:1-4");
      sermonA.shareLinks.preacher = {
        token: "",
        createdAt: "",
        updatedAt: "",
        expiresAt: "",
        revoked: false,
        dirty: false,
        sections: { notes: true, personal: true, timer: true },
      };
      window.__pf.state.activeId = sermonA.id;
      window.__pf.state.view = "sharing";
      window.__pf.render();
    });

    const preacherCard = page.locator(".pf-share-card").first();
    await preacherCard.locator("summary").click();
    const personalCheckbox = preacherCard.locator('input[data-action="share-section"][data-kind="preacher"][data-key="personal"]');
    assert.equal(await personalCheckbox.isChecked(), false, "legacy unshared sections.personal=true must NOT default to checked");

    await page.locator('[data-action="share-create"][data-kind="preacher"]').click();
    await page.waitForFunction(() => window.__pf.__publishedPayloads.length === 1);
    const createdPayload = await page.evaluate(() => JSON.stringify(window.__pf.__publishedPayloads[0]));
    assert.ok(!createdPayload.includes(PRIVATE_NOTE), "creating link on legacy unshared sermon must NOT publish personal notes");

    // 12b. Existing published Preacher Link with legacy sections.personal=true shows visible warning without auto-modifying production
    await page.evaluate(() => {
      window.__pf.__publishedPayloads = [];
      const sermonA = window.__pf.state.sermons.find((x) => x.passage === "Romans 8:1-4");
      sermonA.shareLinks.preacher = {
        token: "legacy-live-preacher-tok",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
        expiresAt: "",
        revoked: false,
        dirty: false,
        sections: { notes: true, personal: true, timer: true },
      };
      window.__pf.render();
    });
    const warning = page.locator("[data-preacher-legacy-warning]");
    await warning.waitFor({ timeout: 2000 });
    assert.equal(await page.evaluate(() => window.__pf.__publishedPayloads.length), 0, "rendering warning must NOT auto-modify existing production link");
    assert.ok(await warning.locator('[data-action="share-preview"][data-kind="preacher"]').count() >= 1, "warning must offer review/preview action");
    assert.ok(await warning.locator('[data-action="share-exclude-personal"][data-kind="preacher"]').count() >= 1, "warning must offer remove-personal-notes update action");
    assert.ok(await warning.locator('[data-action="share-revoke"][data-kind="preacher"]').count() >= 1, "warning must offer revoke action");

    // 12c. Updating a Preacher Link with personal notes enabled requires explicit informed confirmation modal
    await page.locator('[data-action="share-update"][data-kind="preacher"]').click();
    const consentModal = page.locator("[data-share-personal-confirm]");
    await consentModal.waitFor({ timeout: 2000 });
    assert.equal(await page.evaluate(() => window.__pf.__publishedPayloads.length), 0, "must NOT push personal notes before explicit confirmation");
    assert.ok((await consentModal.innerText()).includes(PRIVATE_NOTE), "confirmation modal must preview personal notes");
    assert.equal(await consentModal.locator('[data-action="share-personal-with"]').isDisabled(), true, "Publish with personal notes must stay disabled until acknowledged");

    // Choosing "Publish without personal notes" updates cleanly without personal notes
    await consentModal.locator('[data-action="share-personal-without"]').click();
    await page.waitForFunction(() => window.__pf.__publishedPayloads.length === 1);
    const cleanedPayload = await page.evaluate(() => JSON.stringify(window.__pf.__publishedPayloads[0]));
    assert.ok(!cleanedPayload.includes(PRIVATE_NOTE), "Publish without personal notes must exclude .pf-b-note");

    // Explicitly checking Personal preaching notes and regenerating still requires confirmation modal before publishing
    await page.locator(".pf-share-card").first().locator("summary").click();
    await page.locator('input[data-action="share-section"][data-kind="preacher"][data-key="personal"]').check();
    await page.locator('[data-action="share-regenerate"][data-kind="preacher"]').click();
    await consentModal.waitFor({ timeout: 2000 });
    await consentModal.locator('[data-action="share-personal-ack"]').check();
    assert.equal(await consentModal.locator('[data-action="share-personal-with"]').isDisabled(), false);
    await consentModal.locator('[data-action="share-personal-with"]').click();
    await page.waitForFunction(() => window.__pf.__publishedPayloads.length === 2);
    const consentedPayload = await page.evaluate(() => JSON.stringify(window.__pf.__publishedPayloads[1]));
    assert.ok(consentedPayload.includes(PRIVATE_NOTE), "explicitly confirmed Preacher Link publish should include personal notes");
  });

  // 13. Prevent duplicate and orphaned public links on rapid / overlapping clicks
  await runCheck("13. Per-link locking prevents duplicate Create Link tokens and blocks conflicting overlapping actions", async () => {
    await page.evaluate(() => {
      window.__pf.ui.auth.user = { id: "user-A" };
      window.__pf.__createTokens = [];
      window.__pf.__releaseCreate = [];
      window.__pf.ui.auth.client = {
        from: (table) => ({
          upsert: async (row) => {
            if (table === "preach_flow_shared_views") {
              window.__pf.__createTokens.push(row.token);
              await new Promise((r) => window.__pf.__releaseCreate.push(r));
            }
            return { data: [row], error: null };
          },
          update: () => {
            const chain = {
              eq: () => chain,
              select: async () => ({ data: [{ token: "tok" }], error: null }),
            };
            return chain;
          },
        }),
      };
      const sermonA = window.__pf.state.sermons.find((x) => x.passage === "Romans 8:1-4");
      sermonA.shareLinks.production = {
        token: "",
        createdAt: "",
        updatedAt: "",
        expiresAt: "",
        revoked: false,
        dirty: false,
        sections: { bigidea: true, outline: true, slides: true, scripture: true, live: false },
      };
      window.__pf.state.activeId = sermonA.id;
      window.__pf.state.view = "sharing";
      window.__pf.render();
    });

    const createBtn = page.locator('[data-action="share-create"][data-kind="production"]');
    // Rapidly fire two clicks on Create link while the first server request is pending
    await createBtn.click();
    assert.equal(await createBtn.isDisabled(), true, "Create link button must be disabled while creation is pending");
    // Even if a second click event is dispatched programmatically, lock must block duplicate token creation
    await page.evaluate(() => {
      document.querySelector('[data-action="share-create"][data-kind="production"]')?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => window.__pf.__createTokens.length), 1, "rapid double-click must NOT create two tokens");

    // Release the single create request
    await page.evaluate(() => window.__pf.__releaseCreate.forEach((fn) => fn()));
    await page.waitForFunction(() => {
      const s = window.__pf.state.sermons.find((x) => x.passage === "Romans 8:1-4");
      return Boolean(s.shareLinks.production.token);
    });
    const finalState = await page.evaluate(() => {
      const s = window.__pf.state.sermons.find((x) => x.passage === "Romans 8:1-4");
      return { localToken: s.shareLinks.production.token, serverTokens: window.__pf.__createTokens };
    });
    assert.equal(finalState.serverTokens.length, 1, "exactly one token should have been pushed to server");
    assert.equal(finalState.localToken, finalState.serverTokens[0], "local token must match the single server token");

    // Also test overlapping Update now + Revoke while Update is pending
    await page.evaluate(() => {
      window.__pf.__overlapOps = [];
      window.__pf.__releaseUpdate = null;
      window.__pf.ui.auth.client = {
        from: (table) => ({
          upsert: async (row) => ({ data: [row], error: null }),
          update: (patch) => {
            const chain = {
              eq: () => chain,
              select: async () => {
                if (table === "preach_flow_shared_views") {
                  window.__pf.__overlapOps.push(patch.revoked === true ? "revoke" : "update");
                  if (patch.revoked !== true) {
                    await new Promise((r) => (window.__pf.__releaseUpdate = r));
                  }
                }
                return { data: [{ token: "tok" }], error: null };
              },
            };
            return chain;
          },
        }),
      };
      window.__pf.render();
    });
    await page.locator('[data-action="share-update"][data-kind="production"]').click();
    assert.equal(await page.locator('[data-action="share-update"][data-kind="production"]').isDisabled(), true, "Update button must be disabled while pending");
    assert.equal(await page.locator('[data-action="share-regenerate"][data-kind="production"]').isDisabled(), true, "Regenerate button must be disabled while Update is pending");
    assert.equal(await page.locator('[data-action="share-revoke"][data-kind="production"]').isDisabled(), true, "Revoke button must be disabled while Update is pending");
    await page.evaluate(() => {
      document.querySelector('[data-action="share-revoke"][data-kind="production"]')?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await page.waitForTimeout(80);
    assert.deepEqual(await page.evaluate(() => window.__pf.__overlapOps), ["update"], "conflicting Revoke must be blocked while Update is pending");
    await page.evaluate(() => window.__pf.__releaseUpdate());
    await page.waitForFunction(() => !document.querySelector('[data-action="share-revoke"][data-kind="production"]')?.disabled);
  });

  // 14. Preserve accurate privacy warnings during failed updates and local toggles across reloads
  await runCheck("14. Failed exclude-personal updates and local unchecks preserve live privacy warning across reloads", async () => {
    await page.evaluate(() => {
      window.__pf.ui.auth.user = { id: "user-A" };
      window.__pf.__serverRows = {
        "live-personal-tok": { token: "live-personal-tok", revoked: false, payload: { personalIncluded: true } },
      };
      window.__pf.__rejectUpdate = true;
      window.__pf.__lastPushedPayload = null;
      const installMockClient = () => {
        window.__pf.ui.auth.client = {
          from: (table) => ({
            upsert: async (row) => ({ data: [row], error: null }),
            update: (patch) => {
              const filters = {};
              const chain = {
                eq: (col, val) => {
                  filters[col] = val;
                  return chain;
                },
                select: async () => {
                  if (table === "preach_flow_shared_views") {
                    if (window.__pf.__rejectUpdate) {
                      return { data: null, error: { message: "simulated DB rejection" } };
                    }
                    const existing = window.__pf.__serverRows[filters.token];
                    if (!existing) return { data: [], error: null };
                    if ("revoked" in filters && existing.revoked !== filters.revoked) return { data: [], error: null };
                    Object.assign(existing, patch);
                    if (patch.payload) window.__pf.__lastPushedPayload = patch.payload;
                    return { data: [{ token: existing.token }], error: null };
                  }
                  return { data: [{}], error: null };
                },
              };
              return chain;
            },
          }),
        };
      };
      installMockClient();
      const sermonA = window.__pf.state.sermons.find((x) => x.passage === "Romans 8:1-4");
      sermonA.shareLinks.preacher = {
        token: "live-personal-tok",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
        expiresAt: "",
        revoked: false,
        dirty: false,
        sections: { notes: true, personal: true, timer: true },
      };
      window.__pf.state.activeId = sermonA.id;
      window.__pf.state.view = "sharing";
      localStorage.setItem("pulpitos:web:v1", JSON.stringify(window.__pf.state));
      window.__pf.render();
    });

    const warning = page.locator("[data-preacher-legacy-warning]");
    await warning.waitFor({ timeout: 2000 });

    // 14a. Choose "Publish without personal notes" while DB rejects update -> warning MUST remain
    await page.locator('[data-action="share-update"][data-kind="preacher"]').click();
    const consentModal = page.locator("[data-share-personal-confirm]");
    await consentModal.waitFor({ timeout: 2000 });
    await consentModal.locator('[data-action="share-personal-without"]').click();
    await page.waitForFunction(() => !document.querySelector('[data-action="share-update"][data-kind="preacher"]')?.disabled);
    await page.waitForTimeout(100);

    assert.equal(await warning.count(), 1, "privacy warning MUST remain visible after rejected Publish without personal notes");
    const afterReject = await page.evaluate(() => {
      const s = window.__pf.state.sermons.find((x) => x.passage === "Romans 8:1-4");
      return {
        localPersonal: s.shareLinks.preacher.sections.personal,
        dirty: s.shareLinks.preacher.dirty,
        serverStillPersonal: window.__pf.__serverRows["live-personal-tok"].payload.personalIncluded,
      };
    });
    assert.equal(afterReject.localPersonal, false, "local selection should reflect user's choice to exclude personal notes");
    assert.equal(afterReject.dirty, true, "link must remain dirty until server confirms exclusion");
    assert.equal(afterReject.serverStillPersonal, true, "server link still has personal notes");

    // Reload the page and verify warning AND local/published distinction persist across reloads
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => Boolean(window.__pf?.state?.sermons?.length));
    await page.evaluate(() => {
      window.__pf.ui.auth.user = { id: "user-A" };
      window.__pf.__serverRows = {
        "live-personal-tok": { token: "live-personal-tok", revoked: false, payload: { personalIncluded: true } },
      };
      window.__pf.__rejectUpdate = true;
      window.__pf.__lastPushedPayload = null;
      window.__pf.ui.auth.client = {
        from: (table) => ({
          upsert: async (row) => ({ data: [row], error: null }),
          update: (patch) => {
            const filters = {};
            const chain = {
              eq: (col, val) => {
                filters[col] = val;
                return chain;
              },
              select: async () => {
                if (table === "preach_flow_shared_views") {
                  if (window.__pf.__rejectUpdate) {
                    return { data: null, error: { message: "simulated DB rejection" } };
                  }
                  const existing = window.__pf.__serverRows[filters.token];
                  if (!existing) return { data: [], error: null };
                  if ("revoked" in filters && existing.revoked !== filters.revoked) return { data: [], error: null };
                  Object.assign(existing, patch);
                  if (patch.payload) window.__pf.__lastPushedPayload = patch.payload;
                  return { data: [{ token: existing.token }], error: null };
                }
                return { data: [{}], error: null };
              },
            };
            return chain;
          },
        }),
      };
      const sermonA = window.__pf.state.sermons.find((x) => x.passage === "Romans 8:1-4");
      window.__pf.state.activeId = sermonA.id;
      window.__pf.state.view = "sharing";
      window.__pf.render();
    });

    assert.equal(await warning.count(), 1, "privacy warning MUST persist across page reload while server still includes personal notes");
    const preacherCard = page.locator(".pf-share-card").first();
    await preacherCard.locator("summary").click();
    const personalCheckbox = preacherCard.locator('input[data-action="share-section"][data-kind="preacher"][data-key="personal"]');
    assert.equal(await personalCheckbox.isChecked(), false, "local unchecked selection must persist across reload");

    // 14b. Failed Exclude personal notes & update and failed Revoke must also keep warning visible
    await warning.locator('[data-action="share-exclude-personal"][data-kind="preacher"]').click();
    await page.waitForFunction(() => !document.querySelector('[data-action="share-exclude-personal"][data-kind="preacher"]')?.disabled);
    assert.equal(await warning.count(), 1, "privacy warning MUST remain visible after failed Exclude personal notes & update");

    await warning.locator('[data-action="share-revoke"][data-kind="preacher"]').click();
    await page.waitForFunction(() => !document.querySelector('[data-action="share-revoke"][data-kind="preacher"]')?.disabled);
    assert.equal(await warning.count(), 1, "privacy warning MUST remain visible after failed Revoke");

    // 14c. Once server confirms exclusion, warning clears and stays cleared after reload
    await page.evaluate(() => {
      window.__pf.__rejectUpdate = false;
    });
    await page.locator('[data-action="share-update"][data-kind="preacher"]').click();
    await page.waitForFunction(() => Boolean(window.__pf.__lastPushedPayload));
    await page.waitForTimeout(100);
    assert.equal(await warning.count(), 0, "privacy warning should clear only after server confirms exclusion");
    const pushedStr = await page.evaluate(() => JSON.stringify(window.__pf.__lastPushedPayload));
    assert.ok(!pushedStr.includes(PRIVATE_NOTE), "confirmed update payload must exclude personal notes");

    // Reload and confirm warning remains cleared
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => Boolean(window.__pf?.state?.sermons?.length));
    await page.evaluate(() => {
      window.__pf.ui.auth.user = { id: "user-A" };
      const sermonA = window.__pf.state.sermons.find((x) => x.passage === "Romans 8:1-4");
      window.__pf.state.activeId = sermonA.id;
      window.__pf.state.view = "sharing";
      window.__pf.render();
    });
    assert.equal(await warning.count(), 0, "privacy warning should remain cleared after reload once confirmed on server");

    // 14d. Simply unchecking Personal preaching notes locally on a live link (without server update) must also keep warning visible across reload
    await page.evaluate(() => {
      const sermonA = window.__pf.state.sermons.find((x) => x.passage === "Romans 8:1-4");
      sermonA.shareLinks.preacher = {
        token: "live-personal-checkbox-tok",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
        expiresAt: "",
        revoked: false,
        dirty: false,
        sections: { notes: true, personal: true, timer: true },
      };
      localStorage.setItem("pulpitos:web:v1", JSON.stringify(window.__pf.state));
      window.__pf.render();
    });
    await warning.waitFor({ timeout: 2000 });
    await page.locator(".pf-share-card").first().locator("summary").click();
    await page.locator('input[data-action="share-section"][data-kind="preacher"][data-key="personal"]').uncheck();
    assert.equal(await warning.count(), 1, "unchecking local personal checkbox must NOT dismiss live privacy warning before server update");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => Boolean(window.__pf?.state?.sermons?.length));
    await page.evaluate(() => {
      window.__pf.ui.auth.user = { id: "user-A" };
      const sermonA = window.__pf.state.sermons.find((x) => x.passage === "Romans 8:1-4");
      window.__pf.state.activeId = sermonA.id;
      window.__pf.state.view = "sharing";
      window.__pf.render();
    });
    assert.equal(await warning.count(), 1, "live privacy warning must persist across reload after local checkbox uncheck");
  });

  // 15. Idempotent link creation and regeneration prevent orphaned links on lost network responses and page reloads
  await runCheck("15. Link creation and regeneration reuse pending tokens across lost responses and page reloads", async () => {
    // Keep simulated server state in Node across page reloads
    const serverTable = new Map();
    let dropNextUpsertResponse = false;

    await page.exposeFunction("__pfTestUpsert", (row) => {
      const existing = serverTable.get(row.token);
      if (existing && existing.revoked === true && row.revoked === false) {
        return { error: { message: "Revoked share links cannot be reactivated; generate a new token instead." }, dropped: false };
      }
      serverTable.set(row.token, { ...row });
      if (dropNextUpsertResponse) {
        dropNextUpsertResponse = false;
        return { error: null, dropped: true };
      }
      return { error: null, dropped: false };
    });

    await page.exposeFunction("__pfTestUpdate", (filters, patch) => {
      const existing = serverTable.get(filters.token);
      if (!existing) return { data: [], error: null };
      if ("revoked" in filters && existing.revoked !== filters.revoked) return { data: [], error: null };
      if (existing.revoked === true && patch.revoked === false) {
        return { data: null, error: { message: "Revoked share links cannot be reactivated; generate a new token instead." } };
      }
      Object.assign(existing, patch);
      return { data: [{ token: existing.token }], error: null };
    });

    const installHarnessClient = async () => {
      await page.evaluate(() => {
        window.__pf.ui.auth.user = { id: "user-A" };
        window.__pf.ui.auth.client = {
          from: (table) => ({
            upsert: async (row) => {
              if (table === "preach_flow_shared_views") {
                const res = await window.__pfTestUpsert(row);
                if (res.dropped) throw new Error("Simulated lost network response after server commit");
                return { data: res.error ? null : [row], error: res.error };
              }
              return { data: [row], error: null };
            },
            update: (patch) => {
              const filters = {};
              const chain = {
                eq: (col, val) => {
                  filters[col] = val;
                  return chain;
                },
                select: async () => {
                  if (table === "preach_flow_shared_views") {
                    return await window.__pfTestUpdate(filters, patch);
                  }
                  return { data: [{}], error: null };
                },
              };
              return chain;
            },
          }),
        };
      });
    };

    // 15a. Create link -> server commits token -> response drops -> immediate retry reuses same token
    await installHarnessClient();
    await page.evaluate(() => {
      const sermonA = window.__pf.state.sermons.find((x) => x.passage === "Romans 8:1-4");
      sermonA.shareLinks.production = {
        token: "",
        createdAt: "",
        updatedAt: "",
        expiresAt: "",
        revoked: false,
        dirty: false,
        sections: { bigidea: true, outline: true, slides: true, scripture: true, live: false },
      };
      window.__pf.state.activeId = sermonA.id;
      window.__pf.state.view = "sharing";
      localStorage.setItem("pulpitos:web:v1", JSON.stringify(window.__pf.state));
      window.__pf.render();
    });

    dropNextUpsertResponse = true;
    await page.locator('[data-action="share-create"][data-kind="production"]').click();
    await page.waitForFunction(() => !document.querySelector('[data-action="share-create"][data-kind="production"]')?.disabled);
    await page.waitForTimeout(80);

    const prodTokensAfterDrop = [...serverTable.values()].filter((r) => r.kind === "production" && !r.revoked).map((r) => r.token);
    assert.equal(prodTokensAfterDrop.length, 1, "server should have committed the first production token");

    // Retry Create link (now response succeeds) -> MUST reuse the exact same token
    await page.locator('[data-action="share-create"][data-kind="production"]').click();
    await page.waitForFunction(() => {
      const s = window.__pf.state.sermons.find((x) => x.passage === "Romans 8:1-4");
      return Boolean(s.shareLinks.production.token);
    });
    const prodTokensAfterRetry = [...serverTable.values()].filter((r) => r.kind === "production" && !r.revoked).map((r) => r.token);
    const localProdToken = await page.evaluate(() => {
      const s = window.__pf.state.sermons.find((x) => x.passage === "Romans 8:1-4");
      return s.shareLinks.production.token;
    });
    assert.deepEqual(prodTokensAfterRetry, prodTokensAfterDrop, "retry after lost response MUST reuse original token (no orphaned link)");
    assert.equal(localProdToken, prodTokensAfterDrop[0], "local token must match the single active server token");

    // 15b. Create link -> server commits token -> response drops -> PAGE RELOAD -> retry reuses same token
    await page.evaluate(() => {
      const sermonA = window.__pf.state.sermons.find((x) => x.passage === "Romans 8:1-4");
      sermonA.shareLinks.group = {
        token: "",
        createdAt: "",
        updatedAt: "",
        expiresAt: "",
        revoked: false,
        dirty: false,
        sections: { bigidea: true, guide: true, prayer: false },
      };
      localStorage.setItem("pulpitos:web:v1", JSON.stringify(window.__pf.state));
      window.__pf.render();
    });

    dropNextUpsertResponse = true;
    await page.locator('[data-action="share-create"][data-kind="group"]').click();
    await page.waitForFunction(() => !document.querySelector('[data-action="share-create"][data-kind="group"]')?.disabled);
    await page.waitForTimeout(80);
    const groupTokensAfterDrop = [...serverTable.values()].filter((r) => r.kind === "group" && !r.revoked).map((r) => r.token);
    assert.equal(groupTokensAfterDrop.length, 1, "server should have committed the first group token");

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => Boolean(window.__pf?.state?.sermons?.length));
    await installHarnessClient();
    await page.evaluate(() => {
      const sermonA = window.__pf.state.sermons.find((x) => x.passage === "Romans 8:1-4");
      window.__pf.state.activeId = sermonA.id;
      window.__pf.state.view = "sharing";
      window.__pf.render();
    });

    await page.locator('[data-action="share-create"][data-kind="group"]').click();
    await page.waitForFunction(() => {
      const s = window.__pf.state.sermons.find((x) => x.passage === "Romans 8:1-4");
      return Boolean(s.shareLinks.group.token);
    });
    const groupTokensAfterReloadRetry = [...serverTable.values()].filter((r) => r.kind === "group" && !r.revoked).map((r) => r.token);
    const localGroupToken = await page.evaluate(() => {
      const s = window.__pf.state.sermons.find((x) => x.passage === "Romans 8:1-4");
      return s.shareLinks.group.token;
    });
    assert.deepEqual(groupTokensAfterReloadRetry, groupTokensAfterDrop, "retry after page reload MUST reuse pending token (no orphaned link)");
    assert.equal(localGroupToken, groupTokensAfterDrop[0], "local group token must match the single server token");

    // 15c. Regenerate -> old token revoked, new token committed on server, response drops -> reload + retry reuses replacement token
    serverTable.set("staff-old-tok", { token: "staff-old-tok", kind: "staff", revoked: false, payload: {} });
    await page.evaluate(() => {
      const sermonA = window.__pf.state.sermons.find((x) => x.passage === "Romans 8:1-4");
      sermonA.shareLinks.staff = {
        token: "staff-old-tok",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
        expiresAt: "",
        revoked: false,
        dirty: false,
        sections: { summary: true, emphasis: true, followup: true, prayer: true, nextsteps: true },
      };
      localStorage.setItem("pulpitos:web:v1", JSON.stringify(window.__pf.state));
      window.__pf.render();
    });

    dropNextUpsertResponse = true;
    await page.locator('[data-action="share-regenerate"][data-kind="staff"]').click();
    await page.waitForFunction(() => !document.querySelector('[data-action="share-create"][data-kind="staff"]')?.disabled);
    await page.waitForTimeout(100);

    assert.equal(serverTable.get("staff-old-tok").revoked, true, "old staff token must be revoked on server");
    const staffActiveAfterDrop = [...serverTable.values()].filter((r) => r.kind === "staff" && !r.revoked).map((r) => r.token);
    assert.equal(staffActiveAfterDrop.length, 1, "server should have committed replacement staff token");
    assert.notEqual(staffActiveAfterDrop[0], "staff-old-tok");

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => Boolean(window.__pf?.state?.sermons?.length));
    await installHarnessClient();
    await page.evaluate(() => {
      const sermonA = window.__pf.state.sermons.find((x) => x.passage === "Romans 8:1-4");
      window.__pf.state.activeId = sermonA.id;
      window.__pf.state.view = "sharing";
      window.__pf.render();
    });

    await page.locator('[data-action="share-create"][data-kind="staff"]').click();
    await page.waitForFunction(() => {
      const s = window.__pf.state.sermons.find((x) => x.passage === "Romans 8:1-4");
      return Boolean(s.shareLinks.staff.token && !s.shareLinks.staff.revoked);
    });
    const staffActiveAfterRetry = [...serverTable.values()].filter((r) => r.kind === "staff" && !r.revoked).map((r) => r.token);
    const localStaffToken = await page.evaluate(() => {
      const s = window.__pf.state.sermons.find((x) => x.passage === "Romans 8:1-4");
      return { token: s.shareLinks.staff.token, revoked: s.shareLinks.staff.revoked };
    });
    assert.deepEqual(staffActiveAfterRetry, staffActiveAfterDrop, "retrying regeneration after reload MUST reuse pending replacement token (no orphaned link)");
    assert.equal(localStaffToken.token, staffActiveAfterDrop[0]);
    assert.equal(localStaffToken.revoked, false);

    // 15d. Pending token committed on server can also be explicitly revoked via Revoke pending
    await page.evaluate(() => {
      const sermonA = window.__pf.state.sermons.find((x) => x.passage === "Romans 8:1-4");
      sermonA.shareLinks.pack = {
        token: "",
        createdAt: "",
        updatedAt: "",
        expiresAt: "",
        revoked: false,
        dirty: false,
        sections: { personal: true, family: true, devotional: true, memory: true, nextsteps: true },
      };
      localStorage.setItem("pulpitos:web:v1", JSON.stringify(window.__pf.state));
      window.__pf.render();
    });
    dropNextUpsertResponse = true;
    await page.locator('[data-action="share-create"][data-kind="pack"]').click();
    await page.waitForFunction(() => !document.querySelector('[data-action="share-create"][data-kind="pack"]')?.disabled);
    const packPendingTok = [...serverTable.values()].find((r) => r.kind === "pack" && !r.revoked)?.token;
    assert.ok(packPendingTok, "server should have committed pending pack token");
    await page.locator('[data-action="share-revoke"][data-kind="pack"]').click();
    await page.waitForFunction(() => {
      const s = window.__pf.state.sermons.find((x) => x.passage === "Romans 8:1-4");
      return s.shareLinks.pack.revoked === true && !s.shareLinks.pack.pendingToken;
    });
    assert.equal(serverTable.get(packPendingTok).revoked, true, "Revoke pending must revoke the committed server token");
  });

  // 16. Preview live link must show actual server-published content (not edited local manuscript) and accurate unavailable states
  await runCheck("16. Preview live link fetches server-published content, labels local drafts accurately, and shows unavailable state on failure", async () => {
    const LOCAL_EDITED_PROSE = "Updated local manuscript after deleting the personal note locally.";
    const SERVER_PUBLISHED_PROSE = "Older published sermon body still live on the server.";

    await page.evaluate(({ privateNote, localProse, serverProse }) => {
      window.__pf.ui.auth.user = { id: "user-A" };
      window.__pf.__rpcCalls = [];
      window.__pf.__rpcMode = "ok";
      window.__pf.__serverPublishedPayload = {
        v: 1,
        kind: "preacher",
        label: "Preacher Link",
        header: {
          title: "No Condemnation",
          passage: "Romans 8:1-4",
          series: "",
          date: "2026-01-10",
          bigIdea: "In Christ there is no condemnation.",
        },
        blocks: [
          {
            label: "1. Introduction",
            text: `${serverProse}\n\n${privateNote}`,
          },
        ],
        updatedAt: "2026-01-01T12:00:00Z",
      };
      window.__pf.ui.auth.client = {
        from: () => ({
          upsert: async (row) => ({ data: [row], error: null }),
          update: () => {
            const chain = {
              eq: () => chain,
              select: async () => ({ data: null, error: { message: "simulated server update rejection" } }),
            };
            return chain;
          },
        }),
        rpc: async (fn, args) => {
          window.__pf.__rpcCalls.push({ fn, args });
          if (window.__pf.__rpcMode === "error") {
            return { data: null, error: { message: "simulated rpc network error" } };
          }
          if (window.__pf.__rpcMode === "throw") {
            throw new Error("simulated network drop");
          }
          if (window.__pf.__rpcMode === "null") {
            return { data: null, error: null };
          }
          return { data: window.__pf.__serverPublishedPayload, error: null };
        },
      };

      const sermonA = window.__pf.state.sermons.find((x) => x.passage === "Romans 8:1-4");
      // Edit local manuscript to REMOVE the personal note block completely
      sermonA.notes.manuscript = `<h2>1. Introduction</h2><p>${localProse}</p>`;
      sermonA.shareLinks.preacher = {
        token: "live-preview-tok",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T12:00:00Z",
        expiresAt: "",
        revoked: false,
        dirty: true,
        sections: { notes: true, personal: true, timer: true },
        publishedSections: { notes: true, personal: true, timer: true },
      };
      window.__pf.state.activeId = sermonA.id;
      window.__pf.state.view = "sharing";
      window.__pf.render();
    }, { privateNote: PRIVATE_NOTE, localProse: LOCAL_EDITED_PROSE, serverProse: SERVER_PUBLISHED_PROSE });

    // Attempt to publish without personal notes -> server rejects update
    await page.locator('[data-preacher-legacy-warning] [data-action="share-exclude-personal"][data-kind="preacher"]').click();
    await page.waitForFunction(() => !document.querySelector('[data-action="share-exclude-personal"][data-kind="preacher"]')?.disabled);

    // 16a. Click "Preview live link" -> MUST display actual server-published content (still containing PRIVATE_NOTE), NOT edited local manuscript
    const [livePopup] = await Promise.all([
      page.waitForEvent("popup"),
      page.locator('[data-preacher-legacy-warning] [data-action="share-preview"][data-kind="preacher"][data-mode="published"]').click(),
    ]);
    await livePopup.waitForFunction(() => !document.body.innerText.includes("Loading live published"), { timeout: 3000 });
    const liveText = await livePopup.locator("body").innerText();
    await livePopup.close();

    const rpcCalls = await page.evaluate(() => window.__pf.__rpcCalls);
    assert.ok(
      rpcCalls.some((c) => c.fn === "preach_flow_get_shared_view" && c.args?.share_token === "live-preview-tok"),
      "Preview live link must query preach_flow_get_shared_view with the active share token",
    );
    assert.ok(liveText.includes(PRIVATE_NOTE), "Preview live link must display the personal note still published on the server");
    assert.ok(liveText.includes(SERVER_PUBLISHED_PROSE), "Preview live link must display server-published text");
    assert.ok(!liveText.includes(LOCAL_EDITED_PROSE), "Preview live link must NOT display unpushed local manuscript edits");
    assert.ok(!/The live link shows the same content/i.test(liveText), "Preview live link must not show the misleading local-preview footer assurance");

    // 16b. Local draft preview must be clearly labeled and NOT claim the live link shows the same content
    const [draftPopup] = await Promise.all([
      page.waitForEvent("popup"),
      page.locator('.pf-share-card').first().locator('[data-action="share-preview"][data-kind="preacher"]:not([data-mode="published"])').click(),
    ]);
    await draftPopup.waitForLoadState("domcontentloaded");
    const draftText = await draftPopup.locator("body").innerText();
    await draftPopup.close();

    assert.ok(draftText.includes(LOCAL_EDITED_PROSE), "Local draft preview should display current local manuscript edits");
    assert.match(draftText, /local draft preview/i, "Local draft preview must be clearly labeled as a local draft preview");
    assert.ok(!/The live link shows the same content/i.test(draftText), "Local draft preview must NOT falsely assure that the live link shows the same content");

    // 16c. When server retrieval fails (error, null, or disconnected client), Preview live link must show an accurate unavailable message and NEVER local content
    for (const mode of ["error", "throw", "null", "no-client"]) {
      await page.evaluate((m) => {
        if (m === "no-client") {
          window.__pf.__savedClient = window.__pf.ui.auth.client;
          window.__pf.ui.auth.client = null;
        } else {
          if (window.__pf.__savedClient) {
            window.__pf.ui.auth.client = window.__pf.__savedClient;
            window.__pf.__savedClient = null;
          }
          window.__pf.__rpcMode = m;
        }
      }, mode);

      const [errPopup] = await Promise.all([
        page.waitForEvent("popup"),
        page.locator('[data-preacher-legacy-warning] [data-action="share-preview"][data-kind="preacher"][data-mode="published"]').click(),
      ]);
      await errPopup.waitForFunction(() => !document.body.innerText.includes("Loading live published"), { timeout: 3000 });
      const errText = await errPopup.locator("body").innerText();
      const hasUnavailableAttr = (await errPopup.locator("[data-preview-unavailable]").count()) === 1;
      await errPopup.close();

      assert.equal(hasUnavailableAttr, true, `Unavailable marker missing for live preview failure mode: ${mode}`);
      assert.match(errText, /unavailable|could not retrieve/i, `Expected accurate unavailable message for mode: ${mode}`);
      assert.ok(!errText.includes(LOCAL_EDITED_PROSE), `Failed live preview (${mode}) must NEVER fall back to local manuscript text`);
      assert.ok(!/The live link shows the same content/i.test(errText), `Failed live preview (${mode}) must not claim live content matches local draft`);
    }
  });

  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join("; ")}`);
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\nPhase 1 regression summary: ${results.length - failed.length} passed, ${failed.length} failed.`);
if (failed.length) process.exit(1);
