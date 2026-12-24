"use strict";

// Per-job apply step for the search workflow. After "Apply" is clicked the flow is
// identical to the recommended-jobs flow, so it reuses the existing Naukri engine
// (route detection, recruiter chatbot, success verification) via its exports.
// naukri-agent.js only runs main() when executed directly, so requiring it is safe.

const naukriAgent = require("../naukri-agent");
const { DAILY_LIMIT_STATUS, watchApplyApi, detectApplyRejection } = require("../apply-limit");

const JOB_PAGE_SELECTORS = {
  externalApply: "#company-site-button",
  directApply: "#apply-button",
  saveButton: "button[class*='save-job-button'], button[class*='saved-button']"
};

const EXTERNAL_LABEL =/apply on company (site|website)|apply on employer site|apply in site|apply externally|continue to company website/i;
const ALREADY_APPLIED_TEXT = /already applied|application sent|applied to this job/i;

function buildJobRecord(job, keyword, status, extra = {}) {
  return {
    jobId: String(job.jobId),
    title: String(job.title || ""),
    company: String(job.company || ""),
    location: String(job.location || ""),
    experience: String(job.experience || ""),
    url: String(job.url || ""),
    keyword: String(keyword || ""),
    source: "naukri-search",
    status,
    processedAt: new Date().toISOString(),
    ...extra
  };
}

async function isVisible(locator) {
  return (await locator.count().catch(() => 0)) > 0 && await locator.first().isVisible().catch(() => false);
}

async function buttonLabel(locator) {
  return ((await locator.innerText().catch(() => "")) || (await locator.getAttribute("aria-label").catch(() => "")) || "").trim();
}

// Mirrors the manual step in the recording: external jobs are saved so they can be
// applied to later from Naukri's "Saved jobs" list.
async function saveJobForLater(jobPage) {
  const saveButton = jobPage.locator(JOB_PAGE_SELECTORS.saveButton).first();
  if (!await isVisible(saveButton)) return { saved: false, reason: "Save button not found." };

  const labelBefore = (await buttonLabel(saveButton)).toLowerCase();
  if (labelBefore === "saved") return { saved: true, alreadySaved: true };

  await saveButton.click({ timeout: 8000 });
  await jobPage.waitForTimeout(1500);
  const labelAfter = (await buttonLabel(jobPage.locator(JOB_PAGE_SELECTORS.saveButton).first())).toLowerCase();
  return labelAfter === "saved"
    ? { saved: true, alreadySaved: false }
    : { saved: false, reason: `Save button label after click was "${labelAfter || "unknown"}".` };
}

async function handleExternalJob(jobPage, job, keyword, options, label) {
  if (options.dryRun) {
    return buildJobRecord(job, keyword, "DRY_RUN", { route: "EXTERNAL", reason: `Dry-run: external job (${label}) would be saved.` });
  }
  const saveResult = options.saveExternalJobs
    ? await saveJobForLater(jobPage).catch(error => ({ saved: false, reason: error.message }))
    : { saved: false, reason: "saveExternalJobs is disabled." };
  return buildJobRecord(job, keyword, "SKIPPED_EXTERNAL", {
    reason: `External application route: ${label}.`,
    savedForManualApply: saveResult.saved,
    saveNote: saveResult.reason || (saveResult.alreadySaved ? "Already saved." : "Saved.")
  });
}

// Job pages render two elements with id="apply-button" (one hidden in a sticky
// header), so only the visible one may be clicked.
async function findDirectApplyButton(jobPage) {
  const direct = jobPage.locator(JOB_PAGE_SELECTORS.directApply).filter({ visible: true }).first();
  if (await direct.count().catch(() => 0)) return direct;
  return naukriAgent.findJobPageApplyButton(jobPage);
}


async function closeExtraTab(route, jobPage) {
  if (route && route.page && route.page !== jobPage && !route.page.isClosed()) {
    await route.page.close().catch(() => {});
  }
}

// finalizeJob writes its outcome into the history object it is given. We hand it an
// isolated, noSave history so the recommended-flow history file is never touched.
async function finalizeThroughChatbot(targetPage, job, keyword, options) {
  const scratchHistory = { jobs: {}, noSave: true };
  const sectionName = `Search: ${keyword}`;
  const result = await naukriAgent.finalizeJob(
    targetPage, job, scratchHistory, sectionName,
    options.applicationConfig, options.profile, false, false, job.url, options.browserConfig
  );
  const noted = scratchHistory.jobs[String(job.jobId)] || {};
  return buildJobRecord(job, keyword, result.status || noted.status || "UNVERIFIED", {
    route: "CHATBOT",
    reason: noted.reason || "",
    chatbotQuestionsAnswered: noted.chatbotQuestionsAnswered,
    question: noted.question,
    ...(Array.isArray(noted.options) && noted.options.length ? { options: noted.options } : {}),
    ...(noted.controlType ? { controlType: noted.controlType } : {}),
    ...(noted.multiSelect ? { multiSelect: true } : {})
  });
}

