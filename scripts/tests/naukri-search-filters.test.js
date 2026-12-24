const assert = require("assert");
const { filterCandidates, isAlreadyHandled, exclusionReason } = require("../naukri/search/search-filters");

const searchHistory = { jobs: { "100": { status: "APPLIED" }, "101": { status: "NEEDS_USER_INPUT" } } };
const recommendedHistory = { jobs: { "200": { status: "SKIPPED_EXTERNAL" }, "201": { status: "SKIPPED_UNKNOWN_ROUTE" } } };
const histories = [searchHistory, recommendedHistory];

// Only terminal statuses block a retry, in either history.
assert.strictEqual(isAlreadyHandled("100", histories), true);
assert.strictEqual(isAlreadyHandled("200", histories), true);
assert.strictEqual(isAlreadyHandled("101", histories), false);
assert.strictEqual(isAlreadyHandled("201", histories), false);
assert.strictEqual(isAlreadyHandled("999", histories), false);

const filters = {
  titleExcludeKeywords: ["intern", "Manager"],
  companyExcludeKeywords: ["Blocked Co"],
  locationIncludes: ["noida", "Gurugram"]
};
const job = (jobId, extra = {}) => ({ jobId, title: "Software Engineer", company: "Good Co", location: "Noida", ...extra });

assert.strictEqual(exclusionReason(job("100"), filters, histories), "already-in-history");
assert.strictEqual(exclusionReason(job("1", { title: "Software Engineer Intern" }), filters, histories), "title-excluded");
assert.strictEqual(exclusionReason(job("2", { title: "Manager, Software Engineer" }), filters, histories), "title-excluded");
assert.strictEqual(exclusionReason(job("3", { company: "blocked co pvt ltd" }), filters, histories), "company-excluded");
assert.strictEqual(exclusionReason(job("4", { location: "Pune" }), filters, histories), "location-not-matched");
assert.strictEqual(exclusionReason(job("5", { location: "Hybrid - Noida, Gurugram, Delhi / NCR" }), filters, histories), "");
assert.strictEqual(exclusionReason({ title: "x" }, filters, histories), "missing-job-id");
assert.strictEqual(exclusionReason(job("6", { location: "Pune" }), {}, histories), "", "empty filters accept any location");

const seen = new Set();
const first = filterCandidates([job("10"), job("11"), job("10"), job("100"), job("12", { location: "Pune" })], filters, histories, seen);
assert.deepStrictEqual(first.candidates.map(item => item.jobId), ["10", "11"]);
assert.deepStrictEqual(first.excluded, { "duplicate-in-run": 1, "already-in-history": 1, "location-not-matched": 1 });

// The same job surfacing under a second keyword is not processed twice.
const second = filterCandidates([job("11"), job("13")], filters, histories, seen);
assert.deepStrictEqual(second.candidates.map(item => item.jobId), ["13"]);

console.log("naukri-search-filters tests passed");
