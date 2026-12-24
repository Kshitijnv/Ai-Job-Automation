const assert = require("assert");
const { chromium } = require("playwright");
const { readSearchResultCards, experienceOptionMatches } = require("../naukri/search/search-results");
const { applyToSearchJob } = require("../naukri/search/search-apply");

// Fixtures mirror the live Naukri markup captured on 2026-11-05.
const SEARCH_RESULTS_HTML = `
<div class="srp-jobtuple-wrapper" data-job-id="041126501930">
  <h2><a class="title" href="https://www.naukri.com/job-listings-software-engineer-copeland-pune-3-to-8-years-041126501930">Software Engineer</a></h2>
  <a class=" comp-name mw-25">Copeland</a>
  <span class="expwdth">3-8 Yrs</span><span class="locWdth">Pune</span><span class="job-post-day">1 day ago</span>
</div>
<div class="srp-jobtuple-wrapper" data-job-id="281026032412">
  <h2><a class="title" href="https://www.naukri.com/job-listings-software-engineer-indus-valley-281026032412">Software Engineer</a></h2>
  <a class=" comp-name mw-25">Indus Valley Partners</a>
  <span class="expwdth">2-4 Yrs</span><span class="locWdth">Noida</span>
</div>
<div class="carousel-card">Not a search tuple</div>`;

const EXTERNAL_JOB_HTML = `
<h1>Software Engineer</h1>
<button class="styles_save-job-button__WLm_s" onclick="this.innerText='Saved'; this.className='styles_saved-button__Cw_V_'">Save</button>
<button id="company-site-button" class="company-site-button">Apply on company site</button>`;

const DIRECT_JOB_HTML = `
<h1>Software Engineer</h1>
<button class="styles_save-job-button__WLm_s">Save</button>
<button id="apply-button" class="apply-button" onclick="window.applyClicked = true">Apply</button>`;

async function serve(page, url, html) {
  await page.route(url, route => route.fulfill({ status: 200, contentType: "text/html", body: html }));
}

async function main() {
  assert.strictEqual(experienceOptionMatches("3 years", 3), true);
  assert.strictEqual(experienceOptionMatches("1 year", 1), true);
  assert.strictEqual(experienceOptionMatches("Fresher (less than 1 year)", 0), true);
  assert.strictEqual(experienceOptionMatches("13 years", 3), false);

  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    const page = await browser.newPage();

    await page.setContent(SEARCH_RESULTS_HTML);
    const cards = await readSearchResultCards(page);
    assert.strictEqual(cards.length, 2);
    assert.deepStrictEqual(cards[0], {
      jobId: "041126501930",
      title: "Software Engineer",
      company: "Copeland",
      experience: "3-8 Yrs",
      location: "Pune",
      posted: "1 day ago",
      url: "https://www.naukri.com/job-listings-software-engineer-copeland-pune-3-to-8-years-041126501930"
    });
    assert.strictEqual(cards[1].company, "Indus Valley Partners");

    const options = { dryRun: false, saveExternalJobs: true, navigationTimeoutMs: 10000, routeDetectionTimeoutMs: 1000 };

    // External job: saved for manual apply, as done manually in the recording.
    const externalUrl = "https://www.naukri.com/job-listings-external-1";
    await serve(page, externalUrl, EXTERNAL_JOB_HTML);
    const external = await applyToSearchJob(page, { jobId: "1", title: "Software Engineer", url: externalUrl }, "Software Engineer", options);
    assert.strictEqual(external.status, "SKIPPED_EXTERNAL");
    assert.strictEqual(external.savedForManualApply, true);
    assert.strictEqual(external.keyword, "Software Engineer");
    assert.strictEqual(external.source, "naukri-search");

    // External job with saving disabled.
    const notSaved = await applyToSearchJob(page, { jobId: "1", url: externalUrl }, "kw", { ...options, saveExternalJobs: false });
    assert.strictEqual(notSaved.status, "SKIPPED_EXTERNAL");
    assert.strictEqual(notSaved.savedForManualApply, false);

    // Dry-run never clicks Apply.
    const directUrl = "https://www.naukri.com/job-listings-direct-2";
    await serve(page, directUrl, DIRECT_JOB_HTML);
    const dry = await applyToSearchJob(page, { jobId: "2", url: directUrl }, "kw", { ...options, dryRun: true });
    assert.strictEqual(dry.status, "DRY_RUN");
    assert.strictEqual(await page.evaluate(() => Boolean(window.applyClicked)), false);

    // Dry-run on an external job does not click Save either.
    const dryExternal = await applyToSearchJob(page, { jobId: "1", url: externalUrl }, "kw", { ...options, dryRun: true });
    assert.strictEqual(dryExternal.status, "DRY_RUN");
    assert.strictEqual(await page.locator("button[class*='save-job-button']").innerText(), "Save");

    // Duplicate id="apply-button" (hidden sticky copy first): the visible one is clicked,
    // and a 403 from the apply API + error banner is reported as SKIPPED_DAILY_LIMIT.
    const rejectedUrl = "https://www.naukri.com/job-listings-rejected-4";
    await serve(page, rejectedUrl, `
      <div style="display:none"><button id="apply-button">Apply</button></div>
      <div id="banner"></div>
      <button id="apply-button" onclick="window.visibleClicked = true; fetch('https://www.naukri.com/cloudgateway-workflow/workflow-services/apply-workflow/v1/apply', {method:'POST'}); document.getElementById('banner').innerText = 'There was an error while processing your request, please try again later'">Apply</button>`);
    await page.route("**/apply-workflow/v1/apply", route => route.fulfill({ status: 403, body: "" }));
    const rejected = await applyToSearchJob(page, { jobId: "4", url: rejectedUrl }, "kw", options);
    assert.strictEqual(await page.evaluate(() => Boolean(window.visibleClicked)), true);
    assert.strictEqual(rejected.status, "SKIPPED_DAILY_LIMIT");
    assert.match(rejected.reason, /status 403/);
    assert.match(rejected.reason, /daily apply limit/);

    // Already-applied job is recorded without clicking.
    const appliedUrl = "https://www.naukri.com/job-listings-applied-3";
    await serve(page, appliedUrl, "<h1>Job</h1><p>You have already applied to this job</p>");
    const applied = await applyToSearchJob(page, { jobId: "3", url: appliedUrl }, "kw", options);
    assert.strictEqual(applied.status, "APPLIED");
  } finally {
    await browser.close();
  }
  console.log("naukri-search-page tests passed");
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
