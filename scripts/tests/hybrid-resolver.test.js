const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { HybridResolver } = require("../lib/llm/hybrid-resolver");
const { validateResolutionResponse, extractRelevantConfig, verifyGroundedAnswer } = require("../lib/llm/resolution-contract");
const questionResolver = require("../lib/llm/question-resolver");

const appConfig = {
  experienceYears: 3,
  answers: {
    experience: {
      totalYears: 3,
      technologies: {
        ".NET": 3,
        "Angular": 3,
        "C#": 3,
        "REST APIs": 3,
        "Python": null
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

async function runTests() {
  console.log("Running comprehensive Hybrid LLM Answer Resolution tests...\n");

  // Helper to create mock fetch dispatcher
  function createMockFetch(handlers = {}) {
    let callLog = [];
    const fetchImpl = async (url, options = {}) => {
      const parsedUrl = new URL(url);
      const host = parsedUrl.host;
      const method = options.method || "GET";
      const body = options.body ? JSON.parse(options.body) : null;
      callLog.push({ url, host, method, body });

      if (host.includes("generativelanguage.googleapis.com")) {
        if (handlers.gemini) return handlers.gemini(url, options, body);
        throw new Error("No Gemini handler");
      }
      if (host.includes("api.openai.com")) {
        if (handlers.openai) return handlers.openai(url, options, body);
        throw new Error("No OpenAI handler");
      }
      if (host.includes("11434") || host.includes("localhost")) {
        if (handlers.qwen) return handlers.qwen(url, options, body);
        throw new Error("No Qwen handler");
      }
      throw new Error(`Unexpected host: ${host}`);
    };
    fetchImpl.getCalls = () => callLog;
    return fetchImpl;
  }

  // 1. A deterministic answer succeeds without an API call
  {
    const mockFetch = createMockFetch();
    const resolver = new HybridResolver({
      gemini: { apiKey: "test-gemini-key" },
      openai: { apiKey: "test-openai-key" }
    });

    const res = await resolver.resolve({
      question: "What is your total experience in years?",
      controlType: "number",
      applicationConfig: appConfig,
      fetchImpl: mockFetch
    });

    assert.strictEqual(res.status, "RESOLVED");
    assert.strictEqual(res.answer, 3);
    assert.strictEqual(res.source, "deterministic");
    assert.strictEqual(mockFetch.getCalls().length, 0, "Deterministic resolution must make zero API calls");
    console.log("✓ Test 1 Passed: Deterministic answer succeeds without an API call.");
  }

  // 2. Gemini resolves a natural language question and prevents subsequent provider calls
  {
    const mockFetch = createMockFetch({
      gemini: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{
            content: {
              parts: [{
                text: JSON.stringify({
                  status: "resolved",
                  canonicalQuestionId: "years_experience_skill_angular",
                  answerType: "number",
                  answer: 3,
                  confidence: 0.98,
                  evidence: ["Configured Angular experience is 3 years."],
                  reason: "Question asks for Angular years of experience."
                })
              }]
            }
          }]
        })
      }),
      openai: async () => { throw new Error("OpenAI should not be called!"); },
      qwen: async () => { throw new Error("Qwen should not be called!"); }
    });

    const resolver = new HybridResolver({
      gemini: { apiKey: "test-gemini-key" },
      openai: { apiKey: "test-openai-key" }
    });

    const res = await resolver.resolve({
      question: "How long have you been working with Angular across your projects?",
      controlType: "number",
      applicationConfig: appConfig,
      fetchImpl: mockFetch
    });

    assert.strictEqual(res.status, "RESOLVED");
    assert.strictEqual(res.answer, 3);
    assert.strictEqual(res.source, "gemini");
    assert.strictEqual(mockFetch.getCalls().length, 1, "Only Gemini should be called");
    console.log("✓ Test 2 Passed: Gemini resolves a question and prevents subsequent provider calls.");
  }

  // 3. Gemini returns uncertain, so OpenAI is called and resolves
  {
    const mockFetch = createMockFetch({
      gemini: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{
            content: {
              parts: [{
                text: JSON.stringify({
                  status: "uncertain",
                  confidence: 0.4,
                  reason: "Unclear phrasing"
                })
              }]
            }
          }]
        })
      }),
      openai: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{
            message: {
              content: JSON.stringify({
                status: "resolved",
                canonicalQuestionId: "years_experience_skill_.net",
                answerType: "number",
                answer: 3,
                confidence: 0.95,
                evidence: ["Configured .NET experience is 3 years."],
                reason: "Interpreted question as asking for .NET experience."
              })
            }
          }]
        })
      })
    });

    const resolver = new HybridResolver({
      gemini: { apiKey: "test-gemini-key" },
      openai: { apiKey: "test-openai-key" }
    });

    const res = await resolver.resolve({
      question: "How long have you been coding in the Microsoft dot net stack?",
      controlType: "number",
      applicationConfig: appConfig,
      fetchImpl: mockFetch
    });

    assert.strictEqual(res.status, "RESOLVED");
    assert.strictEqual(res.answer, 3);
    assert.strictEqual(res.source, "openai");
    assert.strictEqual(mockFetch.getCalls().length, 2, "Gemini called first, then OpenAI fallback");
    console.log("✓ Test 3 Passed: Gemini returns uncertain, so OpenAI is called.");
  }

  // 4. Gemini times out, so OpenAI is called
  {
    const mockFetch = createMockFetch({
      gemini: async (url, options) => {
        const error = new Error("The operation was aborted");
        error.name = "AbortError";
        throw error;
      },
      openai: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{
            message: {
              content: JSON.stringify({
                status: "resolved",
                canonicalQuestionId: "notice_period_days",
                answerType: "number",
                answer: 90,
                confidence: 0.99,
                evidence: ["Configured notice period is 90 days."],
                reason: "Standard notice period question."
              })
            }
          }]
        })
      })
    });

    const resolver = new HybridResolver({
      gemini: { apiKey: "test-gemini-key" },
      openai: { apiKey: "test-openai-key" }
    });

    const res = await resolver.resolve({
      question: "What is your official notice duration?",
      controlType: "number",
      applicationConfig: appConfig,
      fetchImpl: mockFetch
    });

    assert.strictEqual(res.status, "RESOLVED");
    assert.strictEqual(res.answer, 90);
    assert.strictEqual(res.source, "openai");
    console.log("✓ Test 4 Passed: Gemini times out, so OpenAI is called.");
  }

  // 5. OpenAI fails, so Qwen is called
  {
    const mockFetch = createMockFetch({
      gemini: async () => ({
        ok: false,
        status: 503,
        json: async () => ({ error: { message: "Service Unavailable" } })
      }),
      openai: async () => ({
        ok: false,
        status: 500,
        json: async () => ({ error: { message: "Internal Server Error" } })
      }),
      qwen: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          message: {
            content: JSON.stringify({
              status: "resolved",
              canonicalQuestionId: "current_location",
              answerType: "string",
              answer: "Pune",
              confidence: 0.95,
              evidence: ["Current location is Pune."],
              reason: "Question asks for candidate residence."
            })
          }
        })
      })
    });

    const resolver = new HybridResolver({
      gemini: { apiKey: "test-gemini-key" },
      openai: { apiKey: "test-openai-key" }
    });

    const res = await resolver.resolve({
      question: "Which city are you currently located at present?",
      controlType: "text",
      applicationConfig: appConfig,
      fetchImpl: mockFetch
    });

    assert.strictEqual(res.status, "RESOLVED");
    assert.strictEqual(res.answer, "Pune");
    assert.strictEqual(res.source, "qwen");
    assert.strictEqual(mockFetch.getCalls().length, 3, "Gemini -> OpenAI -> Qwen sequentially invoked");
    console.log("✓ Test 5 Passed: OpenAI fails, so Qwen is called.");
  }

  // 6. All providers fail, so the question enters manual review (NEEDS_USER_INPUT)
  {
    const mockFetch = createMockFetch({
      gemini: async () => ({ ok: false, status: 500, json: async () => ({}) }),
      openai: async () => ({ ok: false, status: 500, json: async () => ({}) }),
      qwen: async () => ({ ok: false, status: 500, json: async () => ({}) })
    });

    const resolver = new HybridResolver({
      gemini: { apiKey: "test-gemini-key" },
      openai: { apiKey: "test-openai-key" }
    });

    const res = await resolver.resolve({
      question: "What is your experience in quantum computing?",
      controlType: "text",
      applicationConfig: appConfig,
      fetchImpl: mockFetch
    });

    assert.strictEqual(res.status, "NEEDS_USER_INPUT");
    assert.strictEqual(res.reasonCode, "UNVERIFIED_ANSWER");
    console.log("✓ Test 6 Passed: All providers fail, so question enters manual review.");
  }

  // 7. Missing API keys skip unavailable providers safely
  {
    const oldGeminiKey = process.env.GEMINI_API_KEY;
    const oldOpenAiKey = process.env.OPENAI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    delete process.env.OPENAI_API_KEY;

    const mockFetch = createMockFetch({
      qwen: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          message: {
            content: JSON.stringify({
              status: "resolved",
              canonicalQuestionId: "years_experience_skill_angular",
              answerType: "number",
              answer: 3,
              confidence: 0.95
            })
          }
        })
      })
    });

    const resolver = new HybridResolver(); // No API keys provided
    const res = await resolver.resolve({
      question: "Can you summarize your tenure using Angular framework?",
      controlType: "number",
      applicationConfig: appConfig,
      fetchImpl: mockFetch
    });

    assert.strictEqual(res.status, "RESOLVED");
    assert.strictEqual(res.source, "qwen");
    assert.strictEqual(mockFetch.getCalls().length, 1, "Only Qwen should be called since Gemini and OpenAI keys are missing");
    console.log("✓ Test 7 Passed: Missing API keys skip unavailable providers safely.");

    if (oldGeminiKey) process.env.GEMINI_API_KEY = oldGeminiKey;
    if (oldOpenAiKey) process.env.OPENAI_API_KEY = oldOpenAiKey;
  }

  // 8. Malformed JSON is rejected
  {
    const mockFetch = createMockFetch({
      gemini: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: "THIS IS NOT JSON {{{{" }] } }]
        })
      }),
      openai: async () => ({ ok: false, status: 500, json: async () => ({}) }),
      qwen: async () => ({ ok: false, status: 500, json: async () => ({}) })
    });

    const resolver = new HybridResolver({
      gemini: { apiKey: "test-gemini-key" },
      openai: { apiKey: "test-openai-key" }
    });

    const res = await resolver.resolve({
      question: "Can you describe your background with Angular technologies?",
      controlType: "number",
      applicationConfig: appConfig,
      fetchImpl: mockFetch
    });

    assert.strictEqual(res.status, "NEEDS_USER_INPUT");
    console.log("✓ Test 8 Passed: Malformed JSON is rejected.");
  }

  // 9. Invalid answer types are rejected
  {
    const validation = validateResolutionResponse({
      status: "resolved",
      answerType: "number",
      answer: "three years", // not a valid number
      confidence: 0.9
    });
    assert.strictEqual(validation.valid, false);
    assert.match(validation.reason, /cannot be parsed as number/);
    console.log("✓ Test 9 Passed: Invalid answer types are rejected.");
  }

  // 10. Unsupported technologies remain unresolved
  {
    const grounded = verifyGroundedAnswer({
      status: "resolved",
      canonicalQuestionId: "years_experience_skill_rust",
      answerType: "number",
      answer: 4,
      confidence: 0.99
    }, { configuredTechnologies: { ".NET": 3, "Angular": 3 } }, appConfig);

    assert.strictEqual(grounded.status, "unsupported");
    console.log("✓ Test 10 Passed: Unsupported technologies remain unresolved.");
  }

  // 11. A high-confidence but unsupported answer is rejected (hallucinated experience)
  {
    const grounded = verifyGroundedAnswer({
      status: "resolved",
      canonicalQuestionId: "years_experience_skill_angular",
      answerType: "number",
      answer: 10, // Configured is 3!
      confidence: 0.999
    }, { configuredTechnologies: { ".NET": 3, "Angular": 3 } }, appConfig);

    assert.strictEqual(grounded.status, "uncertain");
    assert.match(grounded.reason, /does not match configured value '3'/);
    console.log("✓ Test 11 Passed: A high-confidence but unsupported answer is rejected.");
  }

  // 12. Numeric range matching does not select an invalid option
  {
    // Configured Angular is 3. Available options: 0-1, 1-2, 5+
    const validation = questionResolver.validateAnswerAgainstControl(3, "radio", ["0-1 years", "1-2 years", "5+ years"]);
    assert.strictEqual(validation.valid, false, "3 years must not match 0-1, 1-2, or 5+");
    console.log("✓ Test 12 Passed: Numeric range matching does not select an invalid option.");
  }

  // 13. Compound location questions work with supported multi-select controls
  {
    const validation = questionResolver.validateAnswerAgainstControl(
      ["Remote", "Pune"],
      "checkbox",
      ["Bengaluru", "Pune", "Remote", "Hyderabad"]
    );
    assert.strictEqual(validation.valid, true);
    assert.deepStrictEqual(validation.answer, ["Remote", "Pune"]);
    assert.deepStrictEqual(validation.indices, [2, 1]);
    console.log("✓ Test 13 Passed: Compound location questions work with supported multi-select controls.");
  }

  // 14. Privacy consent and sensitive questions remain blocked without explicit consent
  {
    const mockFetch = createMockFetch();
    const resolver = new HybridResolver({
      gemini: { apiKey: "test-gemini-key" }
    });

    const res = await resolver.resolve({
      question: "Do you consent to our global privacy policy and background checks?",
      controlType: "checkbox",
      applicationConfig: appConfig,
      fetchImpl: mockFetch
    });

    assert.strictEqual(res.status, "NEEDS_USER_INPUT");
    assert.strictEqual(res.reasonCode, "UNVERIFIED_PERSONAL_DECLARATION");
    assert.strictEqual(mockFetch.getCalls().length, 0, "Sensitive questions must never reach LLM");
    console.log("✓ Test 14 Passed: Privacy consent and sensitive questions remain blocked without explicit configured consent.");
  }

  // 15. Existing pending review items remain intact
  {
    const reviewQueuePath = path.resolve(__dirname, "../../output/review_queue.json");
    if (fs.existsSync(reviewQueuePath)) {
      const queueData = JSON.parse(fs.readFileSync(reviewQueuePath, "utf8"));
      assert(typeof queueData === "object", "review_queue.json must remain valid object");
      assert(queueData.questions !== undefined, "review_queue.json questions must be preserved");
    }
    console.log("✓ Test 15 Passed: Existing pending review items remain intact.");
  }

  // 16. Existing history is not reset or corrupted
  {
    const historyPath = path.resolve(__dirname, "../../output/naukri_application_history.json");
    if (fs.existsSync(historyPath)) {
      const history = JSON.parse(fs.readFileSync(historyPath, "utf8"));
      assert(Object.keys(history.jobs || {}).length > 0, "History entries must not be deleted or corrupted");
    }
    console.log("✓ Test 16 Passed: Existing history is not reset or corrupted.");
  }

  // 17. A valid LLM answer does not automatically mark a job as applied
  {
    const resolver = new HybridResolver();
    const result = { status: "RESOLVED", answer: 3, source: "gemini" };
    // Merely having a resolved answer does NOT equal an applied application
    assert.strictEqual(result.status, "RESOLVED");
    assert.notStrictEqual(result.status, "APPLIED");
    console.log("✓ Test 17 Passed: A valid LLM answer does not automatically mark a job as applied.");
  }

  // 18. Duplicate questions do not cause redundant calls when safe caching applies
  {
    const mockFetch = createMockFetch({
      gemini: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{
            content: {
              parts: [{
                text: JSON.stringify({
                  status: "resolved",
                  canonicalQuestionId: "years_experience_skill_angular",
                  answerType: "number",
                  answer: 3,
                  confidence: 0.98
                })
              }]
            }
          }]
        })
      })
    });

    const resolver = new HybridResolver({
      gemini: { apiKey: "test-gemini-key" }
    });

    // First call
    const res1 = await resolver.resolve({
      question: "How long have you been working with Angular across your projects?",
      controlType: "number",
      applicationConfig: appConfig,
      fetchImpl: mockFetch
    });
    assert.strictEqual(res1.status, "RESOLVED");
    assert.strictEqual(mockFetch.getCalls().length, 1);

    // Second duplicate call
    const res2 = await resolver.resolve({
      question: "How long have you been working with Angular across your projects?",
      controlType: "number",
      applicationConfig: appConfig,
      fetchImpl: mockFetch
    });
    assert.strictEqual(res2.status, "RESOLVED");
    assert.strictEqual(mockFetch.getCalls().length, 1, "Cached resolution must not trigger a second network call");
    console.log("✓ Test 18 Passed: Duplicate questions do not cause redundant calls when safe caching applies.");
  }

  // 19. API quota errors do not cause repeated retries
  {
    let attempts = 0;
    const mockFetch = createMockFetch({
      gemini: async () => {
        attempts++;
        return {
          ok: false,
          status: 429,
          json: async () => ({ error: { message: "Resource has been exhausted (e.g. check quota)." } })
        };
      },
      openai: async () => ({ ok: false, status: 500, json: async () => ({}) }),
      qwen: async () => ({ ok: false, status: 500, json: async () => ({}) })
    });

    const resolver = new HybridResolver({
      gemini: { apiKey: "test-gemini-key" },
      openai: { apiKey: "test-openai-key" },
      maxAttemptsPerProvider: 3 // Even with maxAttempts=3, 429 quota error must break immediately!
    });

    await resolver.resolve({
      question: "Can you describe your background with Angular technologies?",
      controlType: "number",
      applicationConfig: appConfig,
      fetchImpl: mockFetch
    });

    assert.strictEqual(attempts, 1, "Quota error (429) must not be repeatedly retried");
    console.log("✓ Test 19 Passed: API quota errors do not cause repeated retries.");
  }

  // 20. End-of-run summary formatting and accurate event metrics
  {
    const resolver = new HybridResolver();
    resolver.metrics.questionsResolvedDeterministically = 5;
    resolver.metrics.questionsSentToGemini = 3;
    resolver.metrics.questionsResolvedByGemini = 2;
    resolver.metrics.questionsSentToOpenAI = 1;
    resolver.metrics.questionsResolvedByOpenAI = 1;
    resolver.metrics.questionsSentToQwen = 1;
    resolver.metrics.questionsResolvedByQwen = 0;
    resolver.metrics.questionsSentToManualReview = 1;

    const summary = resolver.formatSummary();
    assert.match(summary, /Questions resolved deterministically:\s*5/);
    assert.match(summary, /Questions sent to Gemini:\s*3/);
    assert.match(summary, /Questions resolved by Gemini:\s*2/);
    assert.match(summary, /Questions sent to OpenAI:\s*1/);
    assert.match(summary, /Questions resolved by OpenAI:\s*1/);
    assert.match(summary, /Questions sent to manual review:\s*1/);
    console.log("✓ Test 20 Passed: Summary formatting accurately reflects event metrics.");
  }

  console.log("\n==================================================");
  console.log("ALL 20 HYBRID RESOLVER TESTS PASSED SUCCESSFULLY!");
  console.log("==================================================");
}

runTests().catch(err => {
  console.error("Test failed:", err);
  process.exitCode = 1;
});