async function applyToSearchJob(jobPage, job, keyword, options) {
  try {
    await jobPage.goto(job.url, { waitUntil: "domcontentloaded", timeout: options.navigationTimeoutMs });
    await jobPage.locator(`${JOB_PAGE_SELECTORS.directApply}, ${JOB_PAGE_SELECTORS.externalApply}`).first()
      .waitFor({ state: "visible", timeout: 10000 }).catch(() => {});
  } catch (error) {
    return buildJobRecord(job, keyword, "FAILED", { reason: `Navigation failed: ${error.message}` });
  }

  const bodyText = await jobPage.locator("body").innerText().catch(() => "");
  if (ALREADY_APPLIED_TEXT.test(bodyText)) {
    return buildJobRecord(job, keyword, "APPLIED", { reason: "Job page shows it was already applied to." });
  }

  const externalButton = jobPage.locator(JOB_PAGE_SELECTORS.externalApply).first();
  if (await isVisible(externalButton)) {
    return handleExternalJob(jobPage, job, keyword, options, await buttonLabel(externalButton) || "Apply on company site");
  }

  const applyButton = await findDirectApplyButton(jobPage);
  if (!applyButton) {
    return buildJobRecord(job, keyword, "NEEDS_USER_INPUT", { reason: "No Apply button was found on the job page." });
  }
  const applyLabel = await buttonLabel(applyButton);
  if (EXTERNAL_LABEL.test(applyLabel)) {
    return handleExternalJob(jobPage, job, keyword, options, applyLabel);
  }
  if (/^applied$/i.test(applyLabel)) {
    return buildJobRecord(job, keyword, "APPLIED", { reason: "Apply button shows Applied." });
  }

  if (options.dryRun) {
    return buildJobRecord(job, keyword, "DRY_RUN", { route: "DIRECT", reason: "Dry-run: Apply button found, not clicked." });
  }

  const pagesBeforeApply = jobPage.context().pages();
  const applyApi = watchApplyApi(jobPage);
  let route;
  try {
    await applyButton.click({ timeout: 10000 });
    await jobPage.waitForTimeout(2000);
    const earlyRejection = await detectApplyRejection(jobPage, applyApi.seen.status);
    if (earlyRejection) return buildJobRecord(job, keyword, DAILY_LIMIT_STATUS, { reason: earlyRejection });
    route = await naukriAgent.waitForNaukriApplicationRoute(jobPage, pagesBeforeApply, options.routeDetectionTimeoutMs, job.jobId);
  } finally {
    applyApi.stop();
  }

  if (route.type === "APPLIED") {
    await jobPage.waitForTimeout(naukriAgent.getStabilizationDelayMs(options.applicationConfig, options.browserConfig));
    return buildJobRecord(job, keyword, "APPLIED", { route: "DIRECT", reason: "saveApply confirmed the application.", routeUrl: route.url });
  }

  if (route.type === "CHATBOT") {
    const targetPage = route.page && route.page !== jobPage ? route.page : jobPage;
    return finalizeThroughChatbot(targetPage, job, keyword, options);
  }

  if (route.type === "EXTERNAL_ROUTE" || route.type === "EXTERNAL_REDIRECT") {
    await closeExtraTab(route, jobPage);
    if (route.type === "EXTERNAL_REDIRECT" && jobPage.url() !== job.url) {
      await jobPage.goto(job.url, { waitUntil: "domcontentloaded", timeout: options.navigationTimeoutMs }).catch(() => {});
    }
    return handleExternalJob(jobPage, job, keyword, options, route.label || route.url || "external");
  }

  // Last checks before giving up: a confirmation (or a late rejection) may have appeared without a route signal.
  const success = await naukriAgent.verifyNaukriApplicationSuccess(jobPage, job.jobId);
  if (success.verified) {
    return buildJobRecord(job, keyword, "APPLIED", { route: "DIRECT", reason: `Confirmed by ${success.signal}.` });
  }
  const lateRejection = await detectApplyRejection(jobPage, applyApi.seen.status);
  if (lateRejection) return buildJobRecord(job, keyword, DAILY_LIMIT_STATUS, { reason: lateRejection });
  return buildJobRecord(job, keyword, "SKIPPED_UNKNOWN_ROUTE", {
    reason: `Could not determine the application route after Apply (${route.url || jobPage.url()}).`
  });
}

module.exports = {
  JOB_PAGE_SELECTORS,
  applyToSearchJob,
  buildJobRecord,
  saveJobForLater
};
