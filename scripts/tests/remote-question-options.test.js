/**
 * remote-question-options.test.js
 *
 * End-to-end tests verifying that question options (multi-select checkboxes,
 * radio groups, selects, custom comboboxes) are extracted from Naukri question
 * cards, carried through review_queue / history / question-review, serialized
 * with array support in answer-bank, and applied back to Naukri controls.
 */

"use strict";

const assert = require("assert");
const { chromium } = require("playwright");
const naukriAgent = require("../naukri/naukri-agent");
const answerBank = require("../remote/answer-bank");
const questionReview = require("../remote/question-review");
const reviewQueue = require("../lib/review-queue");

async function launchBrowser() {
  try {
    return await chromium.launch({ headless: true });
  } catch {
    return await chromium.launch({ channel: "msedge", headless: true });
  }
}

async function runTests() {
  console.log("Running Naukri Question Options -> Mobile -> Apply pipeline tests...\n");
  const browser = await launchBrowser();
  const context = await browser.newContext();
  const originalQueueUpdate = reviewQueue.updateFromFormResults;
  const originalHybridResolve = naukriAgent.hybridResolver.resolve;
  reviewQueue.updateFromFormResults = () => {};
  naukriAgent.hybridResolver.resolve = async () => ({ status: "NEEDS_USER_INPUT", reason: "No configured answer in test" });

  try {
    const page = await context.newPage();

    // Test 1: Multi-select checkbox question ("Select the preferred location you want to relocate")
    // extracts all checkbox options, controlType, and multiSelect into finalizeJob history.
    await page.setContent(`
      <div class="chatbot_Drawer">
        <div class="chatbot_MessageContainer">
          <div class="botMsg msg">Select the preferred location you want to relocate</div>
          <div class="multiselectcheckboxes">
            <input id="loc-1" type="checkbox" class="mcc__checkbox" value="Delhi / NCR">
            <label for="loc-1" class="mcc__label">Delhi / NCR</label>
            <input id="loc-2" type="checkbox" class="mcc__checkbox" value="Noida">
            <label for="loc-2" class="mcc__label">Noida</label>
            <input id="loc-3" type="checkbox" class="mcc__checkbox" value="Gurugram">
            <label for="loc-3" class="mcc__label">Gurugram</label>
            <input id="loc-4" type="checkbox" class="mcc__checkbox" value="Mumbai, Navi Mumbai">
            <label for="loc-4" class="mcc__label">Mumbai, Navi Mumbai</label>
            <input id="loc-5" type="checkbox" class="mcc__checkbox" value="Remote">
            <label for="loc-5" class="mcc__label">Remote</label>
          </div>
          <div class="sendMsg">Save</div>
        </div>
      </div>
    `);

    const job = { jobId: "job-multi-1", title: "Software Engineer", company: "Acme" };
    const history = { jobs: {}, noSave: true };
    const emptyConfig = { answers: { experience: { technologies: {} } } };
    const finalizeResult = await naukriAgent.finalizeJob(page, job, history, "Applies", emptyConfig, {}, false, false, "https://www.naukri.com/job-listings-1");
    assert.strictEqual(finalizeResult.status, "NEEDS_USER_INPUT");
    const noted = history.jobs["job-multi-1"];
    assert.strictEqual(noted.question, "Select the preferred location you want to relocate");
    assert.strictEqual(noted.controlType, "checkbox_group");
    assert.strictEqual(noted.multiSelect, true);
    assert.deepStrictEqual(noted.options, ["Delhi / NCR", "Noida", "Gurugram", "Mumbai, Navi Mumbai", "Remote"]);
    console.log("✓ Test 1 Passed: Multi-select checkbox options captured accurately into NEEDS_USER_INPUT history.");

    // Test 2: Radio group extracts single-select options (not multiSelect)
    await page.setContent(`
      <div class="chatbot_Drawer">
        <div class="chatbot_MessageContainer">
          <div class="botMsg msg">Select your official notice period slab?</div>
          <input id="np-1" type="radio" name="np" value="Immediate"><label for="np-1">Immediate</label>
          <input id="np-2" type="radio" name="np" value="15 days"><label for="np-2">15 days</label>
          <input id="np-3" type="radio" name="np" value="30 days"><label for="np-3">30 days</label>
          <input id="np-4" type="radio" name="np" value="90 days"><label for="np-4">90 days</label>
        </div>
      </div>
    `);
    const radioResult = await naukriAgent.handleNaukriRecruiterChatbot(page, { jobId: "job-radio-1", title: "Dev" }, emptyConfig, {});
    assert.strictEqual(radioResult.status, "NEEDS_USER_INPUT");
    assert.strictEqual(radioResult.controlType, "radio_group");
    assert.strictEqual(Boolean(radioResult.multiSelect), false);
    assert.deepStrictEqual(radioResult.options, ["Immediate", "15 days", "30 days", "90 days"]);
    console.log("✓ Test 2 Passed: Single-select radio options captured with multiSelect=false.");

    // Test 3: Select dropdown strips placeholder "Choose" option and captures choices
    await page.setContent(`
      <div class="chatbot_Drawer">
        <div class="chatbot_MessageContainer">
          <div class="botMsg msg">Which shift timing works best for you?</div>
          <select>
            <option value="">Choose</option>
            <option value="day">Day Shift</option>
            <option value="uk">UK Shift</option>
            <option value="rotational">Rotational</option>
          </select>
        </div>
      </div>
    `);
    const selectResult = await naukriAgent.handleNaukriRecruiterChatbot(page, { jobId: "job-select-1", title: "Dev" }, emptyConfig, {});
    assert.strictEqual(selectResult.status, "NEEDS_USER_INPUT");
    assert.strictEqual(selectResult.controlType, "select");
    assert.deepStrictEqual(selectResult.options, ["Day Shift", "UK Shift", "Rotational"]);
    console.log("✓ Test 3 Passed: Dropdown options captured with empty placeholder excluded.");

    // Test 4: Custom combobox clicks trigger safely to collect [role='option'] labels
    await page.setContent(`
      <div class="chatbot_Drawer">
        <div class="chatbot_MessageContainer">
          <div class="botMsg msg">Preferred joining window?</div>
          <button type="button" role="combobox" aria-haspopup="listbox">Select</button>
        </div>
      </div>
    `);
    await page.locator("[role='combobox']").evaluate(btn => {
      btn.addEventListener("click", () => {
        const list = document.createElement("div");
        list.setAttribute("role", "listbox");
        for (const label of ["Within 15 days", "Within 30 days", "Within 60 days"]) {
          const opt = document.createElement("div");
          opt.setAttribute("role", "option");
          opt.textContent = label;
          list.appendChild(opt);
        }
        btn.after(list);
      }, { once: true });
    });
    const comboResult = await naukriAgent.handleNaukriRecruiterChatbot(page, { jobId: "job-combo-1", title: "Dev" }, emptyConfig, {});
    assert.strictEqual(comboResult.status, "NEEDS_USER_INPUT");
    assert.strictEqual(comboResult.controlType, "custom_combobox");
    assert.deepStrictEqual(comboResult.options, ["Within 15 days", "Within 30 days", "Within 60 days"]);
    console.log("✓ Test 4 Passed: Custom combobox opens safely on NEEDS_USER_INPUT to extract options.");

    // Test 5: question-review collects options from run history & exposes multi_choice group to mobile UI
    const items = questionReview.collectFromRun("naukri-apply", "2026-12-23T00:00:00.000Z", {
      jobs: {
        "job-multi-1": {
          ...noted,
          processedAt: "2026-12-23T13:45:00.000Z"
        }
      }
    });
    assert.strictEqual(items.length, 1);
    assert.deepStrictEqual(items[0].options, ["Delhi / NCR", "Noida", "Gurugram", "Mumbai, Navi Mumbai", "Remote"]);
    assert.strictEqual(items[0].multiSelect, true);

    const state = { questions: {}, dismissed: [], groups: [] };
    questionReview.addQuestions(state, items);
    state.groups = questionReview.basicGroups(state);
    const view = questionReview.viewFromState(state);
    assert.strictEqual(view.groups.length, 1);
    assert.strictEqual(view.groups[0].type, "multi_choice");
    assert.strictEqual(view.groups[0].multiSelect, true);
    assert.deepStrictEqual(view.groups[0].options, ["Delhi / NCR", "Noida", "Gurugram", "Mumbai, Navi Mumbai", "Remote"]);

    const prompt = questionReview.buildPrompt(
      Object.values(state.questions).map((q, idx) => ({ id: `q${idx + 1}`, text: q.text, options: q.options, multiSelect: q.multiSelect })),
      emptyConfig
    );
    assert.match(prompt, /multi-select checkboxes/);
    assert.match(prompt, /Mumbai, Navi Mumbai/);

    const queueItems = questionReview.collectFromReviewQueue({
      questions: {
        q1: {
          question: "Select the preferred location you want to relocate",
          status: "Pending",
          options: ["Delhi / NCR", "Noida"],
          controlType: "checkbox_group",
          multiSelect: true,
          applications: [{ jobId: "rq-1", title: "Dev", company: "X", portal: "naukri" }]
        }
      }
    });
    assert.strictEqual(queueItems.length, 1);
    assert.deepStrictEqual(queueItems[0].options, ["Delhi / NCR", "Noida"]);
    assert.strictEqual(queueItems[0].multiSelect, true);
    console.log("✓ Test 5 Passed: question-review collects, groups, prompts, and serves options to phone.");

    // Test 6: answer-bank preserves multi-select arrays (even options containing commas) & applies to checkboxes on Naukri
    const multiVal = answerBank.normalizeAnswerValue(["Delhi / NCR", "Mumbai, Navi Mumbai"]);
    assert.deepStrictEqual(multiVal, ["Delhi / NCR", "Mumbai, Navi Mumbai"]);
    assert.strictEqual(answerBank.normalizeAnswerValue(["90 days"]), "90 days");

    const resolvedMulti = answerBank.toResolved({
      id: "pa_test_multi",
      question: "Select the preferred location you want to relocate",
      answer: multiVal
    });
    assert.deepStrictEqual(resolvedMulti.answer, ["Delhi / NCR", "Mumbai, Navi Mumbai"]);
    assert.strictEqual(resolvedMulti.displayValue, "Delhi / NCR, Mumbai, Navi Mumbai");

    await page.setContent(`
      <div class="chatbot_MessageContainer">
        <div class="botMsg msg">Select the preferred location you want to relocate</div>
        <div class="multiselectcheckboxes">
          <input id="loc-1" type="checkbox" class="mcc__checkbox" value="Delhi / NCR">
          <label for="loc-1" class="mcc__label">Delhi / NCR</label>
          <input id="loc-2" type="checkbox" class="mcc__checkbox" value="Noida">
          <label for="loc-2" class="mcc__label">Noida</label>
          <input id="loc-3" type="checkbox" class="mcc__checkbox" value="Gurugram">
          <label for="loc-3" class="mcc__label">Gurugram</label>
          <input id="loc-4" type="checkbox" class="mcc__checkbox" value="Mumbai, Navi Mumbai">
          <label for="loc-4" class="mcc__label">Mumbai, Navi Mumbai</label>
          <input id="loc-5" type="checkbox" class="mcc__checkbox" value="Remote">
          <label for="loc-5" class="mcc__label">Remote</label>
        </div>
      </div>
    `);
    const checkboxDiscovery = await naukriAgent.discoverNaukriAnswerControls(page.locator(".chatbot_MessageContainer"), resolvedMulti);
    const applyRes = await naukriAgent.applyNaukriAnswerControl(checkboxDiscovery, resolvedMulti, resolvedMulti.answer);
    assert.strictEqual(applyRes.status, "APPLIED");
    assert.deepStrictEqual(
      await page.locator(".mcc__checkbox").evaluateAll(els => els.map(e => e.checked)),
      [true, false, false, true, false]
    );
    console.log("✓ Test 6 Passed: Saved multi-select phone answer selects exact Naukri checkboxes cleanly.");

    console.log("\nALL 6 END-TO-END QUESTION OPTION PIPELINE TESTS PASSED!");
  } finally {
    reviewQueue.updateFromFormResults = originalQueueUpdate;
    naukriAgent.hybridResolver.resolve = originalHybridResolve;
    await context.close();
    await browser.close();
  }
}

runTests().catch(err => {
  console.error("Question options test failed:", err);
  process.exitCode = 1;
});
