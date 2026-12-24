const questionMapper = require("../question-mapper");

const VALID_STATUSES = Object.freeze(new Set([
  "resolved",
  "uncertain",
  "unsupported",
  "invalid_response"
]));

const VALID_ANSWER_TYPES = Object.freeze(new Set([
  "number",
  "string",
  "boolean",
  "array",
  "null"
]));

function validateResolutionResponse(response) {
  if (!response || typeof response !== "object" || Array.isArray(response)) {
    return {
      valid: false,
      status: "invalid_response",
      reason: "Response must be a non-null JSON object."
    };
  }

  const status = String(response.status || "").toLowerCase().trim();
  if (!VALID_STATUSES.has(status)) {
    return {
      valid: false,
      status: "invalid_response",
      reason: `Response status '${response.status}' is not one of: ${[...VALID_STATUSES].join(", ")}.`
    };
  }

  const confidence = typeof response.confidence === "number"
    ? response.confidence
    : typeof response.confidence === "string" && /^\d+(?:\.\d+)?$/.test(response.confidence.trim())
      ? Number(response.confidence)
      : NaN;

  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    return {
      valid: false,
      status: "invalid_response",
      reason: `Confidence value '${response.confidence}' must be a finite number between 0.0 and 1.0.`
    };
  }

  const rawAnswerType = response.answerType !== undefined && response.answerType !== null
    ? String(response.answerType).toLowerCase().trim()
    : null;

  if (rawAnswerType && !VALID_ANSWER_TYPES.has(rawAnswerType)) {
    return {
      valid: false,
      status: "invalid_response",
      reason: `answerType '${response.answerType}' must be one of: ${[...VALID_ANSWER_TYPES].join(", ")}.`
    };
  }

  const canonicalQuestionId = response.canonicalQuestionId !== undefined && response.canonicalQuestionId !== null
    ? String(response.canonicalQuestionId).trim()
    : null;

  const reason = typeof response.reason === "string" ? response.reason.trim() : "";
  const evidence = Array.isArray(response.evidence)
    ? response.evidence.map(e => String(e || "").trim()).filter(Boolean)
    : [];

  const matchedOption = response.matchedOption !== undefined && response.matchedOption !== null
    ? String(response.matchedOption).trim()
    : null;

  const answer = response.answer;

  if (status === "resolved") {
    if (answer === undefined || answer === null || answer === "") {
      return {
        valid: false,
        status: "invalid_response",
        reason: "Status is 'resolved' but no answer value was provided."
      };
    }

    if (rawAnswerType === "number") {
      const num = typeof answer === "number" ? answer : Number(answer);
      if (!Number.isFinite(num)) {
        return {
          valid: false,
          status: "invalid_response",
          reason: `answer '${answer}' cannot be parsed as number for answerType 'number'.`
        };
      }
    } else if (rawAnswerType === "boolean") {
      if (typeof answer !== "boolean" && !/^(true|false|yes|no)$/i.test(String(answer).trim())) {
        return {
          valid: false,
          status: "invalid_response",
          reason: `answer '${answer}' cannot be parsed as boolean for answerType 'boolean'.`
        };
      }
    } else if (rawAnswerType === "array") {
      if (!Array.isArray(answer)) {
        return {
          valid: false,
          status: "invalid_response",
          reason: `answer '${answer}' must be an array for answerType 'array'.`
        };
      }
    }
  }

  return {
    valid: true,
    result: {
      status,
      canonicalQuestionId,
      answerType: rawAnswerType,
      answer: status === "resolved" ? answer : null,
      matchedOption,
      confidence,
      evidence,
      reason
    }
  };
}

