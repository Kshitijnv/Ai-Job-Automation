const assert = require("assert");
const path = require("path");
const { spawnSync } = require("child_process");
const { chromium } = require("playwright");
const {
  SECTION_ORDER,
  discoverSections,
  discoverJobs,
  ensureSectionActive,
  getActiveSectionName,
  getRequestedSection,
  normalizeSectionName,
  processSection,
  selectRequestedSections,
  isJobPermanentlyExcludedByHistory
} = require("../naukri/naukri-agent");

const jobsBySection = {
  Applies: [{ id: "apply-1", title: "Apply job A" }, { id: "apply-2", title: "Apply job B" }],
  "Handpicked for you": [{ id: "handpicked-1", title: "Handpicked job A" }, { id: "handpicked-2", title: "Handpicked job B" }],
  Profile: [{ id: "profile-1", title: "Profile job" }],
  Preferences: [{ id: "preferences-1", title: "Preferences job" }],
  "You might like": [{ id: "recommended-1", title: "Recommended job" }]
};

function sectionFixture(defaultSection, order) {
  const tabs = order.map(section => `<button role="tab" aria-selected="${section === defaultSection}" class="${section === defaultSection ? "active" : ""}">${section} (${section === "Applies" ? 21 : 57})</button>`).join("");
  return `
    <nav>${tabs}</nav>
    <h1>Jobs</h1>
    <button id="apply-button">Apply</button>
    <main id="job-list"></main>
    <script>(() => {
      const jobs = ${JSON.stringify(jobsBySection)};
      const list = document.querySelector("#job-list");
      window.selectionSections = [];
      window.applyClicks = 0;
      document.querySelector("#apply-button").addEventListener("click", () => window.applyClicks += 1);
      document.addEventListener("change", event => {
        if (event.target.matches("input[type=checkbox]") && event.target.checked) {
          window.selectionSections.push({ jobId: event.target.closest("article").dataset.jobId, section: document.querySelector("[role=tab][aria-selected=true]").innerText.replace(/\\s*\\(\\d+\\)$/, "") });
        }
      });
      const render = section => {
        const currentJobs = jobs[section] || [];
        list.innerHTML = currentJobs.map(job => '<article data-job-id="' + job.id + '"><input type="checkbox"><h2>' + job.title + '</h2></article>').join("");
      };
      const tabs = [...document.querySelectorAll("[role=tab]")];
      const active = tabs.find(tab => tab.getAttribute("aria-selected") === "true");
      render(active.innerText.replace(/\\s*\\(\\d+\\)$/, ""));
      for (const tab of tabs) tab.addEventListener("click", () => {
        for (const candidate of tabs) {
          candidate.setAttribute("aria-selected", String(candidate === tab));
          candidate.classList.toggle("active", candidate === tab);
        }
        render(tab.innerText.replace(/\\s*\\(\\d+\\)$/, ""));
      });
    })();</script>`;
}

// 1. Section name normalization
assert.strictEqual(normalizeSectionName("Applies (21)"), "Applies");
assert.strictEqual(normalizeSectionName("Handpicked for you (14)"), "Handpicked for you");
assert.strictEqual(normalizeSectionName("Handpicked for you"), "Handpicked for you");
assert.strictEqual(normalizeSectionName("handpicked"), "Handpicked for you");
assert.strictEqual(normalizeSectionName("HANDPICKED FOR YOU"), "Handpicked for you");
assert.strictEqual(normalizeSectionName("Profile (57)"), "Profile");
assert.strictEqual(normalizeSectionName("Preferences (40)"), "Preferences");
assert.strictEqual(normalizeSectionName("You might like (66)"), "You might like");
assert.strictEqual(normalizeSectionName("something Profile"), "something Profile");

// 2. Canonical SECTION_ORDER contains Handpicked for you
assert.deepStrictEqual(SECTION_ORDER, ["Applies", "Handpicked for you", "Profile", "Preferences", "You might like"]);

// 3. Section CLI flag parsing
assert.strictEqual(getRequestedSection(["node", "agent.js"]), "");
assert.strictEqual(getRequestedSection(["node", "agent.js", "--section", "Applies"]), "Applies");
assert.strictEqual(getRequestedSection(["node", "agent.js", "--section", "Handpicked for you"]), "Handpicked for you");
assert.strictEqual(getRequestedSection(["node", "agent.js", "--section", "handpicked"]), "Handpicked for you");
assert.strictEqual(getRequestedSection(["node", "agent.js", "--section=Handpicked for you (14)"]), "Handpicked for you");
assert.strictEqual(getRequestedSection(["node", "agent.js", "--section", "profile"]), "Profile");
assert.strictEqual(getRequestedSection(["node", "agent.js", "--section", "PREFERENCES"]), "Preferences");
assert.strictEqual(getRequestedSection(["node", "agent.js", "--section", "You might like"]), "You might like");
assert.strictEqual(getRequestedSection(["node", "agent.js", "--section=Profile (57)"]), "Profile");
assert.throws(() => getRequestedSection(["node", "agent.js", "--section", "Something Else"]), /Invalid Naukri section/);
assert.throws(() => getRequestedSection(["node", "agent.js", "--section", "1"]), /Invalid Naukri section/);

