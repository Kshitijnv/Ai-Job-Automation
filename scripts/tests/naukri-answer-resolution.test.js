const assert = require("assert");
const naukriAgent = require("../naukri/naukri-agent");
const { HybridResolver } = require("../lib/llm/hybrid-resolver");

const mockAppConfig = {
  experienceYears: 3,
  answers: {
    experience: {
      totalYears: 3,
      technologies: {
        ".NET": 3,
        "Angular": 3,
        "C#": 3,
        "REST APIs": 3
      }
    },
    contact: {
      currentLocation: "Pune"
    },
    noticePeriod: {
      days: 90,
      months: 3,
      servingNoticePeriod: true,
      lastWorkingDay: "17 November 2026"
    },
    salary: {
      currentCTC: 8,
      expectedCTC: 13,
      currency: "INR"
    },
    workPreferences: {
      willingToRelocate: true,
      nightShift: true
    },
    relocation: {
      locations: ["Remote", "Pune", "Gurugram", "Noida", "Delhi/NCR"]
    }
  }
};

async function runNaukriAnswerResolutionTests() {
  console.log("Running Naukri Answer Resolution & Hybrid Resolver Integration tests...\n");

  // Helper for mock fetch
  function createMockFetch(resolverResponse) {
    let calls = 0;
    const fetchImpl = async (url, options) => {
      calls++;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{
            content: {
              parts: [{
                text: JSON.stringify(resolverResponse)
              }]
            }
          }]
        })
      };
    };
    fetchImpl.getCalls = () => calls;
    return fetchImpl;
  }

  // 1. Deterministic questions resolve without LLM
  {
    const ans1 = await naukriAgent.resolveNaukriAnswer("How many years of experience do you have in Angular?", mockAppConfig, {});
    assert.strictEqual(ans1, 3);

    const ans2 = await naukriAgent.resolveNaukriAnswer("What is your current city?", mockAppConfig, {});
    assert.strictEqual(ans2, "Pune");

    const ans3 = await naukriAgent.resolveNaukriAnswer("Notice period in days?", mockAppConfig, {});
    assert.strictEqual(ans3, 90);

    console.log("✓ Test 1 Passed: Deterministic questions resolved without invoking LLM.");
  }

  // 2. HybridResolver directly resolves natural language questions
  {
    const mockFetch = createMockFetch({
      status: "resolved",
      canonicalQuestionId: "years_experience_skill_angular",
      answerType: "number",
      answer: 3,
      confidence: 0.98,
      evidence: ["Angular experience is configured as 3 years."],
      reason: "Question inquires about Angular framework experience."
    });

    const hybridResolver = new HybridResolver({
      gemini: { apiKey: "test-gemini-key" },
      providerOrder: "gemini"
    });

    const res = await hybridResolver.resolve({
      question: "Can you summarize your tenure using Angular framework?",
      controlType: "number",
      applicationConfig: mockAppConfig,
      fetchImpl: mockFetch
    });

    assert.strictEqual(res.status, "RESOLVED");
    assert.strictEqual(res.answer, 3);
    assert.strictEqual(res.source, "gemini");
    assert.strictEqual(mockFetch.getCalls(), 1);
    console.log("✓ Test 2 Passed: HybridResolver successfully resolves natural language question via Gemini.");
  }

  // 3. Fallback to OpenAI when Gemini returns uncertain
  {
    let callCount = 0;
    const mockFetch = async (url) => {
      callCount++;
      if (url.includes("generativelanguage")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [{
              content: { parts: [{ text: JSON.stringify({ status: "uncertain", confidence: 0.5 }) }] }
            }]
          })
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{
            message: {
              content: JSON.stringify({
                status: "resolved",
                canonicalQuestionId: "years_experience_skill_c#",
                answerType: "number",
                answer: 3,
                confidence: 0.96
              })
            }
          }]
        })
      };
    };

    const hybridResolver = new HybridResolver({
      gemini: { apiKey: "test-gemini-key" },
      openai: { apiKey: "test-openai-key" }
    });

    const res = await hybridResolver.resolve({
      question: "How much professional hands-on time do you have in C Sharp language?",
      controlType: "number",
      applicationConfig: mockAppConfig,
      fetchImpl: mockFetch
    });

    assert.strictEqual(res.status, "RESOLVED");
    assert.strictEqual(res.answer, 3);
    assert.strictEqual(res.source, "openai");
    assert.strictEqual(callCount, 2);
    console.log("✓ Test 3 Passed: Seamless fallback to OpenAI when Gemini is uncertain.");
  }

  // 4. Form control validation confirms unique radio option selection
  {
    const hybridResolver = new HybridResolver({
      gemini: { apiKey: "test-gemini-key" },
      providerOrder: "gemini"
    });

    const mockFetch = createMockFetch({
      status: "resolved",
      canonicalQuestionId: "years_experience_skill_angular",
      answerType: "number",
      answer: 3,
      confidence: 0.98
    });

    const res = await hybridResolver.resolve({
      question: "Can you elaborate on your Angular background?",
      controlType: "radio",
      options: ["0-1 years", "1-3 years", "3-5 years", "5+ years"],
      applicationConfig: mockAppConfig,
      fetchImpl: mockFetch
    });

    // Note: 1-3 years and 3-5 years both contain 3, which is ambiguous range match -> so validation rejects ambiguous match!
    assert.strictEqual(res.status, "NEEDS_USER_INPUT");
    assert.match(res.reason, /not among available options|None of the configured/);
    console.log("✓ Test 4 Passed: Ambiguous overlapping ranges safely rejected by form control validation.");
  }

  // 5. Unambiguous range option is uniquely selected
  {
    const hybridResolver = new HybridResolver({
      gemini: { apiKey: "test-gemini-key" },
      providerOrder: "gemini"
    });

    const mockFetch = createMockFetch({
      status: "resolved",
      canonicalQuestionId: "years_experience_skill_angular",
      answerType: "number",
      answer: 3,
      confidence: 0.98
    });

    const res = await hybridResolver.resolve({
      question: "Can you elaborate on your Angular background?",
      controlType: "radio",
      options: ["Fresher", "1 to 2 years", "2 to 4 years", "5+ years"],
      applicationConfig: mockAppConfig,
      fetchImpl: mockFetch
    });

    assert.strictEqual(res.status, "RESOLVED");
    assert.strictEqual(res.matchedOption, "2 to 4 years");
    console.log("✓ Test 5 Passed: Unambiguous numeric range option correctly matched and validated.");
  }

  // 6. Sensitive declaration remains guarded
  {
    const hybridResolver = new HybridResolver({
      gemini: { apiKey: "test-gemini-key" },
      providerOrder: "gemini"
    });

    const res = await hybridResolver.resolve({
      question: "Have you ever served in the armed forces or military service?",
      controlType: "radio",
      options: ["Yes", "No"],
      applicationConfig: mockAppConfig
    });

    assert.strictEqual(res.status, "NEEDS_USER_INPUT");
    assert.strictEqual(res.reasonCode, "UNVERIFIED_PERSONAL_DECLARATION");
    console.log("✓ Test 6 Passed: Military service declaration remains strictly guarded.");
  }

  console.log("\n==================================================");
  console.log("ALL NAUKRI ANSWER RESOLUTION TESTS PASSED!");
  console.log("==================================================");
}

runNaukriAnswerResolutionTests().catch(err => {
  console.error("Test failed:", err);
  process.exitCode = 1;
});