function extractRelevantConfig(question, applicationConfig = {}) {
  const text = String(question || "").toLowerCase();
  const answers = applicationConfig.answers || {};
  const relevantFacts = {};

  // Experience & Technologies
  if (/experience|\byears?\b|yrs|skill|stack|technology|developer|engineer|fullstack|programming/i.test(text)) {
    if (answers.experience?.totalYears !== undefined && answers.experience?.totalYears !== null) {
      relevantFacts.totalExperienceYears = answers.experience.totalYears;
    }
    const tech = answers.experience?.technologies || {};
    const configuredTech = {};
    for (const [name, val] of Object.entries(tech)) {
      if (val !== undefined && val !== null) {
        configuredTech[name] = val;
      }
    }
    relevantFacts.configuredTechnologies = configuredTech;
  }

  // Salary / CTC
  if (/salary|ctc|compensation|remuneration|pay|earning|inr|package/i.test(text)) {
    if (answers.salary?.currentCTC !== undefined) relevantFacts.currentCTC = answers.salary.currentCTC;
    if (answers.salary?.expectedCTC !== undefined) relevantFacts.expectedCTC = answers.salary.expectedCTC;
    if (answers.salary?.currency !== undefined) relevantFacts.currency = answers.salary.currency;
  }

  // Notice Period & Availability
  if (/notice|lwd|last working day|joining|serving|available to start|how soon|join/i.test(text)) {
    if (answers.noticePeriod) {
      relevantFacts.noticePeriod = {
        days: answers.noticePeriod.days,
        months: answers.noticePeriod.months,
        servingNoticePeriod: answers.noticePeriod.servingNoticePeriod,
        lastWorkingDay: answers.noticePeriod.lastWorkingDay
      };
    }
  }

  // Location, Relocation, Commute
  if (/location|relocat|city|cities|live|living|residing|residence|place|wfh|remote|hybrid|commute|office/i.test(text)) {
    if (answers.contact?.currentLocation) relevantFacts.currentLocation = answers.contact.currentLocation;
    if (answers.workPreferences?.willingToRelocate !== undefined) {
      relevantFacts.willingToRelocate = answers.workPreferences.willingToRelocate;
    }
    if (Array.isArray(answers.relocation?.locations)) {
      relevantFacts.relocationLocations = answers.relocation.locations;
    }
  }

  // Shift preferences
  if (/shift|night|rotational/i.test(text)) {
    if (answers.workPreferences?.nightShift !== undefined) {
      relevantFacts.nightShift = answers.workPreferences.nightShift;
    }
    if (answers.workPreferences?.rotationalShift !== undefined) {
      relevantFacts.rotationalShift = answers.workPreferences.rotationalShift;
    }
  }

  // Work Authorization
  if (/authoriz|visa|citizenship|eligible to work/i.test(text)) {
    if (answers.workPreferences?.workAuthorization) {
      relevantFacts.workAuthorization = answers.workPreferences.workAuthorization;
    }
    if (answers.workPreferences?.visaSponsorshipRequired !== undefined) {
      relevantFacts.visaSponsorshipRequired = answers.workPreferences.visaSponsorshipRequired;
    }
  }

  // Certifications
  if (/certif|azure/i.test(text)) {
    if (answers.certifications?.azure !== undefined) {
      relevantFacts.azureCertified = answers.certifications.azure;
    }
  }

  // Travel for interview
  if (/travel|interview|face to face/i.test(text)) {
    if (answers.workPreferences?.willingToTravelForInterview !== undefined) {
      relevantFacts.willingToTravelForInterview = answers.workPreferences.willingToTravelForInterview;
    }
  }

  // If facts are still completely empty, provide basic profile overview
  if (Object.keys(relevantFacts).length === 0) {
    if (answers.experience?.totalYears !== undefined) relevantFacts.totalExperienceYears = answers.experience.totalYears;
    if (answers.contact?.currentLocation) relevantFacts.currentLocation = answers.contact.currentLocation;
    if (answers.noticePeriod?.days !== undefined) relevantFacts.noticePeriodDays = answers.noticePeriod.days;
  }

  return relevantFacts;
}

