const assert = require("assert");
const {
  keywordToSlug,
  buildSearchUrl,
  isSearchUrlHonored,
  slugFromSearchUrl,
  parseResultCount,
  totalPagesFromCount
} = require("../naukri/search/search-url");

// Slugs verified against live Naukri canonical URLs.
assert.strictEqual(keywordToSlug("Software Engineer"), "software-engineer");
assert.strictEqual(keywordToSlug(".NET Developer"), "dot-net-developer");
assert.strictEqual(keywordToSlug(".NET Full Stack Developer"), "dot-net-full-stack-developer");
assert.strictEqual(keywordToSlug("C# Developer"), "c-sharp-developer");

// Same URL the recording produced, plus freshness.
assert.strictEqual(
  buildSearchUrl({ keyword: "Software Engineer", experienceYears: 3, freshnessDays: 7 }),
  "https://www.naukri.com/software-engineer-jobs?k=software%20engineer&experience=3&jobAge=7"
);
assert.strictEqual(
  buildSearchUrl({ keyword: "Software Engineer", experienceYears: 3, page: 2 }),
  "https://www.naukri.com/software-engineer-jobs-2?k=software%20engineer&experience=3"
);
assert.strictEqual(
  buildSearchUrl({ keyword: ".NET Developer", experienceYears: null, freshnessDays: 0 }),
  "https://www.naukri.com/dot-net-developer-jobs?k=.net%20developer"
);
assert.strictEqual(
  buildSearchUrl({ keyword: "anything", experienceYears: 0, slug: "canonical-slug", page: 3 }),
  "https://www.naukri.com/canonical-slug-jobs-3?k=anything&experience=0"
);
assert.throws(() => buildSearchUrl({ keyword: "  " }));

// Redirects that drop filters must be detected.
assert.strictEqual(isSearchUrlHonored("https://www.naukri.com/software-engineer-jobs?k=software%20engineer&experience=3", 1), true);
assert.strictEqual(isSearchUrlHonored("https://www.naukri.com/software-engineer-jobs-2?k=software%20engineer&experience=3", 2), true);
assert.strictEqual(isSearchUrlHonored("https://www.naukri.com/dot-net-full-stack-developer-jobs", 1), false);
assert.strictEqual(isSearchUrlHonored("https://www.naukri.com/software-engineer-jobs-in-noida", 1), false);
assert.strictEqual(isSearchUrlHonored("https://www.naukri.com/software-engineer-jobs?k=software%20engineer", 5), false);

assert.strictEqual(slugFromSearchUrl("https://www.naukri.com/dot-net-developer-jobs?k=x"), "dot-net-developer");
assert.strictEqual(slugFromSearchUrl("https://www.naukri.com/dot-net-developer-jobs-4?k=x"), "dot-net-developer");
assert.strictEqual(slugFromSearchUrl("https://www.naukri.com/mnjuser/homepage"), "");

assert.deepStrictEqual(parseResultCount("21 - 40 of 2905\nSoftware Engineer Jobs"), { from: 21, to: 40, total: 2905 });
assert.deepStrictEqual(parseResultCount("1 - 20 of 45,449"), { from: 1, to: 20, total: 45449 });
assert.strictEqual(parseResultCount("no results"), null);
assert.strictEqual(totalPagesFromCount({ total: 81 }), 5);
assert.strictEqual(totalPagesFromCount(null), 0);

console.log("naukri-search-url tests passed");
