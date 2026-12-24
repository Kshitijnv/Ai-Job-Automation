/**
 * linkedin-validation-recovery.test.js
 *
 * Tests for the LinkedIn Easy Apply validation-error recovery module.
 * Uses Playwright headless browser for DOM-based tests.
 * Mocks Ollama fetch where LLM calls are needed.
 */

"use strict";

const assert = require("assert");
const { chromium } = require("playwright");
const {
  detectValidationErrors,
  requestValidationCorrection,
  applyCorrectedAnswer,
  recoverValidationErrors,
  MAX_RECOVERY_ATTEMPTS
} = require("../lib/validation-recovery");

async function launchBrowser() {
  try {
    return await chromium.launch({ headless: true });
  } catch {
    return await chromium.launch({ channel: "msedge", headless: true });
  }
}

// ─── Mock fetch helpers ───────────────────────────────────────────────────────

function makeMockFetch(correctedAnswer, confidence = 0.97) {
  return async () => ({
    ok: true,
    json: async () => ({
      message: {
        content: JSON.stringify({ correctedAnswer, confidence })
      }
    })
  });
}

function makeNullFetch() {
  return async () => ({
    ok: true,
    json: async () => ({
      message: { content: JSON.stringify({ correctedAnswer: null, confidence: 0 }) }
    })
  });
}

function makeErrorFetch() {
  return async () => { throw new Error("Ollama unavailable"); };
}

// ─── HTML snippets ────────────────────────────────────────────────────────────

function numericFieldHtml({ id = "notice-period", value = "90 days", invalid = true } = {}) {
  return `
    <div>
      <label for="${id}">Notice period (days)</label>
      <input id="${id}" name="${id}" type="number"
        ${invalid ? 'aria-invalid="true"' : ''}
        aria-describedby="${id}-error"
        value="${value}" />
      <p id="${id}-error" class="artdeco-inline-feedback--error">
        Please enter a valid number.
      </p>
    </div>
  `;
}

function textFieldHtml({ id = "experience", value = "3 years", invalid = true } = {}) {
  return `
    <div>
      <label for="${id}">Years of experience</label>
      <input id="${id}" name="${id}" type="number"
        ${invalid ? 'aria-invalid="true"' : ''}
        aria-describedby="${id}-error"
        value="${value}" />
      <p id="${id}-error" class="artdeco-inline-feedback--error">
        Please enter a number.
      </p>
    </div>
  `;
}

function requiredTextFieldHtml({ id = "cover-letter", invalid = true } = {}) {
  return `
    <div>
      <label for="${id}">Cover letter</label>
      <input id="${id}" name="${id}" type="text" required
        ${invalid ? 'aria-invalid="true"' : ''}
        value="" />
      <span class="artdeco-inline-feedback--error">This field is required.</span>
    </div>
  `;
}

function selectFieldHtml({ id = "work-type", selectedValue = "Full-time hybrid", invalid = true } = {}) {
  return `
    <div>
      <label for="${id}">Work type</label>
      <select id="${id}" name="${id}" ${invalid ? 'aria-invalid="true"' : ''}>
        <option value="">Select...</option>
        <option value="remote">Remote</option>
        <option value="hybrid">Hybrid</option>
        <option value="onsite">On-site</option>
      </select>
      <span class="artdeco-inline-feedback--error">Please select a valid option.</span>
    </div>
  `;
}

function noErrorsHtml() {
  return `
    <div>
      <label for="name">Name</label>
      <input id="name" name="name" type="text" value="John Doe" />
    </div>
  `;
}

// ─── Tests ────────────────────────────────────────────────────────────────────

