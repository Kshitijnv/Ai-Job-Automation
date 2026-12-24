"use strict";

// Builds Naukri search-result URLs. Naukri canonicalises the path slug; when the
// slug does not match its canonical form it redirects and silently DROPS the
// query filters (experience, jobAge). The slug rules below keep the canonical form.

const NAUKRI_BASE_URL = "https://www.naukri.com";
const RESULTS_PER_PAGE = 20;

function keywordToSlug(keyword) {
  return String(keyword || "")
    .toLowerCase()
    .replace(/\.net\b/g, " dot net ")
    .replace(/c#/g, " c sharp ")
    .replace(/c\+\+/g, " c plus plus ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

// `slug` lets callers reuse the canonical slug Naukri itself produced
// (learned from the UI-search fallback) instead of our guessed one.
function buildSearchUrl({ keyword, experienceYears, freshnessDays, page = 1, slug: canonicalSlug = "" } = {}) {
  const slug = canonicalSlug || keywordToSlug(keyword);
  if (!slug) throw new Error("Search keyword is empty.");

  const pageSuffix = Number(page) > 1 ? `-${Number(page)}` : "";
  const params = [`k=${encodeURIComponent(String(keyword).trim().toLowerCase())}`];
  if (Number.isFinite(Number(experienceYears)) && experienceYears !== null && experienceYears !== "") {
    params.push(`experience=${Number(experienceYears)}`);
  }
  if (Number(freshnessDays) > 0) {
    params.push(`jobAge=${Number(freshnessDays)}`);
  }
  return `${NAUKRI_BASE_URL}/${slug}-jobs${pageSuffix}?${params.join("&")}`;
}

// A redirect to a canonical/location URL strips the `k` query parameter.
// Missing `k` therefore means our filters were not applied.
function isSearchUrlHonored(finalUrl, expectedPage = 1) {
  try {
    const url = new URL(finalUrl);
    if (!url.searchParams.get("k")) return false;
    const pageMatch = url.pathname.match(/-jobs-(\d+)$/);
    const actualPage = pageMatch ? Number(pageMatch[1]) : 1;
    return actualPage === Number(expectedPage || 1);
  } catch {
    return false;
  }
}

function slugFromSearchUrl(finalUrl) {
  try {
    const match = new URL(finalUrl).pathname.match(/^\/(.+?)-jobs(?:-\d+)?$/);
    return match ? match[1] : "";
  } catch {
    return "";
  }
}

function parseResultCount(text) {
  const match = String(text || "").replace(/,/g, "").match(/(\d+)\s*-\s*(\d+)\s+of\s+(\d+)/i);
  if (!match) return null;
  return { from: Number(match[1]), to: Number(match[2]), total: Number(match[3]) };
}

function totalPagesFromCount(count) {
  if (!count || !count.total) return 0;
  return Math.ceil(count.total / RESULTS_PER_PAGE);
}

module.exports = {
  NAUKRI_BASE_URL,
  RESULTS_PER_PAGE,
  keywordToSlug,
  buildSearchUrl,
  isSearchUrlHonored,
  slugFromSearchUrl,
  parseResultCount,
  totalPagesFromCount
};
