const BaseProvider = require("./base-provider");
const { buildPromptPayload, validateResolutionResponse, verifyGroundedAnswer } = require("../resolution-contract");

const DEFAULT_OPENAI_MODEL = "gpt-4o-mini";

class OpenAIProvider extends BaseProvider {
  constructor(config = {}) {
    super("openai", config);
  }

  getApiKey() {
    return process.env.OPENAI_API_KEY || this.config.apiKey || "";
  }

  getModel() {
    return process.env.OPENAI_MODEL || this.config.model || DEFAULT_OPENAI_MODEL;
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
        reason: "OpenAI API key is not configured.",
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

    const endpoint = "https://api.openai.com/v1/chat/completions";

    try {
      const response = await fetchImpl(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${apiKey}`
        },
        signal: controller.signal,
        body: JSON.stringify({
          model,
          messages: [
            { role: "system", content: systemInstructions },
            { role: "user", content: userContent }
          ],
          response_format: { type: "json_object" },
          temperature: 0
        })
      });

      const latencyMs = Date.now() - startTime;

      if (!response.ok) {
        let errMessage = `HTTP ${response.status}`;
        try {
          const errBody = await response.json();
          if (errBody?.error?.message) errMessage += `: ${errBody.error.message}`;
        } catch {}

        const isQuota = response.status === 429 || /quota|insufficient_quota|rate limit/i.test(errMessage);
        const isAuth = response.status === 401 || response.status === 403 || /invalid api key|unauthorized/i.test(errMessage);

        return {
          status: "uncertain",
          reason: `OpenAI API error (${errMessage})`,
          errorType: isQuota ? "QUOTA_EXHAUSTED" : isAuth ? "AUTHENTICATION_ERROR" : "SERVICE_ERROR",
          provider: this.name,
          latencyMs
        };
      }

      const payload = await response.json();
      const rawText = payload?.choices?.[0]?.message?.content;
      if (!rawText || typeof rawText !== "string") {
        return {
          status: "invalid_response",
          reason: "OpenAI response did not contain message content in choices.",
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
          reason: `OpenAI response was not valid JSON: ${parseErr.message}`,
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
        reason: isTimeout ? `OpenAI request timed out after ${timeoutMs}ms` : `OpenAI request failed: ${err.message}`,
        errorType: isTimeout ? "TIMEOUT" : "NETWORK_ERROR",
        provider: this.name,
        latencyMs
      };
    } finally {
      clearTimeout(timeout);
    }
  }
}

module.exports = OpenAIProvider;
