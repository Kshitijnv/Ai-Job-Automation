const fs = require("fs");
const path = require("path");
const questionMapper = require("../question-mapper");
const questionResolver = require("./question-resolver");
const { extractRelevantConfig } = require("./resolution-contract");
const GeminiProvider = require("./providers/gemini-provider");
const OpenAIProvider = require("./providers/openai-provider");
const QwenProvider = require("./providers/qwen-provider");

const LLM_CONFIG_PATH = path.resolve(__dirname, "../../../config/llm.json");

function loadLlmConfig() {
  try {
    return JSON.parse(fs.readFileSync(LLM_CONFIG_PATH, "utf8"));
  } catch {
    return {};
  }
}

function isSafetyCriticalQuestion(question) {
  if (questionMapper.sensitiveField(question)) return true;
  const text = String(question || "").toLowerCase();
  return /privacy\s+(?:policy|notice)|terms\s+(?:and|&)\s+conditions|consent|background\s+check|declaration|certify|accuracy\s+of\s+information|legal\s+declaration|agreement|acknowledge\s+and\s+agree/i.test(text);
}

class HybridResolver {
  constructor(options = {}) {
    const fileConfig = loadLlmConfig();
    this.config = { ...fileConfig, ...options };
    
    // Environment variable overrides
    this.providerOrderStr = process.env.LLM_PROVIDER_ORDER || this.config.providerOrder || "gemini,openai,qwen";
    this.providerOrder = this.providerOrderStr.split(",").map(p => p.trim().toLowerCase()).filter(Boolean);
    this.timeoutMs = Number(process.env.LLM_REQUEST_TIMEOUT_MS) || Number(this.config.timeoutMs) || 15000;
    this.maxAttempts = Number(process.env.LLM_MAX_ATTEMPTS_PER_PROVIDER) || Number(this.config.maxAttemptsPerProvider) || 1;
    this.fallbackEnabled = process.env.LLM_FALLBACK_ENABLED !== undefined
      ? /^(true|1)$/i.test(process.env.LLM_FALLBACK_ENABLED)
      : this.config.fallbackEnabled !== false;

    this.providers = {
      gemini: new GeminiProvider(this.config.gemini || {}),
      openai: new OpenAIProvider(this.config.openai || {}),
      qwen: new QwenProvider(this.config.qwen || fileConfig || {})
    };

    // Safe in-memory query cache for the run
    this.cache = new Map();

    // Cumulative run metrics
    this.resetMetrics();
  }

  resetMetrics() {
    this.metrics = {
      questionsResolvedDeterministically: 0,
      questionsSentToGemini: 0,
      questionsResolvedByGemini: 0,
      questionsSentToOpenAI: 0,
      questionsResolvedByOpenAI: 0,
      questionsSentToQwen: 0,
      questionsResolvedByQwen: 0,
      questionsSentToManualReview: 0,
      providerErrorsAndTimeouts: 0,
      answersRejectedByValidation: 0,
      formControlMatchingFailures: 0
    };
  }

  getMetrics() {
    return { ...this.metrics };
  }

  formatSummary() {
    return [
      "Hybrid LLM Answer Resolution Summary",
      "------------------------------------",
      `Questions resolved deterministically: ${this.metrics.questionsResolvedDeterministically}`,
      `Questions sent to Gemini:             ${this.metrics.questionsSentToGemini}`,
      `Questions resolved by Gemini:         ${this.metrics.questionsResolvedByGemini}`,
      `Questions sent to OpenAI:             ${this.metrics.questionsSentToOpenAI}`,
      `Questions resolved by OpenAI:         ${this.metrics.questionsResolvedByOpenAI}`,
      `Questions sent to Qwen:               ${this.metrics.questionsSentToQwen}`,
      `Questions resolved by Qwen:           ${this.metrics.questionsResolvedByQwen}`,
      `Questions sent to manual review:      ${this.metrics.questionsSentToManualReview}`,
      `Provider errors and timeouts:         ${this.metrics.providerErrorsAndTimeouts}`,
      `Answers rejected by validation:       ${this.metrics.answersRejectedByValidation}`,
      `Form-control matching failures:       ${this.metrics.formControlMatchingFailures}`
    ].join("\n");
  }

  getCacheKey(question, controlType, options = [], relevantFacts = {}) {
    const q = String(question || "").trim().toLowerCase();
    const ct = String(controlType || "").trim().toLowerCase();
    const optStr = JSON.stringify(options);
    const factStr = JSON.stringify(relevantFacts);
    return `${q}::${ct}::${optStr}::${factStr}`;
  }

