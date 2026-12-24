const assert = require("assert");
const { formatIndianRupees, resolveOverride, installAnswerOverrides } = require("../naukri/search/answer-overrides");

const config = {
  answers: {
    employment: { currentEmployer: "T-Systems ICT India Pvt Ltd", currentDesignation: "Associate Consultant" },
    personal: { firstName: "Kshitij", lastName: "Varshney" },
    salary: { currentCTC: 8, expectedCTC: 12.5 }
  }
};
const answerOf = question => resolveOverride(question, config)?.answer;

assert.strictEqual(formatIndianRupees(800000), "8,00,000");
assert.strictEqual(formatIndianRupees(1250000), "12,50,000");
assert.strictEqual(formatIndianRupees(10000000), "1,00,00,000");
assert.strictEqual(formatIndianRupees(950), "950");

// Questions exactly as they appeared in the recorded chatbot.
assert.strictEqual(answerOf("Current Employer"), "T-Systems ICT India Pvt Ltd");
assert.strictEqual(answerOf("Current Designation"), "Associate Consultant");
assert.strictEqual(answerOf("Last Name"), "Varshney");
assert.strictEqual(answerOf("Current CTC"), "8,00,000");
assert.strictEqual(answerOf("Expected CTC"), "12,50,000");

// Lakh wording -> plain lakh number.
assert.strictEqual(answerOf("Current CTC (in lacs)"), 8);
assert.strictEqual(answerOf("Expected CTC in Lakhs"), 12.5);
assert.strictEqual(answerOf("What is your expected salary (LPA)?"), 12.5);
assert.strictEqual(answerOf("Current CTC in lakh per annum"), 8);
assert.strictEqual(answerOf("Present salary"), "8,00,000");

// Variants that should still match.
assert.strictEqual(answerOf("What is your current company?"), "T-Systems ICT India Pvt Ltd");
assert.strictEqual(answerOf("Surname"), "Varshney");
assert.strictEqual(answerOf("First Name"), "Kshitij");

// Must NOT be overridden (left to the existing resolver).
assert.strictEqual(resolveOverride("Are you okay with a CTC of 10 LPA?", config), null);
assert.strictEqual(resolveOverride("Previous employer", config), null);
assert.strictEqual(resolveOverride("Last CTC drawn", config), null);
assert.strictEqual(resolveOverride("Notice period", config), null);
assert.strictEqual(resolveOverride("Highest Education Qualification", config), null);
assert.strictEqual(resolveOverride("Current Employer", { answers: {} }), null, "missing config values fall through");

// The override is installed into the shared resolver object used by naukri-agent.js.
(async () => {
  const semanticResolver = require("../lib/semantic-resolver");
  installAnswerOverrides();
  const viaResolver = await semanticResolver.resolveSemanticAnswer("Current CTC", { applicationConfig: config });
  assert.strictEqual(viaResolver.answer, "8,00,000");
  const fallthrough = await semanticResolver.resolveSemanticAnswer("Notice period", { applicationConfig: config });
  assert.notStrictEqual(fallthrough?.resolver, "naukri-search-overrides");
  console.log("naukri-search-answers tests passed");
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