const fakeSections = SECTION_ORDER.map(name => ({ name }));
assert.deepStrictEqual(selectRequestedSections(fakeSections, ""), fakeSections);
for (const name of SECTION_ORDER) {
  assert.deepStrictEqual(selectRequestedSections(fakeSections, name), [fakeSections.find(section => section.name === name)]);
}
for (const [value, section] of [
  ["Applies", "Applies"],
  ["Handpicked for you", "Handpicked for you"],
  ["handpicked", "Handpicked for you"],
  ["Profile", "Profile"],
  ["Preferences", "Preferences"],
  ["You might like", "You might like"]
]) {
  assert.deepStrictEqual(selectRequestedSections(fakeSections, getRequestedSection(["node", "agent.js", "--section", value])), [fakeSections.find(item => item.name === section)]);
}

// 4. CLI error formatting for invalid sections includes Handpicked for you
const agentPath = path.resolve(__dirname, "../naukri/naukri-agent.js");
for (const invalidValue of ["Something Else", "1"]) {
  const result = spawnSync(process.execPath, [agentPath, "--section", invalidValue], { encoding: "utf8", cwd: path.resolve(__dirname, "../../") });
  const output = `${result.stdout || ""}\n${result.stderr || ""}`;
  assert.notStrictEqual(result.status, 0);
  assert.match(output, /Invalid Naukri section:/);
  assert.match(output, /Valid sections:\s*- Applies\s*- Handpicked for you\s*- Profile\s*- Preferences\s*- You might like/);
  assert.doesNotMatch(output, /Naukri Job Automation/);
}