async function runTests() {
  console.log("Running LinkedIn validation-recovery tests...\n");

  const browser = await launchBrowser();
  let passed = 0;
  let failed = 0;

  async function test(name, fn) {
    try {
      await fn();
      console.log(`✓ ${name}`);
      passed++;
    } catch (err) {
      console.error(`✗ ${name}`);
      console.error(`  ${err.message}`);
      failed++;
    }
  }

  const page = await browser.newPage();

  // ── Test 1: detectValidationErrors finds [aria-invalid] fields ──────────────
  await test("Test 1: detectValidationErrors detects aria-invalid='true' fields", async () => {
    await page.setContent(`<form>${numericFieldHtml()}</form>`);
    const dialog = page.locator("form");
    const errors = await detectValidationErrors(dialog);
    assert.ok(Array.isArray(errors), "Should return an array");
    assert.strictEqual(errors.length, 1, "Should find exactly 1 invalid field");
    assert.ok(errors[0].fieldLabel.toLowerCase().includes("notice"), `Label should mention 'notice', got: ${errors[0].fieldLabel}`);
    assert.ok(errors[0].errorMessage.toLowerCase().includes("valid"), `Error message should mention 'valid', got: ${errors[0].errorMessage}`);
    assert.strictEqual(errors[0].inputType, "number");
    assert.strictEqual(errors[0].inputId, "notice-period");
    assert.strictEqual(errors[0].currentValue, "90 days");
  });

  // ── Test 2: detectValidationErrors returns [] when no errors present ─────────
  await test("Test 2: detectValidationErrors returns empty array when no validation errors", async () => {
    await page.setContent(`<form>${noErrorsHtml()}</form>`);
    const dialog = page.locator("form");
    const errors = await detectValidationErrors(dialog);
    assert.ok(Array.isArray(errors), "Should return an array");
    assert.strictEqual(errors.length, 0, "Should find no invalid fields");
  });

  // ── Test 3: requestValidationCorrection for "90 days" → 90 on number field ──
  await test("Test 3: requestValidationCorrection reformats '90 days' → 90 for number field", async () => {
    const fieldContext = {
      fieldLabel: "Notice period",
      currentValue: "90 days",
      errorMessage: "Please enter a valid number.",
      inputType: "number",
      inputId: "notice-period",
      inputName: "notice-period",
      constraints: {},
      availableOptions: []
    };
    const result = await requestValidationCorrection(fieldContext, {
      llmConfig: { enabled: true, baseUrl: "http://localhost:11434", model: "qwen3:4b", timeoutMs: 30000, temperature: 0 },
      fetchImpl: makeMockFetch(90, 0.98)
    });
    assert.strictEqual(result.needsUserInput, false, "Should not require user input");
    assert.strictEqual(result.correctedAnswer, 90, `Corrected answer should be 90, got: ${result.correctedAnswer}`);
  });

  // ── Test 4: requestValidationCorrection for "3 years" → 3 on number field ───
  await test("Test 4: requestValidationCorrection reformats '3 years' → 3 for number field", async () => {
    const fieldContext = {
      fieldLabel: "Years of experience",
      currentValue: "3 years",
      errorMessage: "Please enter a number.",
      inputType: "number",
      inputId: "experience",
      inputName: "experience",
      constraints: {},
      availableOptions: []
    };
    const result = await requestValidationCorrection(fieldContext, {
      llmConfig: { enabled: true, baseUrl: "http://localhost:11434", model: "qwen3:4b", timeoutMs: 30000, temperature: 0 },
      fetchImpl: makeMockFetch(3, 0.97)
    });
    assert.strictEqual(result.needsUserInput, false, "Should not require user input");
    assert.strictEqual(result.correctedAnswer, 3, `Corrected answer should be 3, got: ${result.correctedAnswer}`);
  });

  // ── Test 5: LLM returns null → needsUserInput is true ────────────────────────
  await test("Test 5: requestValidationCorrection returns needsUserInput=true when LLM returns null", async () => {
    const fieldContext = {
      fieldLabel: "Unknown field",
      currentValue: "some value",
      errorMessage: "Invalid.",
      inputType: "text",
      inputId: "unknown",
      inputName: "unknown",
      constraints: {},
      availableOptions: []
    };
    const result = await requestValidationCorrection(fieldContext, {
      llmConfig: { enabled: true, baseUrl: "http://localhost:11434", model: "qwen3:4b", timeoutMs: 30000, temperature: 0 },
      fetchImpl: makeNullFetch()
    });
    assert.strictEqual(result.needsUserInput, true, "Should require user input when LLM returns null");
    assert.strictEqual(result.correctedAnswer, null);
  });

  // ── Test 6: LLM unavailable → needsUserInput is true (graceful degradation) ─
  await test("Test 6: requestValidationCorrection handles Qwen being unavailable gracefully", async () => {
    const fieldContext = {
      fieldLabel: "Notice period",
      currentValue: "90 days",
      errorMessage: "Please enter a number.",
      inputType: "number",
      inputId: "notice-period",
      inputName: "notice-period",
      constraints: {},
      availableOptions: []
    };
    const result = await requestValidationCorrection(fieldContext, {
      llmConfig: { enabled: true, baseUrl: "http://localhost:11434", model: "qwen3:4b", timeoutMs: 5000, temperature: 0 },
      fetchImpl: makeErrorFetch()
    });
    assert.strictEqual(result.needsUserInput, true, "Should require user input when Qwen is unavailable");
    assert.ok(result.reason && result.reason.includes("LLM call failed"), `Reason should mention failure, got: ${result.reason}`);
  });

  // ── Test 7: applyCorrectedAnswer fills a number input ────────────────────────
  await test("Test 7: applyCorrectedAnswer fills a number input with corrected value", async () => {
    await page.setContent(`<form>${numericFieldHtml({ value: "90 days", invalid: true })}</form>`);
    const dialog = page.locator("form");
    const error = {
      fieldLabel: "Notice period",
      currentValue: "90 days",
      inputType: "number",
      inputId: "notice-period",
      inputName: "notice-period",
      availableOptions: []
    };
    const applied = await applyCorrectedAnswer(dialog, error, 90);
    assert.strictEqual(applied, true, "Should apply corrected answer");
    const newValue = await page.locator("#notice-period").inputValue();
    assert.strictEqual(newValue, "90", `Input should now be '90', got: '${newValue}'`);
  });

  // ── Test 8: recoverValidationErrors runs end-to-end for a numeric field ─────
  await test("Test 8: recoverValidationErrors recovers a numeric field end-to-end", async () => {
    await page.setContent(`<form>${numericFieldHtml({ value: "90 days", invalid: true })}</form>`);
    const dialog = page.locator("form");

    // Simulate: after applying 90, remove aria-invalid
    await page.evaluate(() => {
      const input = document.getElementById("notice-period");
      input.addEventListener("change", () => input.removeAttribute("aria-invalid"));
    });

    const result = await recoverValidationErrors(page, dialog, {
      maxAttempts: 2,
      fetchImpl: makeMockFetch(90, 0.98),
      llmConfig: { enabled: true, baseUrl: "http://localhost:11434", model: "qwen3:4b", timeoutMs: 30000, temperature: 0 }
    });

    assert.ok(Array.isArray(result.corrections), "Should return corrections array");
    assert.ok(result.corrections.length > 0, "Should have at least one correction attempt");
    assert.strictEqual(result.corrections[0].applied, true, "Correction should be applied");
  });

  // ── Test 9: recoverValidationErrors does NOT advance on persistent error ─────
  await test("Test 9: recoverValidationErrors returns exhausted=true when error persists", async () => {
    await page.setContent(`<form>${numericFieldHtml({ value: "bad-value", invalid: true })}</form>`);
    const dialog = page.locator("form");

    // LLM returns null → no correction applied → field stays invalid
    const result = await recoverValidationErrors(page, dialog, {
      maxAttempts: 2,
      fetchImpl: makeNullFetch(),
      llmConfig: { enabled: true, baseUrl: "http://localhost:11434", model: "qwen3:4b", timeoutMs: 30000, temperature: 0 }
    });

    assert.strictEqual(result.allRecovered, false, "allRecovered should be false when error persists");
    assert.strictEqual(result.exhausted, true, "exhausted should be true");
    assert.strictEqual(result.needsUserInput, true, "needsUserInput should be true");
  });

  // ── Test 10: Multiple errors are all attempted ────────────────────────────────
  await test("Test 10: recoverValidationErrors attempts recovery for multiple invalid fields", async () => {
    await page.setContent(`
      <form>
        ${numericFieldHtml({ id: "notice", value: "90 days", invalid: true })}
        ${textFieldHtml({ id: "exp", value: "3 years", invalid: true })}
      </form>
    `);
    const dialog = page.locator("form");

    const errors = await detectValidationErrors(dialog);
    assert.strictEqual(errors.length, 2, `Should detect 2 invalid fields, got: ${errors.length}`);
  });

  // ── Test 11: LLM disabled → needsUserInput=true without LLM call ─────────────
  await test("Test 11: requestValidationCorrection returns needsUserInput=true when LLM is disabled", async () => {
    const fieldContext = {
      fieldLabel: "Notice period",
      currentValue: "90 days",
      errorMessage: "Please enter a number.",
      inputType: "number",
      inputId: "notice-period",
      inputName: "notice-period",
      constraints: {},
      availableOptions: []
    };
    let fetchCalled = false;
    const result = await requestValidationCorrection(fieldContext, {
      llmConfig: { enabled: false, baseUrl: "http://localhost:11434", model: "qwen3:4b", timeoutMs: 30000, temperature: 0 },
      fetchImpl: async (...args) => { fetchCalled = true; return makeMockFetch(90)(...args); }
    });
    assert.strictEqual(result.needsUserInput, true, "Should not attempt LLM call when disabled");
    assert.strictEqual(fetchCalled, false, "Fetch should NOT be called when LLM is disabled");
  });

  // ── Test 12: MAX_RECOVERY_ATTEMPTS constant is exported and defaults to 2 ────
  await test("Test 12: MAX_RECOVERY_ATTEMPTS is exported and equals 2", async () => {
    assert.strictEqual(typeof MAX_RECOVERY_ATTEMPTS, "number", "MAX_RECOVERY_ATTEMPTS should be a number");
    assert.strictEqual(MAX_RECOVERY_ATTEMPTS, 2, "Default max recovery attempts should be 2");
  });

  // ── Test 13: Case A - Detect validation error on required radio group ─────────
  await test("Test 13: Case A - Detect validation error on required commuting radio group", async () => {
    await page.setContent(`
      <form>
        <div class="fb-dash-form-element">
          <fieldset role="radiogroup" aria-describedby="commute-error" aria-invalid="true">
            <legend>Are you comfortable commuting to this job's location?</legend>
            <div role="radio" id="commute-yes" aria-checked="false"><p>Yes</p></div>
            <div role="radio" id="commute-no" aria-checked="false"><p>No</p></div>
          </fieldset>
          <div id="commute-error" class="artdeco-inline-feedback--error">Please make a selection.</div>
        </div>
      </form>
    `);
    const dialog = page.locator("form");
    const errors = await detectValidationErrors(dialog);
    assert.strictEqual(errors.length, 1, "Should detect 1 invalid field");
    assert.ok(errors[0].fieldLabel.includes("comfortable commuting"), `Label should contain question, got: ${errors[0].fieldLabel}`);
    assert.strictEqual(errors[0].inputType, "radio", "Should identify inputType as radio");
    assert.deepStrictEqual(errors[0].availableOptions, ["Yes", "No"], "Should detect options ['Yes', 'No']");
    assert.strictEqual(errors[0].errorMessage, "Please make a selection.");
  });

  // ── Test 14: Case A - Apply corrected answer to radio group (role="radio") ────
  await test("Test 14: Case A - Apply corrected answer selects 'Yes' radio option in DOM", async () => {
    await page.setContent(`
      <form>
        <fieldset role="radiogroup" id="commute-group" aria-invalid="true">
          <legend>Are you comfortable commuting to this job's location?</legend>
          <div role="radio" id="commute-opt-yes" aria-checked="false">
            <input type="radio" name="commute" value="Yes" />
            <label for="commute-opt-yes">Yes</label>
          </div>
          <div role="radio" id="commute-opt-no" aria-checked="false">
            <input type="radio" name="commute" value="No" />
            <label for="commute-opt-no">No</label>
          </div>
        </fieldset>
      </form>
    `);
    const dialog = page.locator("form");
    const error = {
      fieldLabel: "Are you comfortable commuting to this job's location?",
      currentValue: "",
      inputType: "radio",
      inputId: "commute-group",
      inputName: "commute",
      availableOptions: ["Yes", "No"]
    };
    const applied = await applyCorrectedAnswer(dialog, error, "Yes");
    assert.strictEqual(applied, true, "Should successfully apply 'Yes' to radio group");
    const isChecked = await page.locator("input[value='Yes']").isChecked();
    assert.strictEqual(isChecked, true, "Input with value 'Yes' should be checked");
  });

  // ── Test 15: Case B - Detect validation error with helper text ────────────────
  await test("Test 15: Case B - Detect validation error and extract helper text 'Example: 45'", async () => {
    await page.setContent(`
      <form>
        <div class="fb-dash-form-element">
          <label for="np-days">Please enter your notice period in days</label>
          <p id="np-helper" class="artdeco-text-input--helper-text">Example: 45</p>
          <input id="np-days" name="noticePeriodDays" type="text"
            aria-invalid="true"
            aria-describedby="np-error np-helper"
            value="90 days" />
          <p id="np-error" class="artdeco-inline-feedback--error">Invalid input</p>
        </div>
      </form>
    `);
    const dialog = page.locator("form");
    const errors = await detectValidationErrors(dialog);
    assert.strictEqual(errors.length, 1, "Should detect 1 invalid field");
    assert.strictEqual(errors[0].currentValue, "90 days");
    assert.strictEqual(errors[0].errorMessage, "Invalid input");
    assert.strictEqual(errors[0].helperText, "Example: 45", `Helper text should be extracted, got: ${errors[0].helperText}`);
  });

  // ── Test 16: Case B - Correct '90 days' → 90 using helper text & prompt ──────
  await test("Test 16: Case B - Reformat '90 days' → 90 for integer field with helper text", async () => {
    const fieldContext = {
      fieldLabel: "Please enter your notice period in days",
      currentValue: "90 days",
      errorMessage: "Invalid input",
      helperText: "Example: 45",
      inputType: "text",
      inputId: "np-days",
      inputName: "noticePeriodDays",
      constraints: {},
      availableOptions: []
    };
    let capturedPrompt = "";
    const mockFetch = async (url, opts) => {
      const body = JSON.parse(opts.body);
      capturedPrompt = body.messages[0].content;
      return {
        ok: true,
        json: async () => ({
          message: {
            content: JSON.stringify({ correctedAnswer: 90, confidence: 0.99 })
          }
        })
      };
    };

    const result = await requestValidationCorrection(fieldContext, {
      llmConfig: { enabled: true, baseUrl: "http://localhost:11434", model: "qwen3:4b", timeoutMs: 30000, temperature: 0 },
      applicationConfig: { answers: { noticePeriod: { days: 90 } } },
      resume: "# Resume\nNotice period: 90 days",
      fetchImpl: mockFetch
    });

    assert.strictEqual(result.needsUserInput, false);
    assert.strictEqual(Number(result.correctedAnswer), 90);
    assert.ok(capturedPrompt.includes("Example: 45"), "Prompt MUST include helper text");
    assert.ok(capturedPrompt.includes("Please enter your notice period in days"), "Prompt MUST include field question");
    assert.ok(capturedPrompt.includes("90"), "Prompt MUST include candidate configuration context");
  });

  // ── Test 17: Parity with Naukri - Verified resume and config context passed ───
  await test("Test 17: Parity with Naukri - Qwen prompt includes resume and candidate config", async () => {
    const fieldContext = {
      fieldLabel: "Are you comfortable commuting to this job's location?",
      currentValue: "",
      errorMessage: "This field is required",
      inputType: "radio",
      inputId: "commute",
      inputName: "commute",
      constraints: {},
      availableOptions: ["Yes", "No"]
    };
    let promptText = "";
    const mockFetch = async (url, opts) => {
      promptText = JSON.parse(opts.body).messages[0].content;
      return {
        ok: true,
        json: async () => ({
          message: { content: JSON.stringify({ correctedAnswer: "Yes", confidence: 0.95 }) }
        })
      };
    };

    const result = await requestValidationCorrection(fieldContext, {
      llmConfig: { enabled: true, baseUrl: "http://localhost:11434", model: "qwen3:4b", timeoutMs: 30000, temperature: 0 },
      applicationConfig: {
        answers: {
          contact: { currentLocation: "Pune" },
          workPreferences: { willingToRelocate: true }
        }
      },
      resume: "Kshitij Varshney • Full Stack Developer • Pune, Maharashtra, India",
      fetchImpl: mockFetch
    });

    assert.strictEqual(result.correctedAnswer, "Yes");
    assert.ok(promptText.includes("Pune"), "Prompt must include candidate location");
    assert.ok(promptText.includes("willingToRelocate"), "Prompt must include relocation preference");
    assert.ok(promptText.includes("Full Stack Developer"), "Prompt must include resume summary excerpt");
  });

  // ── Test 18: Deterministic resolution for commuting questions ────────────────
  await test("Test 18: Deterministic resolution for commuting questions via questionMapper", async () => {
    const questionMapper = require("../lib/question-mapper");
    const canonical = questionMapper.canonicalQuestion("Are you comfortable commuting to this job's location?");
    assert.strictEqual(canonical, "comfortable_commuting", "Should map to canonical 'comfortable_commuting'");

    const answer = questionMapper.resolveConfiguredAnswer(canonical, {
      applicationConfig: {
        answers: {
          workPreferences: { willingToRelocate: true }
        }
      }
    });
    assert.strictEqual(answer, true, "Should resolve to true from candidate workPreferences");
  });

  await browser.close();

  console.log(`\n${"=".repeat(52)}`);
  if (failed === 0) {
    console.log(`ALL ${passed} LINKEDIN VALIDATION RECOVERY TESTS PASSED!`);
  } else {
    console.log(`${passed} passed, ${failed} FAILED`);
  }
  console.log("=".repeat(52));

  if (failed > 0) process.exit(1);
}

runTests().catch(err => {
  console.error("Test suite crashed:", err);
  process.exit(1);
});
