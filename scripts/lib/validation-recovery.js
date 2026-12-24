/**
 * validation-recovery.js
 *
 * Detects LinkedIn Easy Apply form-validation errors and attempts to
 * automatically correct filled values using the existing Qwen/Ollama
 * infrastructure (callQwen from llm/question-resolver.js).
 *
 * Design constraints:
 *  - Reuses callQwen; does NOT create a new LLM client.
 *  - Never fabricates candidate facts; only reformats the original answer.
 *  - Max attempts per field is configurable (default MAX_RECOVERY_ATTEMPTS = 2).
 *  - Does NOT advance the dialog while any validation error remains.
 */

"use strict";

const { callQwen, getUserContext, validateAnswerAgainstControl } = require("./llm/question-resolver");

const MAX_RECOVERY_ATTEMPTS = 2;

/**
 * Minimal CSS identifier escaper for use in Node.js selector strings.
 * Handles the common case of IDs/names containing special characters.
 * Only needed on the Node side (browser evaluate() can use CSS.escape natively).
 */
function escapeId(id) {
  return String(id || "").replace(/([^\w-])/g, "\\$1");
}

/**
 * Collect all visible validation errors from the dialog.
 * Returns an array of error descriptors, one per invalid field.
 *
 * @param {import('playwright').Locator} dialog
 * @returns {Promise<Array<{
 *   fieldLabel: string,
 *   currentValue: string,
 *   errorMessage: string,
 *   helperText?: string,
 *   inputType: string,
 *   inputId: string,
 *   inputName: string,
 *   constraints: { min?: number, max?: number, maxLength?: number, pattern?: string },
 *   availableOptions: string[]
 * }>>}
 */