function verifyGroundedAnswer(resolutionResult, relevantFacts, applicationConfig = {}) {
  if (resolutionResult.status !== "resolved") {
    return resolutionResult;
  }

  const answers = applicationConfig.answers || {};
  const canonicalId = resolutionResult.canonicalQuestionId || "";

  // 1. Skill experience verification
  if (canonicalId.startsWith("years_experience_skill_") || canonicalId === "skill_experience_years") {
    const techMap = answers.experience?.technologies || {};
    // Extract skill from canonicalId or evidence/reason
    const skillName = canonicalId.replace(/^years_experience_skill_/i, "").trim();
    let foundKey = null;
    if (skillName && skillName !== "skill_experience_years") {
      foundKey = Object.keys(techMap).find(k =>
        questionMapper.normalizedTechnologyExperienceName(k) === questionMapper.normalizedTechnologyExperienceName(skillName)
      );
    }

    if (!foundKey) {
      // Check if evidence mentions a configured technology
      for (const k of Object.keys(techMap)) {
        if (techMap[k] !== undefined && techMap[k] !== null &&
            (resolutionResult.reason?.toLowerCase().includes(k.toLowerCase()) ||
             resolutionResult.evidence?.some(e => e.toLowerCase().includes(k.toLowerCase())))) {
          foundKey = k;
          break;
        }
      }
    }

    if (!foundKey) {
      return {
        status: "unsupported",
        canonicalQuestionId: canonicalId,
        confidence: resolutionResult.confidence,
        reason: "The requested skill is not configured in technology-specific experience facts.",
        evidence: resolutionResult.evidence
      };
    }

    const expectedVal = techMap[foundKey];
    if (expectedVal === undefined || expectedVal === null) {
      return {
        status: "unsupported",
        canonicalQuestionId: canonicalId,
        confidence: resolutionResult.confidence,
        reason: `Experience with '${foundKey}' is not explicitly configured in application facts.`,
        evidence: resolutionResult.evidence
      };
    }

    const numericAnswer = Number(resolutionResult.answer);
    if (!Number.isFinite(numericAnswer) || numericAnswer !== Number(expectedVal)) {
      return {
        status: "uncertain",
        canonicalQuestionId: canonicalId,
        confidence: resolutionResult.confidence,
        reason: `Proposed answer '${resolutionResult.answer}' does not match configured value '${expectedVal}' for '${foundKey}'.`,
        evidence: resolutionResult.evidence
      };
    }
  }

  // 2. Total experience verification
  if (canonicalId === "total_experience_years" || canonicalId === "total_work_experience") {
    const total = answers.experience?.totalYears;
    if (total === undefined || total === null) {
      return {
        status: "unsupported",
        reason: "Total experience is not configured in application facts.",
        confidence: resolutionResult.confidence
      };
    }
    if (Number(resolutionResult.answer) !== Number(total)) {
      return {
        status: "uncertain",
        reason: `Proposed total experience '${resolutionResult.answer}' does not match configured '${total}'.`,
        confidence: resolutionResult.confidence
      };
    }
  }

  // 3. Notice period verification
  if (canonicalId === "notice_period_days") {
    const days = answers.noticePeriod?.days;
    if (days !== undefined && Number(resolutionResult.answer) !== Number(days)) {
      return {
        status: "uncertain",
        reason: `Proposed notice period '${resolutionResult.answer}' does not match configured '${days}' days.`,
        confidence: resolutionResult.confidence
      };
    }
  }

  // 4. Current location verification
  if (canonicalId === "current_location") {
    const loc = answers.contact?.currentLocation || answers.contact?.location;
    if (loc && !String(resolutionResult.answer).toLowerCase().includes(String(loc).toLowerCase())) {
      return {
        status: "uncertain",
        reason: `Proposed location '${resolutionResult.answer}' does not match configured '${loc}'.`,
        confidence: resolutionResult.confidence
      };
    }
  }

  return resolutionResult;
}

function buildPromptPayload({
  question,
  controlType = "text",
  options = [],
  relevantFacts = {}
}) {
  const normOptions = Array.isArray(options)
    ? options.map(o => typeof o === "string" ? o : o?.label || o?.value || String(o)).filter(Boolean)
    : [];

  const systemInstructions = [
    "You are an expert Job Application Answer Resolver.",
    "Your objective is to classify and answer the user's application question using ONLY the provided verified facts.",
    "STRICT SAFETY & GROUNDING RULES:",
    "1. You must return ONLY one valid JSON object conforming to the required schema.",
    "2. Use ONLY the user's configured facts provided below. Never invent, extrapolate, or guess facts.",
    "3. Never substitute total professional experience for specific technology experience unless the question is explicitly asking for total experience.",
    "4. If a question asks for a skill, tool, or certification not present in the configured facts, return status 'unsupported' or 'uncertain'. Never return a made-up answer.",
    "5. For multiple-choice, dropdown, or radio questions, match the answer to the exact option label provided in availableOptions if one unambiguously represents the fact. If none match, return status 'uncertain'.",
    "6. For numeric questions (e.g. experience years), answer with the exact configured number.",
    "7. For sensitive legal, consent, military, or declaration questions without explicit configured approval, return status 'unsupported'.",
    "",
    "JSON RESPONSE SCHEMA:",
    "{",
    '  "status": "resolved" | "uncertain" | "unsupported" | "invalid_response",',
    '  "canonicalQuestionId": string | null,',
    '  "answerType": "number" | "string" | "boolean" | "array" | null,',
    '  "answer": <value conforming to answerType, or null if not resolved>,',
    '  "matchedOption": string | null,',
    '  "confidence": number between 0.0 and 1.0,',
    '  "evidence": string[],',
    '  "reason": string',
    "}"
  ].join("\n");

  const userContent = [
    `QUESTION: ${String(question || "").trim()}`,
    `CONTROL TYPE: ${String(controlType || "text")}`,
    `AVAILABLE OPTIONS: ${normOptions.length > 0 ? JSON.stringify(normOptions) : "None (Free-form / text)"}`,
    `CONFIGURED FACTS: ${JSON.stringify(relevantFacts, null, 2)}`
  ].join("\n\n");

  return { systemInstructions, userContent };
}

module.exports = {
  VALID_STATUSES,
  VALID_ANSWER_TYPES,
  validateResolutionResponse,
  extractRelevantConfig,
  verifyGroundedAnswer,
  buildPromptPayload
};
