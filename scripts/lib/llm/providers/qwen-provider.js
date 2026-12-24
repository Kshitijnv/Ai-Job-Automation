const BaseProvider = require("./base-provider");
const { buildPromptPayload, validateResolutionResponse, verifyGroundedAnswer } = require("../resolution-contract");

const DEFAULT_QWEN_CONFIG = Object.freeze({
  enabled: true,
  provider: "ollama",
  baseUrl: "http://localhost:11434",
  model: "qwen3:4b",
  timeoutMs: 15000,
  temperature: 0,
  confidenceThreshold: 0.85
});

class QwenProvider extends BaseProvider {
  constructor(config = {}) {
    super("qwen", { ...DEFAULT_QWEN_CONFIG, ...config });
  }

  getBaseUrl() {
    return process.env.OLLAMA_BASE_URL || this.config.baseUrl || DEFAULT_QWEN_CONFIG.baseUrl;
  }

  getModel() {
    return process.env.OLLAMA_MODEL || this.config.model || DEFAULT_QWEN_CONFIG.model;
  }

  isAvailable() {
    // Qwen is locally configured; enabled unless explicitly disabled
    return this.config.enabled !== false;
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
        reason: "Local Qwen provider is disabled in configuration.",
        provider: this.name,
        available: false
      };
    }

    const baseUrl = String(this.getBaseUrl()).replace(/\/+$/, "");
    const model = this.getModel();
    const endpoint = `${baseUrl}/api/chat`;
    const startTime = Date.now();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    const { systemInstructions, userContent } = buildPromptPayload({
      question,
      controlType,
      options,
      relevantFacts
    });

    try {
      const response = await fetchImpl(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          model,
          messages: [
            { role: "system", content: systemInstructions },
            { role: "user", content: userContent }
          ],
          format: "json",
          stream: false,
          think: false,
          options: { temperature: Number(this.config.temperature) || 0 }
        })
      });

      const latencyMs = Date.now() - startTime;

      if (!response.ok) {
        return {
          status: "uncertain",
          reason: `Ollama returned HTTP ${response.status}`,
          errorType: "SERVICE_ERROR",
          provider: this.name,
          latencyMs
        };
      }

      const payload = await response.json();
      const content = payload?.message?.content;
      if (!content || typeof content !== "string") {
        return {
          status: "invalid_response",
          reason: "Ollama response did not contain message.content",
          provider: this.name,
          latencyMs
        };
      }

      let parsed;
      try {
        parsed = JSON.parse(content.trim());
      } catch (parseErr) {
        return {
          status: "invalid_response",
          reason: `Ollama output was not valid JSON: ${parseErr.message}`,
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
        status: isTimeout ? "uncertain" : "unsupported",
        reason: isTimeout ? `Ollama timed out after ${timeoutMs}ms` : `Ollama unavailable: ${err.message}`,
        errorType: isTimeout ? "TIMEOUT" : "CONNECTION_REFUSED",
        provider: this.name,
        latencyMs
      };
    } finally {
      clearTimeout(timeout);
    }
  }
}

module.exports = QwenProvider;