async function detectValidationErrors(dialog) {
  return dialog.evaluate(root => {
    const visible = el => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return rect.width > 0 && rect.height > 0
        && style.display !== "none" && style.visibility !== "hidden";
    };

    const errorSelectors = [
      ".artdeco-inline-feedback--error",
      ".fb-dash-form-element__error-field",
      "[data-test-form-element-error]",
      "[class*='error-message']",
      "[class*='form__error']",
      "[role='alert']"
    ];

    const helperSelectors = [
      ".artdeco-text-input--helper-text",
      "[class*='helper-text']",
      "[class*='subtext']",
      "[class*='form-subtext']",
      "[class*='hint']",
      "small"
    ];

    // Find all controls explicitly marked invalid
    const invalidInputs = [
      ...root.querySelectorAll("[aria-invalid='true']")
    ].filter(visible);

    // Also look for visible error messages for radiogroups that may not have aria-invalid set directly
    const errorContainers = [
      ...root.querySelectorAll(errorSelectors.join(", "))
    ].filter(visible);

    for (const errEl of errorContainers) {
      const container = errEl.closest(".fb-dash-form-element, .fb-form-element, [class*='form-element'], .artdeco-form-item, fieldset") || errEl.parentElement;
      if (!container) continue;

      const alreadyIncluded = invalidInputs.some(inp => container.contains(inp) || inp.contains(container));
      if (!alreadyIncluded) {
        const radioGroup = container.querySelector("fieldset[role='radiogroup'], [role='radiogroup'], fieldset:has(input[type='radio']), fieldset:has([role='radio'])");
        if (radioGroup && visible(radioGroup)) {
          const anyChecked = radioGroup.querySelector("input[type='radio']:checked, [role='radio'][aria-checked='true']");
          if (!anyChecked) {
            invalidInputs.push(radioGroup);
          }
        }
      }
    }

    // Deduplicate invalid inputs
    const uniqueInputs = [];
    const seen = new Set();
    for (const inp of invalidInputs) {
      if (!seen.has(inp)) {
        seen.add(inp);
        uniqueInputs.push(inp);
      }
    }

    return uniqueInputs.map(input => {
      const isRadioGroup = input.matches("fieldset[role='radiogroup'], [role='radiogroup']") || input.matches("fieldset:has(input[type='radio']), fieldset:has([role='radio'])");
      const isRadioInput = input.type === "radio" || input.getAttribute("role") === "radio";

      // Resolve accessible label
      const ids = (input.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean);
      const labelledBy = ids.map(id => document.getElementById(id)?.innerText || "").join(" ").trim();
      const labelEl = input.id ? document.querySelector(`label[for="${CSS.escape(input.id)}"]`) : null;
      const closestLabel = input.closest("label");
      const legend = input.closest("fieldset")?.querySelector("legend")?.innerText || (input.tagName === "FIELDSET" ? input.querySelector("legend")?.innerText : "") || "";
      const groupHeading = isRadioGroup ? (input.querySelector("h1, h2, h3, h4, h5, h6, [role='heading'], [class*='title'], [class*='label']")?.innerText || "") : "";
      const ariaLabel = input.getAttribute("aria-label") || "";
      const fieldLabel = (labelledBy || ariaLabel || labelEl?.innerText || closestLabel?.innerText || legend || groupHeading || input.getAttribute("name") || input.id || "").replace(/\s+/g, " ").trim();

      // Find error message text
      let errorMessage = "";
      const describedBy = (input.getAttribute("aria-describedby") || "").split(/\s+/).filter(Boolean);
      for (const id of describedBy) {
        const el = document.getElementById(id);
        if (el && visible(el)) {
          const text = (el.innerText || "").replace(/\s+/g, " ").trim();
          if (text) {
            errorMessage = text;
            break;
          }
        }
      }
      if (!errorMessage) {
        let container = input.parentElement;
        for (let depth = 0; container && container !== root && depth < 6; depth++, container = container.parentElement) {
          for (const sel of errorSelectors) {
            const el = container.querySelector(sel);
            if (el && visible(el)) {
              const text = (el.innerText || "").replace(/\s+/g, " ").trim();
              if (text && text.length < 300) { errorMessage = text; break; }
            }
          }
          if (errorMessage) break;
        }
      }

      // Find helper text (e.g. "Example: 45")
      let helperText = "";
      for (const id of describedBy) {
        const el = document.getElementById(id);
        if (el && visible(el)) {
          const text = (el.innerText || "").replace(/\s+/g, " ").trim();
          if (text && text !== errorMessage) {
            helperText = text;
            break;
          }
        }
      }
      if (!helperText) {
        let container = input.parentElement;
        for (let depth = 0; container && container !== root && depth < 6; depth++, container = container.parentElement) {
          for (const sel of helperSelectors) {
            const el = container.querySelector(sel);
            if (el && visible(el)) {
              const text = (el.innerText || "").replace(/\s+/g, " ").trim();
              if (text && text !== errorMessage) {
                helperText = text;
                break;
              }
            }
          }
          if (helperText) break;
        }
      }
      if (!helperText && input.placeholder) {
        helperText = input.placeholder;
      }

      // Constraints
      const constraints = {};
      if (input.min !== undefined && input.min !== "") constraints.min = Number(input.min);
      if (input.max !== undefined && input.max !== "") constraints.max = Number(input.max);
      if (Number(input.maxLength) > 0) constraints.maxLength = Number(input.maxLength);
      if (input.pattern) constraints.pattern = input.pattern;

      // Available options and current value
      let availableOptions = [];
      let currentValue = "";
      let resolvedInputType = input.getAttribute("type") || input.getAttribute("role") || input.tagName.toLowerCase();

      if (input.tagName === "SELECT") {
        availableOptions = Array.from(input.options).map(o => o.textContent.trim()).filter(Boolean);
        currentValue = input.options[input.selectedIndex]?.textContent?.trim() || input.value || "";
      } else if (isRadioGroup) {
        resolvedInputType = "radio";
        const radios = Array.from(input.querySelectorAll("[role='radio'], input[type='radio']"));
        availableOptions = radios.map(r => {
          const rIds = (r.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean);
          const rLabelledBy = rIds.map(id => document.getElementById(id)?.innerText || "").join(" ").trim();
          const rParentLabel = r.closest("label")?.innerText || "";
          return (r.getAttribute("aria-label") || rLabelledBy || rParentLabel || r.innerText || r.value || "").replace(/\s+/g, " ").trim();
        }).filter(Boolean);
        const checkedRadio = radios.find(r => r.checked || r.getAttribute("aria-checked") === "true");
        if (checkedRadio) {
          const rIds = (checkedRadio.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean);
          const rLabelledBy = rIds.map(id => document.getElementById(id)?.innerText || "").join(" ").trim();
          const rParentLabel = checkedRadio.closest("label")?.innerText || "";
          currentValue = (checkedRadio.getAttribute("aria-label") || rLabelledBy || rParentLabel || checkedRadio.innerText || checkedRadio.value || "").replace(/\s+/g, " ").trim();
        } else {
          currentValue = "";
        }
      } else if (isRadioInput) {
        resolvedInputType = "radio";
        currentValue = input.checked ? (input.value || "checked") : "";
        const group = input.closest("[role='radiogroup'], fieldset");
        if (group) {
          const radios = Array.from(group.querySelectorAll("[role='radio'], input[type='radio']"));
          availableOptions = radios.map(r => {
            const rIds = (r.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean);
            const rLabelledBy = rIds.map(id => document.getElementById(id)?.innerText || "").join(" ").trim();
            const rParentLabel = r.closest("label")?.innerText || "";
            return (r.getAttribute("aria-label") || rLabelledBy || rParentLabel || r.innerText || r.value || "").replace(/\s+/g, " ").trim();
          }).filter(Boolean);
        }
      } else if (input.type === "checkbox") {
        currentValue = input.checked ? "checked" : "unchecked";
        availableOptions = ["Yes", "No"];
      } else {
        currentValue = input.value || input.getAttribute("value") || "";
      }

      // Input ID and Name
      let inputId = input.id || "";
      let inputName = input.getAttribute("name") || "";
      if (isRadioGroup && !inputId && !inputName) {
        const firstRadio = input.querySelector("[role='radio'], input[type='radio']");
        if (firstRadio) {
          inputId = firstRadio.id || input.id || "";
          inputName = firstRadio.getAttribute("name") || input.getAttribute("name") || "";
        }
      }

      return {
        fieldLabel,
        currentValue,
        errorMessage: errorMessage || "Validation error",
        helperText,
        inputType: resolvedInputType,
        inputId,
        inputName,
        constraints,
        availableOptions
      };
    });
  }).catch(() => []);
}

