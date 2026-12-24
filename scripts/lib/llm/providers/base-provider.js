class BaseProvider {
  constructor(name, config = {}) {
    if (!name) throw new Error("Provider must have a name");
    this.name = name;
    this.config = config;
  }

  isAvailable() {
    return false;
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
    throw new Error(`Method 'resolve()' not implemented on provider '${this.name}'`);
  }
}

module.exports = BaseProvider;
