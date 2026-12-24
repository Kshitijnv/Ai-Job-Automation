const BaseProvider = require("./base-provider");
const { buildPromptPayload, validateResolutionResponse, verifyGroundedAnswer } = require("../resolution-contract");

const DEFAULT_GEMINI_MODEL = "gemini-2.5-flash";

class GeminiProvider extends BaseProvider {
  constructor(config = {}) {
    super("gemini", config);
  }

  getApiKey() {
    return process.env.GEMINI_API_KEY || this.config.apiKey || "";
  }

  getModel() {
    return process.env.GEMINI_MODEL || this.config.model || DEFAULT_GEMINI_MODEL;
  }

  isAvailable() {
    const key = this.getApiKey();
    return Boolean(key && key.trim().length > 0);
  }

  async resolve({
    question,
    controlType = "text",
    options = [],
    relevantFacts = {},
    applicationConfig = {},
    timeoutMs = 15000,
    fetchImpl = globalThis.fetch
  }) {
    if (!this.isAvailable()) {
      return {
        status: "unsupported",
        reason: "Gemini API key is not configured.",
        provider: this.name,
        available: false
      };
    }

    const apiKey = this.getApiKey();
    const model = this.getModel();
    const startTime = Date.now();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    const { systemInstructions, userContent } = buildPromptPayload({
      question,
      controlType,
      options,
      relevantFacts
    });

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

    try {
      const response = await fetchImpl(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          contents: [
            {
              role: "user",
              parts: [{ text: `${systemInstructions}\n\n${userContent}` }]
            }
          ],
          generationConfig: {
            responseMimeType: "application/json",
            temperature: 0
          }
        })
      });

      const latencyMs = Date.now() - startTime;

      if (!response.ok) {
        let errMessage = `HTTP ${response.status}`;
        try {
          const errBody = await response.json();
          if (errBody?.error?.message) errMessage += `: ${errBody.error.message}`;
        } catch {}

        const isQuota = response.status === 429 || /quota|rate limit/i.test(errMessage);
        const isAuth = response.status === 401 || response.status === 403 || /api key|unauthorized/i.test(errMessage);

        return {
          status: "uncertain",
          reason: `Gemini API error (${errMessage})`,
          errorType: isQuota ? "QUOTA_EXHAUSTED" : isAuth ? "AUTHENTICATION_ERROR" : "SERVICE_ERROR",
          provider: this.name,
          latencyMs
        };
      }

      const payload = await response.json();
      const rawText = payload?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!rawText || typeof rawText !== "string") {
        return {
          status: "invalid_response",
          reason: "Gemini response did not contain text content in candidates.",
          provider: this.name,
          latencyMs
        };
      }

      let parsed;
      try {
        parsed = JSON.parse(rawText.trim());
      } catch (parseErr) {
        return {
          status: "invalid_response",
          reason: `Gemini response was not valid JSON: ${parseErr.message}`,
          provider: this.name,
          latencyMs
        };
      }

      const validation = validateResolutionResponse(parsed);
      if (!validation.valid) {
        return {
          status: "invalid_response",
          reason: validation.reason,
          provider: this.name,
          latencyMs
        };
      }

      const grounded = verifyGroundedAnswer(validation.result, relevantFacts, applicationConfig);
      return {
        ...grounded,
        provider: this.name,
        latencyMs
      };

    } catch (err) {
      const latencyMs = Date.now() - startTime;
      const isTimeout = err.name === "AbortError" || /aborted|timed out/i.test(err.message);
      return {
        status: isTimeout ? "uncertain" : "invalid_response",
        reason: isTimeout ? `Gemini request timed out after ${timeoutMs}ms` : `Gemini request failed: ${err.message}`,
        errorType: isTimeout ? "TIMEOUT" : "NETWORK_ERROR",
        provider: this.name,
        latencyMs
      };
    } finally {
      clearTimeout(timeout);
    }
  }
}

module.exports = GeminiProvider;