// ─── LLM correction ──────────────────────────────────────────────────────────

/**
 * Build an inline correction prompt.
 * Supplies field details, helper text, constraints, options, application config,
 * and resume context to give Qwen full verified context.
 */
function buildCorrectionPrompt(fieldContext, applicationConfig, resume) {
  const appStr = JSON.stringify(applicationConfig || {}, null, 2);
  const optionsStr = fieldContext.availableOptions && fieldContext.availableOptions.length
    ? JSON.stringify(fieldContext.availableOptions, null, 2)
    : "None";
  const constraintsStr = Object.keys(fieldContext.constraints || {}).length
    ? JSON.stringify(fieldContext.constraints, null, 2)
    : "None";
  const helperTextStr = fieldContext.helperText || "None";
  const resumeStr = typeof resume === "string" && resume.trim()
    ? resume.trim().slice(0, 3000)
    : "None provided";

  return `You are a form-field format corrector for an automated job application portal.

The candidate's configured answer or input was rejected by the portal due to a FORMAT or VALIDATION error.
Your task: produce a corrected value that satisfies the control constraints and validation rules while strictly preserving candidate truth.

Rules:
- Preserve the candidate's meaning and verified facts. Do NOT invent or hallucinate new facts.
- If the question asks for notice period or duration in days (e.g. "notice period in days", helper "Example: 45") and the current value is "90 days", output ONLY the integer digits (e.g. 90).
- If the question is an option selection (radio/select/checkbox) with AVAILABLE OPTIONS provided (e.g. ["Yes", "No"]), select the exact matching option string that reflects candidate preferences and facts.
- For commute/relocation willingness: if candidate is willing to relocate or based locally, choose "Yes".
- Return ONLY valid JSON with keys "correctedAnswer" (string or number) and "confidence" (0.0–1.0).
- If you cannot safely correct without guessing unknown candidate facts, return { "correctedAnswer": null, "confidence": 0 }.

FIELD LABEL: ${fieldContext.fieldLabel}
CONTROL TYPE: ${fieldContext.inputType}
CURRENT VALUE (rejected): ${fieldContext.currentValue || "(empty / unselected)"}
VALIDATION ERROR: ${fieldContext.errorMessage}
HELPER TEXT / SUBTEXT: ${helperTextStr}
CONSTRAINTS: ${constraintsStr}
AVAILABLE OPTIONS: ${optionsStr}

CANDIDATE CONFIGURATION (source of truth):
${appStr}

CANDIDATE RESUME SUMMARY:
${resumeStr}

Return JSON only:
{ "correctedAnswer": "<corrected value or null>", "confidence": 0.95 }`;
}

