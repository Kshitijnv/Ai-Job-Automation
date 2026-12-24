"use strict";

// Naukri "Search & Apply" workflow.
// Searches Naukri for each keyword in config/naukri-search.json and applies to the
// results. Runs independently of naukri-agent.js (the Recommended-jobs workflow):
// it has its own config, its own history file and its own batch job.
//
// Usage:
//   node scripts/naukri/naukri-search-agent.js [--dry-run] [--limit N] [--keyword "Software Engineer"]

const fs = require("fs");
const path = require("path");
const { loadBrowserConfig, launchEdge } = require("../lib/browser");
const naukriAgent = require("./naukri-agent");
const questionResolver = require("../lib/llm/question-resolver");
const { buildSearchUrl, totalPagesFromCount } = require("./search/search-url");
const { openSearchPage, readSearchResultCards } = require("./search/search-results");
const { filterCandidates } = require("./search/search-filters");
const { applyToSearchJob } = require("./search/search-apply");
const { installAnswerOverrides } = require("./search/answer-overrides");
const { DAILY_LIMIT_STATUS, createApplyLimitTracker, printDailyLimitBanner } = require("./apply-limit");

const ROOT = path.resolve(__dirname, "..", "..");
const OUTPUT = path.join(ROOT, "output");
const SEARCH_CONFIG_FILE = path.join(ROOT, "config", "naukri-search.json");
const APPLICATION_CONFIG_FILE = path.join(ROOT, "config", "application.json");
const PROFILE_FILE = path.join(ROOT, "config", "profile.json");
const SEARCH_HISTORY_FILE = path.join(OUTPUT, "naukri_search_history.json");
const RECOMMENDED_HISTORY_FILE = path.join(OUTPUT, "naukri_application_history.json");

// Live runs: "limit" = jobs to APPLY; at most PROCESS_CAP_MULTIPLIER x limit jobs are opened.
// Dry runs: "limit" = jobs processed (nothing is ever applied in a dry run).
const PROCESS_CAP_MULTIPLIER = 3;
const STATUS_KEYS = ["APPLIED", "SKIPPED_EXTERNAL", "NEEDS_USER_INPUT", "FAILED", "UNVERIFIED", "SKIPPED_UNKNOWN_ROUTE", DAILY_LIMIT_STATUS, "DRY_RUN"];

function readJson(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return fallback;
    throw new Error(`Could not read ${path.relative(ROOT, filePath)}: ${error.message}`);
  }
}

function loadHistory(filePath) {
  const history = readJson(filePath, { jobs: {} });
  return { jobs: history && typeof history.jobs === "object" && history.jobs ? history.jobs : {} };
}

