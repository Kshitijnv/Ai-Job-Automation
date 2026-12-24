const assert = require("assert");
const { chromium } = require("playwright");
const {
  DAILY_LIMIT_STATUS,
  DAILY_LIMIT_MESSAGE,
  createApplyLimitTracker,
  detectApplyRejection,
  watchApplyApi,
  printDailyLimitBanner
} = require("../naukri/apply-limit");
const naukriAgent = require("../naukri/naukri-agent");

async function main() {
  assert.strictEqual(DAILY_LIMIT_STATUS, "SKIPPED_DAILY_LIMIT");
  // Not a permanent status: refused jobs are retried on the next day's run.
  assert.strictEqual(naukriAgent.isTerminalHistoryStatus(DAILY_LIMIT_STATUS), false);
  assert.strictEqual(naukriAgent.isJobPermanentlyExcludedByHistory({ jobs: { 1: { status: DAILY_LIMIT_STATUS } } }, "1"), false);

  // Default: stop after 2 refusals in a row; a successful apply resets the streak.
  const tracker = createApplyLimitTracker();
  assert.strictEqual(tracker.record(true), false);
  assert.strictEqual(tracker.record(false), false);
  assert.strictEqual(tracker.record(true), false);
  assert.strictEqual(tracker.record(true), true);
  assert.strictEqual(tracker.limitReached, true);
  assert.strictEqual(tracker.record(false), true, "once reached, the limit stays reached for the run");

  const single = createApplyLimitTracker(1);
  assert.strictEqual(single.record(true), true);
  assert.strictEqual(createApplyLimitTracker("bad").record(true), false, "invalid config falls back to 2");

  const lines = [];
  printDailyLimitBanner(line => lines.push(line));
  assert.ok(lines.includes(DAILY_LIMIT_MESSAGE));
  assert.match(DAILY_LIMIT_MESSAGE, /limit is hit.*try again tomorrow/i);

  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    const page = await browser.newPage();
    await page.route("https://www.naukri.com/job", route => route.fulfill({ status: 200, contentType: "text/html", body: "<div id='b'></div>" }));
    await page.route("**/apply-workflow/v1/apply", route => route.fulfill({ status: 403, body: "" }));
    await page.goto("https://www.naukri.com/job");

    assert.strictEqual(await detectApplyRejection(page, null), "", "normal page is not a rejection");
    assert.strictEqual(await detectApplyRejection(page, 200), "");

    const watch = watchApplyApi(page);
    await page.evaluate(() => fetch("https://www.naukri.com/cloudgateway-workflow/workflow-services/apply-workflow/v1/apply", { method: "POST" }));
    await page.waitForTimeout(300);
    watch.stop();
    assert.strictEqual(watch.seen.status, 403);
    assert.match(await detectApplyRejection(page, watch.seen.status), /status 403/);

    await page.evaluate(() => { document.getElementById("b").innerText = "There was an error while processing your request, please try again later"; });
    assert.match(await detectApplyRejection(page, null), /banner/);
  } finally {
    await browser.close();
  }
  console.log("naukri-apply-limit tests passed");
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