/**
 * Ask Qwen to suggest a reformatted answer for a single field.
 *
 * @param {object} fieldContext - one entry from detectValidationErrors()
 * @param {{ applicationConfig?: object, llmConfig?: object, resume?: string, fetchImpl?: Function }} options
 * @returns {Promise<{ correctedAnswer: string|number|null, confidence: number, needsUserInput: boolean }>}
 */
async function requestValidationCorrection(fieldContext, options = {}) {
  const context = getUserContext();
  const activeLlmConfig = options.llmConfig || context.llmConfig;
  const applicationConfig = options.applicationConfig || context.applicationConfig;
  const resume = options.resume !== undefined ? options.resume : context.resume;
  const activeFetch = options.fetchImpl || globalThis.fetch;

  if (!activeLlmConfig.enabled) {
    return { correctedAnswer: null, confidence: 0, needsUserInput: true, reason: "LLM disabled" };
  }

  const prompt = buildCorrectionPrompt(fieldContext, applicationConfig, resume);

  let raw;
  try {
    raw = await callQwen(prompt, { config: activeLlmConfig, fetchImpl: activeFetch });
  } catch (err) {
    return { correctedAnswer: null, confidence: 0, needsUserInput: true, reason: `LLM call failed: ${err.message}` };
  }

  if (!raw || typeof raw !== "object") {
    return { correctedAnswer: null, confidence: 0, needsUserInput: true, reason: "LLM response was not a valid JSON object" };
  }

  const correctedAnswer = raw.correctedAnswer ?? null;
  const confidence = typeof raw.confidence === "number" ? raw.confidence : 0;

  if (correctedAnswer === null || correctedAnswer === "") {
    return { correctedAnswer: null, confidence, needsUserInput: true, reason: "LLM could not safely reformat the answer" };
  }

  // Validate against control type + available options
  const inputType = fieldContext.inputType || "text";
  const availableOptions = fieldContext.availableOptions || [];
  const validation = validateAnswerAgainstControl(correctedAnswer, inputType, availableOptions);
  if (!validation.valid) {
    return {
      correctedAnswer: null,
      confidence: 0,
      needsUserInput: true,
      reason: `LLM correction did not satisfy control validation: ${validation.reason}`
    };
  }

  return {
    correctedAnswer: validation.answer,
    confidence,
    needsUserInput: false
  };
}

// ─── DOM application ──────────────────────────────────────────────────────────

/**
 * Apply a corrected answer to a specific field in the dialog.
 * Works for: text/number inputs, select, radio, textarea.
 *
 * @param {import('playwright').Locator} dialog
 * @param {object} error - entry from detectValidationErrors()
 * @param {string|number} correctedAnswer
 * @returns {Promise<boolean>} true if applied
 */
