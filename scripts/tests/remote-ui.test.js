/**
 * remote-ui.test.js
 *
 * Playwright mobile-viewport regression tests for ui/remote/index.html.
 * Verifies the collapsible "Saved phone answers" panel, Refresh/Delete flows,
 * count badge behavior, and mobile layout without mutating real application files.
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const UI_PATH = path.resolve(__dirname, "..", "..", "ui", "remote", "index.html");

async function launchBrowser() {
  try {
    return await chromium.launch({ headless: true });
  } catch {
    return await chromium.launch({ channel: "msedge", headless: true });
  }
}

function makeSavedAnswers(count) {
  return Array.from({ length: count }, (_, idx) => ({
    id: `pa_${idx + 1}`,
    question: `How many years of experience do you have in Skill ${idx + 1}?`,
    variants: idx === 0
      ? ["How many years of experience do you have in Skill 1?", "Years in Skill 1?"]
      : [`How many years of experience do you have in Skill ${idx + 1}?`],
    answer: idx % 2 === 0 ? "3" : "0",
    answeredAt: "2026-12-23T10:00:00.000Z"
  }));
}

function makePastRuns(count) {
  return Array.from({ length: count }, (_, idx) => ({
    id: `20261223-${String(180000 - idx).padStart(6, "0")}-naukri-apply`,
    flow: "naukri-apply",
    args: idx === 0 ? ["--limit", "25"] : [],
    status: idx % 3 === 0 ? "failed" : "success",
    startedAt: "2026-12-23T12:00:00.000Z",
    endedAt: "2026-12-23T12:05:00.000Z",
    exitCode: idx % 3 === 0 ? 1 : 0
  }));
}

async function runTests() {
  console.log("Running Mobile Remote UI tests...\n");
  const html = fs.readFileSync(UI_PATH, "utf8");
  const browser = await launchBrowser();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });

  let savedAnswers = makeSavedAnswers(25);
  let pastRuns = makePastRuns(15);
  let pendingGroups = [
    {
      id: "g1",
      question: "Select the preferred location you want to relocate",
      memberKeys: ["select the preferred location you want to relocate"],
      type: "multi_choice",
      multiSelect: true,
      options: ["Delhi / NCR", "Noida", "Gurugram", "Mumbai, Navi Mumbai", "Remote"],
      suggestedAnswer: "Noida",
      suggestionSource: "answers.relocation.locations",
      note: "",
      variants: ["Select the preferred location you want to relocate"],
      jobs: [{ jobId: "j1", title: ".NET Developer", company: "Acme" }]
    },
    {
      id: "g2",
      question: "Select your official notice period slab?",
      memberKeys: ["select your official notice period slab"],
      type: "choice",
      multiSelect: false,
      options: ["Immediate", "15 days", "30 days", "90 days"],
      suggestedAnswer: "",
      suggestionSource: "",
      note: "",
      variants: ["Select your official notice period slab?"],
      jobs: [{ jobId: "j2", title: "Full Stack Dev", company: "Beta" }]
    }
  ];
  let submittedAnswers = [];
  let phoneAnswersFetchCount = 0;
  let runsFetchCount = 0;
  const deletedIds = [];
  const pageErrors = [];

  try {
    const page = await context.newPage();
    page.on("pageerror", error => pageErrors.push(error.message));

    await page.route("http://remote.test/**", async route => {
      const url = new URL(route.request().url());
      if (url.pathname === "/" || url.pathname === "/index.html") {
        return route.fulfill({ status: 200, contentType: "text/html; charset=UTF-8", body: html });
      }
      if (url.pathname === "/api/flows") {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify([{ id: "naukri-apply", label: "Naukri - Profile" }])
        });
      }
      if (url.pathname === "/api/status") {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ running: false, run: null, lines: [], nextLine: 0, host: "TEST-LAPTOP" })
        });
      }
      if (url.pathname === "/api/runs") {
        runsFetchCount += 1;
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(pastRuns)
        });
      }
      if (url.pathname === "/api/questions") {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ groups: pendingGroups, totalQuestions: pendingGroups.length, grouping: false, ungrouped: 0 })
        });
      }
      if (url.pathname === "/api/questions/answers") {
        const body = route.request().postDataJSON();
        submittedAnswers.push(body);
        for (const item of body.answers || []) {
          const group = pendingGroups.find(g => g.id === item.groupId);
          if (group) {
            savedAnswers.unshift({
              id: `pa_sub_${item.groupId}`,
              question: group.question,
              variants: group.variants,
              answer: item.answer,
              answeredAt: "2026-12-23T13:50:00.000Z"
            });
          }
        }
        pendingGroups = [];
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true, saved: (body.answers || []).length, skipped: (body.skip || []).length })
        });
      }
      if (url.pathname === "/api/phone-answers") {
        phoneAnswersFetchCount += 1;
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(savedAnswers)
        });
      }
      if (url.pathname === "/api/phone-answers/delete") {
        const body = route.request().postDataJSON();
        deletedIds.push(body.id);
        savedAnswers = savedAnswers.filter(item => item.id !== body.id);
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true })
        });
      }
      return route.fulfill({ status: 404, body: "Not found" });
    });

    await page.goto("http://remote.test/");
    await page.locator("#mainView").waitFor({ state: "visible" });
    await page.locator("#savedCount").waitFor({ state: "visible" });
    await page.locator("#runsCount").waitFor({ state: "visible" });

    // Test 1: Collapsed by default with count pill visible & no mobile horizontal overflow
    assert.strictEqual(await page.locator("#savedToggle").getAttribute("aria-expanded"), "false");
    assert.strictEqual(await page.locator("#savedPanel").isVisible(), false, "Saved phone answers must start collapsed");
    assert.strictEqual(await page.locator("#savedCount").innerText(), "25");

    const collapsedCardBox = await page.locator("#savedCard").boundingBox();
    assert(collapsedCardBox && collapsedCardBox.height < 90, `Collapsed card should be compact (<90px), got ${collapsedCardBox?.height}`);

    const noHorizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    assert.strictEqual(noHorizontalOverflow, true, "Mobile UI must not horizontally overflow");
    console.log("✓ Test 1 Passed: Saved phone answers starts collapsed with compact card height and count badge.");

    // Test 2: Refresh while collapsed updates list/count without forcibly expanding
    savedAnswers.push({
      id: "pa_26",
      question: "How many years in SQL?",
      variants: ["How many years in SQL?"],
      answer: "3",
      answeredAt: "2026-12-23T10:05:00.000Z"
    });
    const fetchesBeforeCollapsedRefresh = phoneAnswersFetchCount;
    await page.locator("#refreshSaved").click();
    await page.waitForFunction(() => document.getElementById("savedCount").textContent === "26");
    assert.strictEqual(phoneAnswersFetchCount, fetchesBeforeCollapsedRefresh + 1);
    assert.strictEqual(await page.locator("#savedPanel").isVisible(), false, "Refresh must not force-expand collapsed panel");
    console.log("✓ Test 2 Passed: Refresh updates count and preserves collapsed state.");

    // Test 3: Expanding reveals all saved items, variants metadata, and bounds card height via internal scroll
    await page.locator("#savedToggle").click();
    assert.strictEqual(await page.locator("#savedToggle").getAttribute("aria-expanded"), "true");
    assert.strictEqual(await page.locator("#savedPanel").isVisible(), true);
    assert.strictEqual(await page.locator("#savedList > div").count(), 26);
    assert.match(await page.locator("#savedList > div").first().innerText(), /\(\+1 similar\)/);

    const expandedCardBox = await page.locator("#savedCard").boundingBox();
    const listScrollable = await page.locator("#savedList").evaluate(el => el.scrollHeight > el.clientHeight && el.clientHeight <= window.innerHeight * 0.55);
    assert(expandedCardBox && expandedCardBox.height < 520, `Expanded card height should stay bounded, got ${expandedCardBox?.height}`);
    assert.strictEqual(listScrollable, true, "Long saved list should scroll internally rather than bloating page height");
    console.log("✓ Test 3 Passed: Clicking toggle expands panel with bounded scrollable height.");

    // Test 4: Canceling delete leaves item intact; accepting delete removes it and preserves expanded state
    page.once("dialog", dialog => dialog.dismiss());
    await page.locator("#savedList button[data-id='pa_1']").click();
    assert.deepStrictEqual(deletedIds, []);
    assert.strictEqual(await page.locator("#savedList button[data-id='pa_1']").count(), 1);

    page.once("dialog", dialog => dialog.accept());
    await page.locator("#savedList button[data-id='pa_1']").click();
    await page.waitForFunction(() => document.getElementById("savedCount").textContent === "25");
    assert.deepStrictEqual(deletedIds, ["pa_1"]);
    assert.strictEqual(await page.locator("#savedPanel").isVisible(), true, "Panel stays open after deleting an item");
    assert.strictEqual(await page.locator("#savedList button[data-id='pa_1']").count(), 0);
    console.log("✓ Test 4 Passed: Deleting a saved answer works (including cancel guard) and keeps panel open.");

    // Test 5: Refresh while expanded keeps panel open
    savedAnswers = [];
    await page.locator("#refreshSaved").click();
    await page.waitForFunction(() => document.getElementById("savedList").textContent.includes("None yet."));
    assert.strictEqual(await page.locator("#savedPanel").isVisible(), true, "Refresh must keep expanded panel open");
    assert.strictEqual(await page.locator("#savedCount").isVisible(), false, "Count badge hides when 0 answers remain");
    console.log("✓ Test 5 Passed: Refresh while expanded preserves open state and handles empty list.");

    // Test 6: Clicking toggle collapses Saved phone answers panel cleanly
    await page.locator("#savedToggle").click();
    assert.strictEqual(await page.locator("#savedToggle").getAttribute("aria-expanded"), "false");
    assert.strictEqual(await page.locator("#savedPanel").isVisible(), false);
    console.log("✓ Test 6 Passed: Clicking toggle cleanly collapses Saved phone answers panel.");

    // Test 7: Past runs starts collapsed with compact card height and count badge
    assert.strictEqual(await page.locator("#runsToggle").getAttribute("aria-expanded"), "false");
    assert.strictEqual(await page.locator("#runsPanel").isVisible(), false, "Past runs must start collapsed");
    assert.strictEqual(await page.locator("#runsCount").innerText(), "15");
    const collapsedRunsBox = await page.locator("#runsCard").boundingBox();
    assert(collapsedRunsBox && collapsedRunsBox.height < 90, `Collapsed runs card should be compact (<90px), got ${collapsedRunsBox?.height}`);
    console.log("✓ Test 7 Passed: Past runs starts collapsed with compact card height and count badge.");

    // Test 8: Refresh while collapsed updates Past runs count without force-expanding
    pastRuns = makePastRuns(25); // UI slices to 20 max
    const runsFetchesBefore = runsFetchCount;
    await page.locator("#refreshRuns").click();
    await page.waitForFunction(() => document.getElementById("runsCount").textContent === "20");
    assert.strictEqual(runsFetchCount, runsFetchesBefore + 1);
    assert.strictEqual(await page.locator("#runsPanel").isVisible(), false, "Refresh must not force-expand collapsed Past runs");
    console.log("✓ Test 8 Passed: Refresh updates Past runs count and preserves collapsed state.");

    // Test 9: Expanding Past runs shows entries, preserves full log links, and scrolls internally
    await page.locator("#runsToggle").click();
    assert.strictEqual(await page.locator("#runsToggle").getAttribute("aria-expanded"), "true");
    assert.strictEqual(await page.locator("#runsPanel").isVisible(), true);
    assert.strictEqual(await page.locator("#runs > div").count(), 20);
    assert.match(await page.locator("#runs > div a").first().getAttribute("href"), /^\/api\/log\?id=/);

    const expandedRunsBox = await page.locator("#runsCard").boundingBox();
    const runsScrollable = await page.locator("#runs").evaluate(el => el.scrollHeight > el.clientHeight && el.clientHeight <= window.innerHeight * 0.55);
    assert(expandedRunsBox && expandedRunsBox.height < 520, `Expanded Past runs card height should stay bounded, got ${expandedRunsBox?.height}`);
    assert.strictEqual(runsScrollable, true, "Long Past runs list should scroll internally");
    console.log("✓ Test 9 Passed: Expanding Past runs displays entries with log links and bounded scrollable height.");

    // Test 10: Refresh while Past runs expanded handles empty state cleanly, then collapses with zero page errors
    pastRuns = [];
    await page.locator("#refreshRuns").click();
    await page.waitForFunction(() => document.getElementById("runs").textContent.includes("No runs yet."));
    assert.strictEqual(await page.locator("#runsPanel").isVisible(), true, "Refresh must keep expanded Past runs open");
    assert.strictEqual(await page.locator("#runsCount").isVisible(), false, "Past runs badge hides when empty");

    await page.locator("#runsToggle").click();
    assert.strictEqual(await page.locator("#runsToggle").getAttribute("aria-expanded"), "false");
    assert.strictEqual(await page.locator("#runsPanel").isVisible(), false);
    console.log("✓ Test 10 Passed: Empty Past runs, refresh preservation, and collapse passed.");

    // Test 11: Multi-select checkbox options render cleanly, preserve pre-checked suggestion, and submit array (preserving commas inside option labels)
    const multiCard = page.locator("#qList .q[data-id='g1']");
    assert.strictEqual(await multiCard.locator(".opt-box").count(), 5);
    assert.strictEqual(await multiCard.locator(".opt-box[value='Noida']").isChecked(), true, "Suggested option must be pre-checked");
    await multiCard.locator(".opt-box[value='Mumbai, Navi Mumbai']").check();
    await multiCard.locator(".opt-box[value='Remote']").check();

    // Test 12: Single-choice option buttons render, select cleanly, and array answer displays properly in Saved phone answers
    const choiceCard = page.locator("#qList .q[data-id='g2']");
    assert.strictEqual(await choiceCard.locator(".yn button").count(), 4);
    await choiceCard.locator(".yn button[data-v='90 days']").click();
    assert.strictEqual(await choiceCard.locator(".ans").inputValue(), "90 days");

    page.once("dialog", dialog => dialog.accept());
    await page.locator("#sendAnswersBtn").click();
    await page.waitForFunction(() => document.querySelectorAll("#qList .q").length === 0);
    assert.strictEqual(submittedAnswers.length, 1);
    assert.deepStrictEqual(submittedAnswers[0].answers, [
      { groupId: "g1", answer: ["Noida", "Mumbai, Navi Mumbai", "Remote"] },
      { groupId: "g2", answer: "90 days" }
    ]);

    await page.locator("#savedToggle").click();
    assert.match(await page.locator("#savedList").innerText(), /Noida, Mumbai, Navi Mumbai, Remote/);
    assert.match(await page.locator("#savedList").innerText(), /90 days — Select your official notice period slab\?/);
    await page.locator("#savedToggle").click();

    const noOverflowAfterQuestions = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    assert.strictEqual(noOverflowAfterQuestions, true, "Mobile UI must stay within viewport width with option controls");
    assert.deepStrictEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join("; ")}`);
    console.log("✓ Test 11 & 12 Passed: Multi-select checkboxes and single-choice option buttons work end-to-end with zero page errors.");

    console.log("\nALL 12 MOBILE REMOTE UI TESTS PASSED!");
  } finally {
    await context.close();
    await browser.close();
  }
}

runTests().catch(err => {
  console.error("Remote UI test failed:", err);
  process.exitCode = 1;
});
