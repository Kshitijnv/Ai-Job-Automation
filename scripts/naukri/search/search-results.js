"use strict";

// Opens Naukri search-result pages and reads the job cards on them.
// Selectors verified against live naukri.com on 2026-11-05.

const {
  NAUKRI_BASE_URL,
  buildSearchUrl,
  isSearchUrlHonored,
  slugFromSearchUrl,
  parseResultCount
} = require("./search-url");

const SELECTORS = {
  card: ".srp-jobtuple-wrapper[data-job-id]",
  cardTitle: "a.title",
  cardCompany: "a.comp-name",
  cardExperience: ".expwdth",
  cardLocation: ".locWdth",
  cardPosted: ".job-post-day",
  searchExpand: "button.nI-gNb-sb__expand",
  keywordInput: "input[placeholder*='keyword' i]",
  experienceDropdown: "#experienceDD",
  experienceOptions: "ul.dropdown li",
  searchSubmit: "button.nI-gNb-sb__icon-wrapper"
};

async function waitForResults(page, timeoutMs = 15000) {
  await page.locator(SELECTORS.card).first().waitFor({ state: "visible", timeout: timeoutMs }).catch(() => {});
  await page.waitForTimeout(800);
}

async function readResultCount(page) {
  const bodyText = await page.locator("body").innerText().catch(() => "");
  return parseResultCount(bodyText);
}

async function readSearchResultCards(page) {
  return page.locator(SELECTORS.card).evaluateAll((cards, sel) => cards.map(card => {
    const text = selector => (card.querySelector(selector)?.innerText || "").replace(/\s+/g, " ").trim();
    const titleLink = card.querySelector(sel.cardTitle);
    return {
      jobId: String(card.getAttribute("data-job-id") || "").trim(),
      title: text(sel.cardTitle),
      company: text(sel.cardCompany),
      experience: text(sel.cardExperience),
      location: text(sel.cardLocation),
      posted: text(sel.cardPosted),
      url: titleLink ? titleLink.href : ""
    };
  }), SELECTORS);
}

function experienceOptionMatches(optionText, years) {
  const label = String(optionText || "").toLowerCase().trim();
  if (Number(years) === 0) return label.startsWith("fresher");
  return label === `${Number(years)} year` || label === `${Number(years)} years`;
}

// Fallback that reproduces the recorded workflow: type keyword, pick experience,
// click Search. Used only when Naukri rejects our direct search URL.
async function searchThroughUi(page, { keyword, experienceYears }, navigationTimeoutMs) {
  await page.goto(`${NAUKRI_BASE_URL}/mnjuser/homepage`, { waitUntil: "domcontentloaded", timeout: navigationTimeoutMs });
  await page.locator(SELECTORS.searchExpand).first().click({ timeout: 10000 });
  await page.locator(SELECTORS.keywordInput).first().fill(String(keyword));
  await page.keyboard.press("Escape").catch(() => {});

  if (experienceYears !== null && experienceYears !== undefined && experienceYears !== "" && Number.isFinite(Number(experienceYears))) {
    await page.locator(SELECTORS.experienceDropdown).first().click({ timeout: 8000 });
    const options = page.locator(SELECTORS.experienceOptions);
    const count = await options.count();
    for (let index = 0; index < count; index += 1) {
      const option = options.nth(index);
      const label = (await option.getAttribute("title").catch(() => "")) || (await option.innerText().catch(() => ""));
      if (experienceOptionMatches(label, experienceYears) && await option.isVisible().catch(() => false)) {
        await option.click({ timeout: 5000 });
        break;
      }
    }
  }

  await page.locator(SELECTORS.searchSubmit).first().click({ timeout: 8000 });
  await page.waitForURL(url => /-jobs/.test(String(url)), { timeout: navigationTimeoutMs }).catch(() => {});
  return slugFromSearchUrl(page.url());
}

async function gotoSearchUrl(page, params, navigationTimeoutMs) {
  const url = buildSearchUrl(params);
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: navigationTimeoutMs });
  await waitForResults(page);
  return isSearchUrlHonored(page.url(), params.page);
}

// Returns { ok, slug, count, reason }. The canonical slug is returned so the
// caller can paginate with it once the UI fallback has discovered it.
async function openSearchPage(page, params, navigationTimeoutMs = 45000) {
  if (await gotoSearchUrl(page, params, navigationTimeoutMs)) {
    return { ok: true, slug: params.slug || slugFromSearchUrl(page.url()), count: await readResultCount(page) };
  }

  // Naukri redirects past the last page back to page 1; that is "no more pages", not an error.
  if (Number(params.page) > 1) {
    return { ok: false, reason: `Page ${params.page} is not available (redirected to ${page.url()}).` };
  }

  console.log(`[Search] Direct URL rejected for "${params.keyword}" (landed on ${page.url()}). Falling back to UI search.`);
  const canonicalSlug = await searchThroughUi(page, params, navigationTimeoutMs).catch(error => {
    console.log(`[Search] UI search failed: ${error.message}`);
    return "";
  });
  if (!canonicalSlug) return { ok: false, reason: "UI search did not reach a results page." };

  // Re-open with the canonical slug so freshness (jobAge) is also applied.
  const retryParams = { ...params, slug: canonicalSlug };
  if (await gotoSearchUrl(page, retryParams, navigationTimeoutMs)) {
    return { ok: true, slug: canonicalSlug, count: await readResultCount(page) };
  }
  return { ok: false, reason: `Search filters were not honored even with canonical slug "${canonicalSlug}".` };
}

module.exports = {
  SELECTORS,
  experienceOptionMatches,
  openSearchPage,
  readSearchResultCards,
  readResultCount,
  searchThroughUi
};