  async resolve({
    question,
    controlType = "text",
    options = [],
    applicationConfig = {},
    profile = {},
    fetchImpl = globalThis.fetch,
    skipDeterministic = false
  }) {
    const rawQuestion = String(question || "").replace(/\s+/g, " ").trim();

    // 1. Safety Gate: Sensitive / Personal / Declarations / Privacy
    if (isSafetyCriticalQuestion(rawQuestion)) {
      console.log(`[Resolver] Sensitive/consent question detected; deterministic safety gate enforced.`);
      this.metrics.questionsSentToManualReview += 1;
      return {
        status: "NEEDS_USER_INPUT",
        reason: "Consent, privacy declarations, and sensitive personal information require explicit user judgment and cannot be resolved by language models.",
        reasonCode: "UNVERIFIED_PERSONAL_DECLARATION"
      };
    }

    // 2. Deterministic Resolution First
    if (!skipDeterministic) {
      const deterministic = questionResolver.resolveDeterministicAnswer(rawQuestion, applicationConfig, profile);
      if (deterministic.resolved && deterministic.answer !== undefined && deterministic.answer !== null && deterministic.answer !== "") {
        const validation = questionResolver.validateAnswerAgainstControl(deterministic.answer, controlType, options, {
          isPreferenceList: Array.isArray(deterministic.answer)
        });

        if (validation.valid) {
          console.log(`[Resolver] Deterministic resolution: resolved (${deterministic.canonical || deterministic.source})`);
          this.metrics.questionsResolvedDeterministically += 1;
          return {
            status: "RESOLVED",
            source: "deterministic",
            answer: validation.answer,
            matchedOption: validation.matchedOption?.label || null,
            canonicalQuestionId: deterministic.canonical || null,
            confidence: 1.0,
            details: deterministic
          };
        } else {
          console.log(`[Resolver] Deterministic answer rejected by form control validation: ${validation.reason}`);
          this.metrics.formControlMatchingFailures += 1;
        }
      }
    }

    console.log(`[Resolver] Deterministic resolution: unresolved`);

    // Extract minimum relevant configured facts
    const relevantFacts = extractRelevantConfig(rawQuestion, applicationConfig);

    // Check safe query cache
    const cacheKey = this.getCacheKey(rawQuestion, controlType, options, relevantFacts);
    if (this.cache.has(cacheKey)) {
      const cached = this.cache.get(cacheKey);
      console.log(`[Resolver] Serving safe cached resolution (${cached.source || "cache"})`);
      return cached;
    }

    // 3. Fallback Providers: Gemini -> OpenAI -> Qwen
    const providersToTry = this.fallbackEnabled
      ? this.providerOrder
      : [this.providerOrder[0]].filter(Boolean);

    let lastFailureReason = "No LLM provider was available.";

    for (let i = 0; i < providersToTry.length; i++) {
      const providerName = providersToTry[i];
      const provider = this.providers[providerName];
      if (!provider) continue;

      if (!provider.isAvailable()) {
        console.log(`[LLM] ${providerName} is unavailable (missing credentials or disabled); skipping.`);
        continue;
      }

      // Track questions sent to provider
      if (providerName === "gemini") this.metrics.questionsSentToGemini += 1;
      else if (providerName === "openai") this.metrics.questionsSentToOpenAI += 1;
      else if (providerName === "qwen") this.metrics.questionsSentToQwen += 1;

      console.log(`[LLM] ${providerName} request started`);

      let providerResult;
      for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
        providerResult = await provider.resolve({
          question: rawQuestion,
          controlType,
          options,
          relevantFacts,
          applicationConfig,
          timeoutMs: this.timeoutMs,
          fetchImpl
        });

        // Do not retry fatal errors (auth, quota, unsupported)
        if (providerResult.errorType === "AUTHENTICATION_ERROR" ||
            providerResult.errorType === "QUOTA_EXHAUSTED" ||
            providerResult.status === "unsupported" ||
            providerResult.status === "resolved") {
          break;
        }
      }

      console.log(`[LLM] ${providerName} response: ${providerResult.status} (${providerResult.reason || "ok"})`);

      if (providerResult.errorType || providerResult.status === "invalid_response") {
        this.metrics.providerErrorsAndTimeouts += 1;
      }

      if (providerResult.status === "resolved") {
        // Validate answer against actual form control
        const controlValidation = questionResolver.validateAnswerAgainstControl(
          providerResult.answer,
          controlType,
          options,
          { isPreferenceList: Array.isArray(providerResult.answer) }
        );

        if (controlValidation.valid) {
          console.log(`[Resolver] Validation: passed`);
          if (controlValidation.matchedOption) {
            console.log(`[Resolver] Form option match: unique (${controlValidation.matchedOption.label})`);
          }

          if (providerName === "gemini") this.metrics.questionsResolvedByGemini += 1;
          else if (providerName === "openai") this.metrics.questionsResolvedByOpenAI += 1;
          else if (providerName === "qwen") this.metrics.questionsResolvedByQwen += 1;

          const finalResult = {
            status: "RESOLVED",
            source: providerName,
            answer: controlValidation.answer,
            matchedOption: controlValidation.matchedOption?.label || providerResult.matchedOption || null,
            canonicalQuestionId: providerResult.canonicalQuestionId || null,
            confidence: providerResult.confidence,
            evidence: providerResult.evidence,
            reason: providerResult.reason,
            indices: controlValidation.indices || undefined
          };

          this.cache.set(cacheKey, finalResult);
          return finalResult;
        } else {
          console.log(`[Resolver] Validation: failed (${controlValidation.reason})`);
          this.metrics.answersRejectedByValidation += 1;
          this.metrics.formControlMatchingFailures += 1;
          lastFailureReason = controlValidation.reason;
        }
      } else {
        lastFailureReason = providerResult.reason || `Provider ${providerName} returned ${providerResult.status}`;
      }

      // If there is another provider in line, log fallback
      if (i < providersToTry.length - 1) {
        console.log(`[LLM] Falling back to ${providersToTry[i + 1]}`);
      }
    }

    // 4. Final Fallback: Manual Review (NEEDS_USER_INPUT)
    console.log(`[Resolver] Final status: NEEDS_USER_INPUT`);
    this.metrics.questionsSentToManualReview += 1;

    const unverifiedResult = {
      status: "NEEDS_USER_INPUT",
      reason: lastFailureReason || "All hybrid resolution providers were uncertain or unavailable.",
      reasonCode: "UNVERIFIED_ANSWER"
    };

    return unverifiedResult;
  }
}

// Default singleton instance
const defaultResolver = new HybridResolver();

module.exports = {
  HybridResolver,
  defaultResolver
};
