"use strict";

// Answer rules used ONLY by the Naukri search workflow.
//
// The existing Naukri chatbot engine asks semanticResolver.resolveSemanticAnswer()
// first for every recruiter question. installAnswerOverrides() wraps that function
// inside this process only, so the search workflow can answer questions the shared
// resolver does not cover yet, without editing any existing script:
//   - Current employer / designation / first & last name  (from config/application.json)
//   - CTC: "8" when the question asks in lakhs, otherwise full rupees "8,00,000"
// Anything not matched here falls through to the original resolver unchanged.

const semanticResolver = require("../../lib/semantic-resolver");

const QUESTION_STARTS_YES_NO = /^(?:are|is|do|does|will|would|can|could|have|has)\b/;
const LAKH_UNIT = /\b(?:lakhs?|lacs?|lpa|l\.p\.a\.?)\b/;
const SALARY_WORD = /\b(?:ctc|salary|compensation|remuneration|package|annual pay)\b/;

function normalizeQuestion(question) {
  return String(question || "").toLowerCase().replace(/\s+/g, " ").trim();
}

// Indian digit grouping: 800000 -> "8,00,000", 1250000 -> "12,50,000".
function formatIndianRupees(amount) {
  const digits = String(Math.round(Number(amount)));
  if (digits.length <= 3) return digits;
  const lastThree = digits.slice(-3);
  const rest = digits.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",");
  return `${rest},${lastThree}`;
}

function formatCtcAnswer(lakhs, question) {
  const value = Number(lakhs);
  if (!Number.isFinite(value)) return null;
  return LAKH_UNIT.test(normalizeQuestion(question))
    ? value
    : formatIndianRupees(value * 100000);
}

function resolved(intent, answerSource, answer) {
  return {
    status: "RESOLVED",
    intent,
    answerSource,
    answer,
    displayValue: String(answer),
    questionType: "text",
    confidence: 0.99,
    resolver: "naukri-search-overrides"
  };
}

function nonEmpty(value) {
  return value !== undefined && value !== null && String(value).trim() !== "";
}

function resolveOverride(question, applicationConfig = {}) {
  const text = normalizeQuestion(question);
  if (!text || QUESTION_STARTS_YES_NO.test(text)) return null;
  if (/\b(?:previous|last|former|past)\s+(?:employer|company|organi[sz]ation|designation|ctc|salary)\b/.test(text)) return null;

  const answers = applicationConfig.answers || {};
  const employment = answers.employment || {};
  const personal = answers.personal || {};
  const salary = answers.salary || applicationConfig.salary || {};

  if (/\b(?:last|family) name\b|\bsurname\b/.test(text) && nonEmpty(personal.lastName)) {
    return resolved("last_name", "answers.personal.lastName", personal.lastName);
  }
  if (/\bfirst name\b/.test(text) && nonEmpty(personal.firstName)) {
    return resolved("first_name", "answers.personal.firstName", personal.firstName);
  }
  if (/\b(?:current|present)\s+(?:employer|company|organi[sz]ation)\b|^(?:employer|company) name$/.test(text)
      && nonEmpty(employment.currentEmployer)) {
    return resolved("current_employer", "answers.employment.currentEmployer", employment.currentEmployer);
  }
  if (/\b(?:current|present)\s+(?:designation|job title|role|position)\b|^designation$/.test(text)
      && nonEmpty(employment.currentDesignation)) {
    return resolved("current_designation", "answers.employment.currentDesignation", employment.currentDesignation);
  }

  if (SALARY_WORD.test(text)) {
    if (/\b(?:expected|desired)\b/.test(text) && nonEmpty(salary.expectedCTC)) {
      const answer = formatCtcAnswer(salary.expectedCTC, text);
      if (answer !== null) return resolved("expected_salary", "answers.salary.expectedCTC", answer);
    }
    if (/\b(?:current|present)\b/.test(text) && nonEmpty(salary.currentCTC)) {
      const answer = formatCtcAnswer(salary.currentCTC, text);
      if (answer !== null) return resolved("current_salary", "answers.salary.currentCTC", answer);
    }
  }
  return null;
}

let installed = false;

function installAnswerOverrides() {
  if (installed) return;
  const original = semanticResolver.resolveSemanticAnswer;
  semanticResolver.resolveSemanticAnswer = async function resolveWithSearchOverrides(question, sources = {}, options = {}) {
    const override = resolveOverride(question, sources.applicationConfig || {});
    if (override) return override;
    return original.call(this, question, sources, options);
  };
  installed = true;
}

module.exports = {
  formatIndianRupees,
  formatCtcAnswer,
  resolveOverride,
  installAnswerOverrides
};