// Atomic write (temp file + rename) so an interrupted run never corrupts history.
function saveSearchHistory(history) {
  fs.mkdirSync(OUTPUT, { recursive: true });
  const tempPath = `${SEARCH_HISTORY_FILE}.tmp`;
  const payload = { generatedAt: new Date().toISOString(), jobs: history.jobs };
  fs.writeFileSync(tempPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  fs.renameSync(tempPath, SEARCH_HISTORY_FILE);
}

function readArg(name) {
  const args = process.argv.slice(2);
  const prefix = `--${name}=`;
  const inline = args.find(arg => arg.startsWith(prefix));
  if (inline) return inline.slice(prefix.length);
  const index = args.indexOf(`--${name}`);
  if (index >= 0 && args[index + 1] && !args[index + 1].startsWith("--")) return args[index + 1];
  return undefined;
}

function hasFlag(name) {
  return process.argv.slice(2).includes(`--${name}`);
}

function loadSearchConfig() {
  const config = readJson(SEARCH_CONFIG_FILE, null);
  if (!config) throw new Error("config/naukri-search.json is missing.");

  const keywordOverride = readArg("keyword");
  const keywords = keywordOverride ? [keywordOverride] : (config.keywords || []);
  const cleanKeywords = keywords.map(keyword => String(keyword || "").trim()).filter(Boolean);
  if (cleanKeywords.length === 0) throw new Error('config/naukri-search.json must list at least one entry in "keywords".');

  const limitOverride = Number(readArg("limit"));
  return {
    keywords: cleanKeywords,
    experienceYears: config.experienceYears,
    freshnessDays: Number(config.freshnessDays) || 0,
    maxPagesPerKeyword: Math.max(1, Number(config.maxPagesPerKeyword) || 1),
    limit: Number.isFinite(limitOverride) && limitOverride > 0 ? limitOverride : (Number(config.limit) || 25),
    filters: {
      locationIncludes: config.locationIncludes || [],
      titleExcludeKeywords: config.titleExcludeKeywords || [],
      companyExcludeKeywords: config.companyExcludeKeywords || []
    },
    saveExternalJobs: config.saveExternalJobs !== false,
    routeDetectionTimeoutMs: Number(config.routeDetectionTimeoutMs) || 10000,
    delayBetweenJobsMs: Number(config.delayBetweenJobsMs) || 2000,
    stopAfterApplyRejections: config.stopAfterApplyRejections,
    dryRun: hasFlag("dry-run")
  };
}

function createStats() {
  const counts = Object.fromEntries(STATUS_KEYS.map(key => [key, 0]));
  return { keywords: {}, total: { found: 0, considered: 0, ...counts }, excluded: {} };
}

function recordOutcome(stats, keyword, status) {
  stats.keywords[keyword] = stats.keywords[keyword] || { found: 0, considered: 0 };
  stats.keywords[keyword][status] = (stats.keywords[keyword][status] || 0) + 1;
  stats.total[status] = (stats.total[status] || 0) + 1;
}

function formatSummary(stats, searchConfig) {
  const lines = [
    "Naukri Search & Apply Summary",
    "-----------------------------",
    `Mode: ${searchConfig.dryRun ? "DRY-RUN (nothing submitted)" : "LIVE"}`,
    `Jobs found in search: ${stats.total.found}`,
    `Jobs processed: ${stats.total.considered}`,
    `Applied: ${stats.total.APPLIED}`,
    `External (saved for manual apply): ${stats.total.SKIPPED_EXTERNAL}`,
    `Needs user input: ${stats.total.NEEDS_USER_INPUT}`,
    `Failed: ${stats.total.FAILED}`,
    `Unverified: ${stats.total.UNVERIFIED}`,
    `Unknown route: ${stats.total.SKIPPED_UNKNOWN_ROUTE}`,
    `Refused by Naukri (daily limit): ${stats.total[DAILY_LIMIT_STATUS]}`
  ];
  if (stats.stoppedReason) lines.push(`STOPPED EARLY: ${stats.stoppedReason}`);
  if (searchConfig.dryRun) lines.push(`Dry-run checks: ${stats.total.DRY_RUN}`);
  const excludedText = Object.entries(stats.excluded).map(([reason, count]) => `${reason}=${count}`).join(", ");
  lines.push(`Excluded before opening: ${excludedText || "none"}`);
  lines.push("", "Per keyword:");
  for (const [keyword, data] of Object.entries(stats.keywords)) {
    const outcome = STATUS_KEYS.filter(key => data[key]).map(key => `${key}=${data[key]}`).join(", ");
    lines.push(`  ${keyword}: found ${data.found}, processed ${data.considered}${outcome ? ` (${outcome})` : ""}`);
  }
  lines.push("", `History: ${path.relative(ROOT, SEARCH_HISTORY_FILE)}`);
  return lines.join("\n");
}

function isProfileLockError(error) {
  return /user data directory is already in use|ProcessSingleton|profile.*in use|Target page, context or browser has been closed/i.test(String(error && error.message));
}

async function collectKeywordCandidates(page, keyword, searchConfig, histories, seenJobIds, stats, navigationTimeoutMs, remaining) {
  const candidates = [];
  let slug = "";
  let totalPages = searchConfig.maxPagesPerKeyword;
  stats.keywords[keyword] = stats.keywords[keyword] || { found: 0, considered: 0 };

  for (let pageNumber = 1; pageNumber <= Math.min(searchConfig.maxPagesPerKeyword, totalPages); pageNumber += 1) {
    if (candidates.length >= remaining) break;
    const params = {
      keyword,
      experienceYears: searchConfig.experienceYears,
      freshnessDays: searchConfig.freshnessDays,
      page: pageNumber,
      slug
    };
    const opened = await openSearchPage(page, params, navigationTimeoutMs);
    if (!opened.ok) {
      console.log(`[Search] "${keyword}" page ${pageNumber}: ${opened.reason}`);
      break;
    }
    slug = opened.slug;
    if (opened.count) totalPages = Math.max(1, totalPagesFromCount(opened.count));

    const cards = await readSearchResultCards(page);
    stats.keywords[keyword].found += cards.length;
    stats.total.found += cards.length;
    const { candidates: fresh, excluded } = filterCandidates(cards, searchConfig.filters, histories, seenJobIds);
    for (const [reason, count] of Object.entries(excluded)) stats.excluded[reason] = (stats.excluded[reason] || 0) + count;

    const totalText = opened.count ? ` of ${opened.count.total} total` : "";
    console.log(`[Search] "${keyword}" page ${pageNumber}: ${cards.length} jobs${totalText}, ${fresh.length} new candidates.`);
    candidates.push(...fresh);
    if (cards.length === 0) break;
  }
  return candidates.slice(0, remaining);
}

async function main() {
  const searchConfig = loadSearchConfig();
  const applicationConfig = readJson(APPLICATION_CONFIG_FILE, {});
  const profile = readJson(PROFILE_FILE, {});
  const browserConfig = loadBrowserConfig();
  const navigationTimeoutMs = browserConfig.navigationTimeoutMs || 45000;
  const searchHistory = loadHistory(SEARCH_HISTORY_FILE);
  // Read-only: used to skip jobs the Recommended workflow already applied to.
  const recommendedHistory = loadHistory(RECOMMENDED_HISTORY_FILE);
  const histories = [searchHistory, recommendedHistory];
  questionResolver.loadUserContextOnce();
  // Process-local: adds employer/designation/name answers and the CTC lakh-vs-rupee rule.
  installAnswerOverrides();

  console.log("Naukri Search & Apply Automation");
  console.log(`Keywords: ${searchConfig.keywords.join(" | ")}`);
  console.log(`Experience: ${searchConfig.experienceYears ?? "any"} yrs | Freshness: ${searchConfig.freshnessDays || "any"} days | Limit: ${searchConfig.limit}`);
  console.log(`Dry-run: ${searchConfig.dryRun ? "YES" : "NO"}`);
  const limitCountsApplied = !searchConfig.dryRun;
  const processCap = limitCountsApplied ? searchConfig.limit * PROCESS_CAP_MULTIPLIER : searchConfig.limit;
  console.log(limitCountsApplied
    ? `Limit counts applied jobs: stop at ${searchConfig.limit} applied or ${processCap} processed.`
    : `Limit counts processed jobs (dry run): ${searchConfig.limit}.`);
  const limitReached = () => limitCountsApplied
    ? stats.total.APPLIED >= searchConfig.limit || stats.total.considered >= processCap
    : stats.total.considered >= searchConfig.limit;
  console.log(`Example search URL: ${buildSearchUrl({ keyword: searchConfig.keywords[0], experienceYears: searchConfig.experienceYears, freshnessDays: searchConfig.freshnessDays })}`);

  const stats = createStats();
  let browserContext;
  let tabManager;
  try {
    try {
      browserContext = await launchEdge(browserConfig);
    } catch (error) {
      if (isProfileLockError(error)) {
        throw new Error("The Edge automation profile is already in use. Close Edge and any other automation batch job (e.g. apply-naukri-jobs.bat), then retry.");
      }
      throw error;
    }

    tabManager = new naukriAgent.NaukriTabManager(browserContext, browserContext.pages());
    const searchPage = await browserContext.newPage();
    tabManager.setMainPage(searchPage);

    await searchPage.goto(`${buildSearchUrl({ keyword: searchConfig.keywords[0] })}`, { waitUntil: "domcontentloaded", timeout: navigationTimeoutMs });
    await naukriAgent.verifyNaukriPage(searchPage, "Naukri search");

    const seenJobIds = new Set();
    const applyOptions = {
      dryRun: searchConfig.dryRun,
      saveExternalJobs: searchConfig.saveExternalJobs,
      routeDetectionTimeoutMs: searchConfig.routeDetectionTimeoutMs,
      navigationTimeoutMs,
      applicationConfig,
      profile,
      browserConfig
    };

    // Consecutive refusals mean Naukri stopped accepting applications (daily limit);
    // continuing would only open more jobs without any chance of applying.
    const applyLimitTracker = createApplyLimitTracker(searchConfig.stopAfterApplyRejections);
    for (const keyword of searchConfig.keywords) {
      if (stats.stoppedReason) break;
      if (limitReached()) break;
      // Collect enough candidates to reach the target even if many need input.
      const remaining = processCap - stats.total.considered;
      if (remaining <= 0) break;
      console.log(`\n=== Keyword: ${keyword} ===`);

      const candidates = await collectKeywordCandidates(searchPage, keyword, searchConfig, histories, seenJobIds, stats, navigationTimeoutMs, remaining);
      for (const [index, job] of candidates.entries()) {
        if (stats.stoppedReason) break;
        if (limitReached()) break;
        console.log(`\n[Job ${index + 1}/${candidates.length}] ${job.title} | ${job.company} | ${job.location} | ${job.jobId}`);
        const jobPage = await tabManager.getOrCreateJobPage();
        let record;
        try {
          record = await applyToSearchJob(jobPage, job, keyword, applyOptions);
        } catch (error) {
          record = { ...job, keyword, source: "naukri-search", status: "FAILED", reason: error.message, processedAt: new Date().toISOString() };
        }
        console.log(`  -> ${record.status}${record.reason ? `: ${record.reason}` : ""}`);

        stats.total.considered += 1;
        stats.keywords[keyword].considered += 1;
        recordOutcome(stats, keyword, record.status);
        // Only real Apply clicks count: external/dry-run outcomes neither add to nor reset the streak.
        if (record.status === DAILY_LIMIT_STATUS) applyLimitTracker.record(true);
        else if (["APPLIED", "NEEDS_USER_INPUT", "FAILED", "UNVERIFIED", "SKIPPED_UNKNOWN_ROUTE"].includes(record.status)) applyLimitTracker.record(false);
        if (applyLimitTracker.limitReached) {
          stats.stoppedReason = `Naukri refused ${applyLimitTracker.consecutive} applications in a row.`;
        }
        if (record.status !== "DRY_RUN") {
          searchHistory.jobs[record.jobId] = record;
          saveSearchHistory(searchHistory);
        }
        await tabManager.cleanupPopups().catch(() => {});
        await jobPage.waitForTimeout(searchConfig.delayBetweenJobsMs);
      }
    }

    if (limitCountsApplied && stats.total.APPLIED < searchConfig.limit && stats.total.considered >= processCap) {
      console.log(`\nSafety cap reached: ${stats.total.considered} jobs processed, ${stats.total.APPLIED}/${searchConfig.limit} applied.`);
    }
    console.log(`\n${formatSummary(stats, searchConfig)}`);
    console.log(`\n${tabManager.formatTabSummary()}`);
    if (stats.stoppedReason) printDailyLimitBanner();
  } finally {
    if (tabManager) {
      tabManager.detachListener();
      await tabManager.cleanupPopups().catch(() => {});
    }
    if (browserContext) await browserContext.close().catch(() => {});
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error(error.stack || error.message);
    process.exitCode = 1;
  });
}

module.exports = { loadSearchConfig, formatSummary, createStats, recordOutcome, main };