async function applyCorrectedAnswer(dialog, error, correctedAnswer) {
  const { inputId, inputName, inputType, availableOptions, fieldLabel } = error;
  const valueStr = String(correctedAnswer);

  // Build a targeted locator
  let target = null;
  if (inputId) {
    const loc = dialog.locator(`#${escapeId(inputId)}`);
    if (await loc.count().catch(() => 0) > 0) target = loc.first();
  }
  if (!target && inputName) {
    const loc = dialog.locator(`[name="${escapeId(inputName)}"]`);
    if (await loc.count().catch(() => 0) > 0) target = loc.first();
  }
  if (!target && fieldLabel) {
    const fieldsetLoc = dialog.locator(`fieldset:has(legend:has-text("${fieldLabel.slice(0, 30)}")), [role='radiogroup']:has-text("${fieldLabel.slice(0, 30)}")`);
    if (await fieldsetLoc.count().catch(() => 0) > 0) target = fieldsetLoc.first();
  }

  if (!target) return false;
  if (!await target.isVisible().catch(() => false)) return false;

  const type = String(inputType || "").toLowerCase();

  try {
    if (type === "select") {
      const option = availableOptions.find(o =>
        o.toLowerCase() === valueStr.toLowerCase() || o === valueStr
      ) || valueStr;
      await target.selectOption({ label: option }).catch(() =>
        target.selectOption(valueStr)
      );
    } else if (type === "radio" || type === "radio_group" || type === "radiogroup") {
      // Find matching radio within ancestor radiogroup/fieldset, or within target itself
      let group = target.locator("xpath=ancestor-or-self::*[@role='radiogroup' or self::fieldset][1]");
      let radios = group.locator("[role='radio'], input[type='radio']");
      let rCount = await radios.count().catch(() => 0);
      if (!rCount) {
        radios = target.locator("[role='radio'], input[type='radio']");
        rCount = await radios.count().catch(() => 0);
      }
      if (!rCount && inputName) {
        radios = dialog.locator(`input[type='radio'][name="${escapeId(inputName)}"], [role='radio'][name="${escapeId(inputName)}"]`);
        rCount = await radios.count().catch(() => 0);
      }

      for (let i = 0; i < rCount; i++) {
        const radio = radios.nth(i);
        const label = await radio.evaluate(el => {
          const ids = (el.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean);
          const labelledBy = ids.map(id => document.getElementById(id)?.innerText || "").join(" ").trim();
          const parentLabel = el.closest("label")?.innerText || "";
          return (
            el.getAttribute("aria-label") ||
            labelledBy ||
            parentLabel ||
            el.innerText ||
            el.value || ""
          ).replace(/\s+/g, " ").trim();
        }).catch(() => "");

        const isMatch = label.toLowerCase() === valueStr.toLowerCase()
          || label === valueStr
          || (valueStr.toLowerCase() === "yes" && /^yes\b/i.test(label))
          || (valueStr.toLowerCase() === "no" && /^no\b/i.test(label));

        if (isMatch) {
          const isRoleRadio = await radio.evaluate(el => el.getAttribute("role") === "radio").catch(() => false);
          if (isRoleRadio) {
            await radio.click().catch(() => {});
            const isChecked = await radio.evaluate(el => el.getAttribute("aria-checked") === "true").catch(() => false);
            if (!isChecked) {
              const inner = radio.locator("input[type='radio'], label, p").first();
              if (await inner.count().catch(() => 0) > 0) {
                await inner.click({ force: true }).catch(() => {});
              } else {
                await radio.evaluate(el => el.click()).catch(() => {});
              }
            }
          } else {
            await radio.check().catch(async () => {
              await radio.click().catch(() => {});
            });
          }
          return true;
        }
      }
      return false;
    } else {
      // text, number, textarea, contenteditable
      await target.fill(valueStr);
      await target.dispatchEvent("input");
      await target.dispatchEvent("change");
    }
    return true;
  } catch {
    return false;
  }
}

// ─── Main recovery function ───────────────────────────────────────────────────

/**
 * Attempt to recover all current validation errors in the dialog.
 *
 * For each invalid field:
 *   1. Ask Qwen for a corrected format.
 *   2. Apply the correction.
 *   3. Re-read the field and re-check for [aria-invalid="true"] and visible error messages.
 *   4. Repeat up to maxAttempts times.
 *
 * @param {import('playwright').Page} page
 * @param {import('playwright').Locator} dialog
 * @param {object} [recoveryOptions]
 * @param {number}   [recoveryOptions.maxAttempts]       per-field retry limit (default 2)
 * @param {object}   [recoveryOptions.applicationConfig]
 * @param {object}   [recoveryOptions.llmConfig]
 * @param {string}   [recoveryOptions.resume]
 * @param {Function} [recoveryOptions.fetchImpl]
 * @returns {Promise<{
 *   allRecovered: boolean,
 *   corrections: Array<{ fieldLabel: string, originalValue: string, correctedAnswer: string|number, applied: boolean, verified: boolean }>,
 *   remainingErrors: Array<object>,
 *   exhausted: boolean,
 *   needsUserInput: boolean
 * }>}
 */
