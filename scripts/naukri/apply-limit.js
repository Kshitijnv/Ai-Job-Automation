"use strict";

// Detects Naukri's daily apply limit. Shared by naukri-agent.js (Recommended jobs)
// and naukri-search-agent.js (Search & Apply).
//
// Naukri does not publish a fixed limit and the count includes manual applies, so
// the limit cannot be hard-coded. When it is reached, clicking Apply makes the apply
// API (/apply-workflow/v1/apply) return HTTP 4xx (observed: 403) and the job page shows
// "There was an error while processing your request, please try again later".
// One refusal can be job-specific, so the run stops only after several in a row.

const APPLY_API = /\/apply-workflow\/v\d+\/apply\b/;
const APPLY_ERROR_BANNER = /there was an error while processing your request/i;
const DEFAULT_STOP_AFTER_REJECTIONS = 2;
const DAILY_LIMIT_STATUS = "SKIPPED_DAILY_LIMIT";
const DAILY_LIMIT_MESSAGE = "Naukri daily apply limit is hit. Please try again tomorrow.";

// Start before clicking Apply; records the status code of the apply API call.
function watchApplyApi(page) {
  const seen = { status: null };
  const listener = response => {
    if (APPLY_API.test(response.url())) seen.status = response.status();
  };
  page.on("response", listener);
  return { seen, stop: () => page.off("response", listener) };
}

// Returns a human-readable reason when Naukri refused the application, otherwise "".
async function detectApplyRejection(page, apiStatus) {
  const bannerShown = APPLY_ERROR_BANNER.test(await page.locator("body").innerText().catch(() => ""));
  if ((apiStatus && apiStatus >= 400) || bannerShown) {
    const details = [`apply API status ${apiStatus || "n/a"}`];
    if (bannerShown) details.push('banner "There was an error while processing your request"');
    return `Naukri refused the application (${details.join(", ")}). This usually means the daily apply limit is reached.`;
  }
  return "";
}

// Counts consecutive refusals; any accepted/other outcome resets the streak.
function createApplyLimitTracker(stopAfter = DEFAULT_STOP_AFTER_REJECTIONS) {
  const threshold = Math.max(1, Number(stopAfter) || DEFAULT_STOP_AFTER_REJECTIONS);
  let consecutive = 0;
  let limitReached = false;
  return {
    record(rejected) {
      consecutive = rejected ? consecutive + 1 : 0;
      if (consecutive >= threshold) limitReached = true;
      return limitReached;
    },
    get limitReached() { return limitReached; },
    get consecutive() { return consecutive; }
  };
}

function printDailyLimitBanner(log = console.log) {
  log("");
  log("==================================================");
  log(DAILY_LIMIT_MESSAGE);
  log("==================================================");
}

module.exports = {
  APPLY_API,
  DAILY_LIMIT_STATUS,
  DAILY_LIMIT_MESSAGE,
  DEFAULT_STOP_AFTER_REJECTIONS,
  watchApplyApi,
  detectApplyRejection,
  createApplyLimitTracker,
  printDailyLimitBanner
};
