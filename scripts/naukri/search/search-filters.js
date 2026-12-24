"use strict";

// Pure candidate filtering for search results (no browser access, unit-testable).

const PERMANENT_STATUSES = new Set(["APPLIED", "SKIPPED_EXTERNAL"]);

function normalizeText(value) {
  return String(value || "").toLowerCase().replace(/\s+/g, " ").trim();
}

function includesAny(text, keywords = []) {
  const haystack = normalizeText(text);
  return keywords.some(keyword => {
    const needle = normalizeText(keyword);
    return needle && haystack.includes(needle);
  });
}

// A job already applied to (or already saved as external) in EITHER the search
// history or the recommended-flow history must not be processed again.
function isAlreadyHandled(jobId, histories = []) {
  return histories.some(history => {
    const entry = history && history.jobs ? history.jobs[jobId] : null;
    return Boolean(entry && PERMANENT_STATUSES.has(String(entry.status || "").toUpperCase()));
  });
}

function exclusionReason(job, filters = {}, histories = [], seenJobIds = new Set()) {
  if (!job || !job.jobId) return "missing-job-id";
  if (seenJobIds.has(job.jobId)) return "duplicate-in-run";
  if (isAlreadyHandled(job.jobId, histories)) return "already-in-history";
  if (includesAny(job.title, filters.titleExcludeKeywords)) return "title-excluded";
  if (includesAny(job.company, filters.companyExcludeKeywords)) return "company-excluded";
  const locations = filters.locationIncludes || [];
  if (locations.length > 0 && !includesAny(job.location, locations)) return "location-not-matched";
  return "";
}

function filterCandidates(jobs = [], filters = {}, histories = [], seenJobIds = new Set()) {
  const candidates = [];
  const excluded = {};
  for (const job of jobs) {
    const reason = exclusionReason(job, filters, histories, seenJobIds);
    if (reason) {
      excluded[reason] = (excluded[reason] || 0) + 1;
      continue;
    }
    seenJobIds.add(job.jobId);
    candidates.push(job);
  }
  return { candidates, excluded };
}

module.exports = {
  PERMANENT_STATUSES,
  includesAny,
  isAlreadyHandled,
  exclusionReason,
  filterCandidates
};