(async () => {
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    const page = await browser.newPage();
    const order = ["Profile", "Handpicked for you", "You might like", "Applies", "Preferences"];
    await page.setContent(sectionFixture("Profile", order));

    // Test 5: Section discovery discovers all 5 sections in canonical order
    const discovered = await discoverSections(page);
    assert.deepStrictEqual(discovered.map(section => section.name), SECTION_ORDER);

    // Test 6: Activate Handpicked for you section
    let state = await ensureSectionActive(page, "Handpicked for you");
    assert.strictEqual(await getActiveSectionName(page), "Handpicked for you");
    assert.deepStrictEqual(state.jobs.map(job => job.jobId), ["handpicked-1", "handpicked-2"]);

    // Test 7: Activate Applies section
    state = await ensureSectionActive(page, "Applies");
    assert.strictEqual(await getActiveSectionName(page), "Applies");
    assert.deepStrictEqual(state.jobs.map(job => job.jobId), ["apply-1", "apply-2"]);

    // Simulate Naukri's post-navigation default changing back to Profile.
    await page.locator("[role=tab]").filter({ hasText: "Profile" }).click();
    assert.strictEqual(await getActiveSectionName(page), "Profile");
    state = await ensureSectionActive(page, "Applies");
    assert.strictEqual(await getActiveSectionName(page), "Applies");
    assert.deepStrictEqual(state.jobs.map(job => job.jobId), ["apply-1", "apply-2"]);

    // The inverse default is also corrected, with a different tab order.
    await page.setContent(sectionFixture("Applies", ["Preferences", "Handpicked for you", "Applies", "You might like", "Profile"]));
    state = await ensureSectionActive(page, "Profile");
    assert.strictEqual(await getActiveSectionName(page), "Profile");
    assert.deepStrictEqual(state.jobs.map(job => job.jobId), ["profile-1"]);

    // The active section's live DOM is the source of each discovery result.
    const liveJobs = await discoverJobs(page);
    assert.deepStrictEqual(liveJobs.map(job => job.jobId), ["profile-1"]);

    // Test 8: Job card checkbox detection with live Naukri DOM structure
    // (input[type='checkbox'] has opacity: 0, icon has aria-hidden='true', label.tuple-check-box is visible)
    await page.setContent(`
      <article data-job-id="job-live-tuple" class="jobTuple">
        <label class="dspIB saveJobContainer tuple-check-box" for="jobTupleCheck-1" style="display:inline-block;width:18px;height:18px;">
          <input type="checkbox" id="jobTupleCheck-1" class="tuple-check-input" style="opacity:0;width:18px;height:18px;">
          <i class="dspIB naukicon naukicon-ot-checkbox" aria-hidden="true" style="display:inline-block;width:18px;height:18px;"></i>
        </label>
        <h2>Senior React Developer</h2>
      </article>
      <article data-job-id="job-disabled-cb">
        <input type="checkbox" disabled style="width:18px;height:18px;">
        <h2>Inactive Role</h2>
      </article>
    `);
    const cardTests = await discoverJobs(page);
    const liveCard = cardTests.find(j => j.jobId === "job-live-tuple");
    const disabledCard = cardTests.find(j => j.jobId === "job-disabled-cb");
    assert.ok(liveCard, "liveCard found");
    assert.strictEqual(liveCard.hasSelectableCheckbox, true, "liveCard tuple-check-box with opacity:0 input must be recognized as selectable");
    assert.ok(disabledCard, "disabledCard found");
    assert.strictEqual(disabledCard.hasSelectableCheckbox, false, "disabled checkbox must not be recognized as selectable");

    // Test 9: Persistent history re-evaluation
    // A job previously marked SKIPPED_NO_CHECKBOX is NOT excluded if the live job now has a selectable checkbox
    const mockHistory = {
      jobs: {
        "job-live-tuple": { jobId: "job-live-tuple", status: "SKIPPED_NO_CHECKBOX" },
        "job-disabled-cb": { jobId: "job-disabled-cb", status: "SKIPPED_NO_CHECKBOX" },
        "job-applied": { jobId: "job-applied", status: "APPLIED" }
      }
    };
    assert.strictEqual(isJobPermanentlyExcludedByHistory(mockHistory, "job-live-tuple", liveCard), false, "Live job with checkbox must NOT be excluded by past SKIPPED_NO_CHECKBOX");
    assert.strictEqual(isJobPermanentlyExcludedByHistory(mockHistory, "job-disabled-cb", disabledCard), true, "Live job without checkbox remains excluded if already SKIPPED_NO_CHECKBOX");
    assert.strictEqual(isJobPermanentlyExcludedByHistory(mockHistory, "job-applied", liveCard), true, "APPLIED job is always permanently excluded");

    // Exercise the per-job guard with a dry-run navigation that resets Naukri to Profile.
    await page.setContent(sectionFixture("Profile", ["Profile", "Handpicked for you", "Applies", "Preferences", "You might like"]));
    const inspectSection = (await discoverSections(page)).find(section => section.name === "Applies");
    const inspectOnly = await processSection(page, inspectSection, { jobs: {} }, {}, {}, true, false, Number.POSITIVE_INFINITY);
    assert.strictEqual(inspectOnly.processedJobs, 0);
    assert.strictEqual(await getActiveSectionName(page), "Applies");
    assert.deepStrictEqual(await page.evaluate(() => window.selectionSections), []);
    assert.strictEqual(await page.evaluate(() => window.applyClicks), 0);

    // Dry-run on Handpicked for you section
    await page.setContent(sectionFixture("Handpicked for you", ["Handpicked for you", "Profile", "Applies", "Preferences", "You might like"]));
    const handpickedSection = (await discoverSections(page)).find(section => section.name === "Handpicked for you");
    page.goto = async () => {
      await page.locator("[role=tab]").filter({ hasText: "Profile" }).click();
    };
    const handpickedRun = await processSection(page, handpickedSection, { jobs: {} }, {}, {}, false, true, Number.POSITIVE_INFINITY);
    assert.strictEqual(handpickedRun.processedJobs, 2);
    assert.deepStrictEqual(await page.evaluate(() => window.selectionSections), [
      { jobId: "handpicked-1", section: "Handpicked for you" },
      { jobId: "handpicked-2", section: "Handpicked for you" }
    ]);
    assert.strictEqual(await page.evaluate(() => window.applyClicks), 0);

    // Limit run on Applies section
    await page.setContent(sectionFixture("Applies", ["Applies", "Handpicked for you", "Profile", "Preferences", "You might like"]));
    const limitedSection = (await discoverSections(page)).find(section => section.name === "Applies");
    page.goto = async () => {
      await page.locator("[role=tab]").filter({ hasText: "Profile" }).click();
    };
    const limitedRun = await processSection(page, limitedSection, { jobs: {} }, {}, {}, false, true, 1);
    assert.strictEqual(limitedRun.processedJobs, 1);
    assert.deepStrictEqual(await page.evaluate(() => window.selectionSections), [
      { jobId: "apply-1", section: "Applies" }
    ]);
    assert.strictEqual(await page.evaluate(() => window.applyClicks), 0);
  } finally {
    await browser.close();
  }
  console.log("Naukri section context tests passed");
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