async function recoverValidationErrors(page, dialog, recoveryOptions = {}) {
  const maxAttempts = recoveryOptions.maxAttempts ?? MAX_RECOVERY_ATTEMPTS;
  const corrections = [];
  const attemptedFields = new Set();

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const errors = await detectValidationErrors(dialog);
    if (!errors.length) break;

    let anyProgress = false;

    for (const error of errors) {
      const fieldKey = error.inputId || error.inputName || error.fieldLabel;

      // Count attempts per field
      const attemptKey = `${fieldKey}:${attempt}`;
      if (attemptedFields.has(attemptKey)) continue;
      attemptedFields.add(attemptKey);

      console.log(`[VALIDATION_ERROR_DETECTED] Field: "${error.fieldLabel}" | Error: "${error.errorMessage}" | Current: "${error.currentValue}"`);

      console.log(`[LLM_CORRECTION_REQUESTED] Field: "${error.fieldLabel}" (attempt ${attempt + 1}/${maxAttempts})`);
      const correction = await requestValidationCorrection(error, {
        applicationConfig: recoveryOptions.applicationConfig,
        llmConfig: recoveryOptions.llmConfig,
        resume: recoveryOptions.resume,
        fetchImpl: recoveryOptions.fetchImpl
      });

      if (correction.needsUserInput || correction.correctedAnswer === null) {
        console.log(`[VALIDATION_RECOVERY_EXHAUSTED] Field: "${error.fieldLabel}" | Reason: ${correction.reason || "LLM declined to correct"}`);
        corrections.push({
          fieldLabel: error.fieldLabel,
          originalValue: error.currentValue,
          correctedAnswer: null,
          applied: false,
          verified: false,
          reason: correction.reason || "LLM declined"
        });
        continue;
      }

      const applied = await applyCorrectedAnswer(dialog, error, correction.correctedAnswer);
      if (!applied) {
        console.log(`[VALIDATION_RECOVERY_EXHAUSTED] Field: "${error.fieldLabel}" | Reason: Could not apply corrected answer to DOM`);
        corrections.push({
          fieldLabel: error.fieldLabel,
          originalValue: error.currentValue,
          correctedAnswer: correction.correctedAnswer,
          applied: false,
          verified: false,
          reason: "DOM application failed"
        });
        continue;
      }

      // Brief settle time
      await page.waitForTimeout(300);

      // Verify the field is no longer invalid
      const stillInvalid = await dialog.evaluate((root, { inputId, inputName }) => {
        const el = inputId
          ? root.querySelector(`#${CSS.escape(inputId)}`)
          : inputName
            ? root.querySelector(`[name="${CSS.escape(inputName)}"]`)
            : null;
        if (!el) return false;
        if (el.getAttribute("aria-invalid") === "true") return true;

        // For radio groups, verify that at least one option is selected
        const isRadioGroup = el.matches("fieldset[role='radiogroup'], [role='radiogroup'], fieldset:has(input[type='radio']), fieldset:has([role='radio'])");
        if (isRadioGroup) {
          const anyChecked = el.querySelector("input[type='radio']:checked, [role='radio'][aria-checked='true']");
          return !anyChecked;
        }

        return false;
      }, { inputId: error.inputId, inputName: error.inputName }).catch(() => true);

      const verified = !stillInvalid;
      if (verified) {
        console.log(`[ANSWER_FORMAT_CORRECTED] Field: "${error.fieldLabel}" | "${error.currentValue}" → "${correction.correctedAnswer}"`);
      }

      corrections.push({
        fieldLabel: error.fieldLabel,
        originalValue: error.currentValue,
        correctedAnswer: correction.correctedAnswer,
        applied: true,
        verified,
        reason: verified ? undefined : "Field still marked invalid after correction"
      });

      if (verified) anyProgress = true;
    }

    if (!anyProgress) break; // No progress; don't loop forever
  }

  // Final check
  const remainingErrors = await detectValidationErrors(dialog);
  const allRecovered = remainingErrors.length === 0;
  const exhausted = !allRecovered;
  const needsUserInput = exhausted;

  if (allRecovered) {
    console.log("[VALIDATION_RECOVERY_SUCCEEDED] All validation errors resolved.");
  } else {
    console.log(`[VALIDATION_RECOVERY_EXHAUSTED] ${remainingErrors.length} error(s) remain after ${maxAttempts} attempt(s).`);
  }

  return { allRecovered, corrections, remainingErrors, exhausted, needsUserInput };
}

module.exports = {
  detectValidationErrors,
  requestValidationCorrection,
  applyCorrectedAnswer,
  recoverValidationErrors,
  MAX_RECOVERY_ATTEMPTS
};
