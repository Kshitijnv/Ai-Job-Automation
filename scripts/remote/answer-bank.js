"use strict";

// Phone answer bank.
//
// Answers typed on the phone are stored in config/application.json under
// answers.phoneAnswers = [{ id, question, variants: [...], answer, answeredAt }].
// A mirror copy is kept in output/phone-answers-backup.json, because the config UI
// (run-config-ui.bat) rebuilds application.json from its form and would drop the
// section; restoreIfMissing() puts it back.
//
// install() wraps semanticResolver.resolveSemanticAnswer inside the current process
// only (same technique as scripts/naukri/search/answer-overrides.js), so a recruiter
// question whose normalized text exactly matches a saved variant is answered from the
// bank. Exact match only: "years in Java" must never answer "years in JavaScript".

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..");
const APPLICATION_FILE = path.join(ROOT, "config", "application.json");
const MIRROR_FILE = path.join(ROOT, "output", "phone-answers-backup.json");
const BACKUP_DIR = path.join(ROOT, "output", "backups", "application-json");
const MAX_BACKUPS = 20;

function normalizeQuestion(text) {
  return String(text || "")
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}#+.]+/gu, " ")
    .replace(/\.(?![\p{L}\p{N}])/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function readApplication() {
  return JSON.parse(fs.readFileSync(APPLICATION_FILE, "utf8"));
}

function backupApplication() {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  fs.copyFileSync(APPLICATION_FILE, path.join(BACKUP_DIR, `application.${stamp}.json`));
  const old = fs.readdirSync(BACKUP_DIR).filter(name => name.endsWith(".json")).sort();
  for (const name of old.slice(0, Math.max(0, old.length - MAX_BACKUPS))) {
    fs.unlinkSync(path.join(BACKUP_DIR, name));
  }
}

function writeJsonAtomic(filePath, value) {
  const tempPath = `${filePath}.tmp`;
  fs.writeFileSync(tempPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  JSON.parse(fs.readFileSync(tempPath, "utf8")); // never replace the file with broken JSON
  fs.renameSync(tempPath, filePath);
}

function readMirror() {
  try {
    const data = JSON.parse(fs.readFileSync(MIRROR_FILE, "utf8"));
    return Array.isArray(data.phoneAnswers) ? data.phoneAnswers : [];
  } catch {
    return [];
  }
}

function loadAnswers() {
  const config = readApplication();
  const list = config.answers && Array.isArray(config.answers.phoneAnswers) ? config.answers.phoneAnswers : null;
  return list || readMirror();
}

function saveAnswers(list) {
  const config = readApplication();
  backupApplication();
  config.answers = config.answers || {};
  config.answers.phoneAnswers = list;
  writeJsonAtomic(APPLICATION_FILE, config);
  writeJsonAtomic(MIRROR_FILE, { savedAt: new Date().toISOString(), phoneAnswers: list });
}

// Puts the phone answers back if something (the config UI) rewrote application.json without them.
function restoreIfMissing(log = console.log) {
  try {
    const config = readApplication();
    if (config.answers && Array.isArray(config.answers.phoneAnswers)) return false;
    const mirror = readMirror();
    if (!mirror.length) return false;
    saveAnswers(mirror);
    log(`[Phone answers] Restored ${mirror.length} phone answers into config/application.json.`);
    return true;
  } catch (error) {
    log(`[Phone answers] Could not check/restore phone answers: ${error.message}`);
    return false;
  }
}

function normalizeAnswerValue(raw) {
  if (Array.isArray(raw)) {
    const cleaned = [...new Set(raw.map(v => String(v ?? "").trim()).filter(Boolean))];
    if (!cleaned.length) return "";
    return cleaned.length === 1 ? cleaned[0] : cleaned;
  }
  return String(raw ?? "").trim();
}

// Adds answers (merging variants into an existing entry with the same normalized text).
function addAnswers(items) {
  const list = loadAnswers();
  for (const item of items) {
    const answer = normalizeAnswerValue(item.answer);
    const variants = [...new Set([item.question, ...(item.variants || [])].map(v => String(v || "").trim()).filter(Boolean))];
    const hasAnswer = Array.isArray(answer) ? answer.length > 0 : Boolean(answer);
    if (!hasAnswer || !variants.length) continue;
    const keys = new Set(variants.map(normalizeQuestion));
    const existing = list.find(entry => (entry.variants || [entry.question]).some(v => keys.has(normalizeQuestion(v))));
    if (existing) {
      existing.answer = answer;
      existing.variants = [...new Set([...(existing.variants || []), ...variants])];
      existing.answeredAt = new Date().toISOString();
    } else {
      list.push({
        id: `pa_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
        question: variants[0],
        variants,
        answer,
        answeredAt: new Date().toISOString()
      });
    }
  }
  saveAnswers(list);
  return list;
}

function deleteAnswer(id) {
  const list = loadAnswers();
  const next = list.filter(entry => entry.id !== id);
  if (next.length === list.length) return false;
  saveAnswers(next);
  return true;
}

function buildIndex(list) {
  const index = new Map();
  for (const entry of list) {
    for (const variant of entry.variants || [entry.question]) {
      const key = normalizeQuestion(variant);
      if (key) index.set(key, entry);
    }
  }
  return index;
}

function findAnswer(question, list = loadAnswers()) {
  return buildIndex(list).get(normalizeQuestion(question)) || null;
}

function toResolved(entry) {
  if (Array.isArray(entry.answer)) {
    const choices = entry.answer.map(v => String(v ?? "").trim()).filter(Boolean);
    if (!choices.length) return null;
    const answer = choices.length === 1 ? choices[0] : choices;
    const displayValue = choices.join(", ");
    return {
      status: "RESOLVED",
      intent: "phone_answer",
      answerSource: `answers.phoneAnswers[${entry.id}]`,
      answer,
      displayValue,
      questionType: Array.isArray(answer) ? "multi_select" : "text",
      confidence: 0.99,
      resolver: "phone-answer-bank"
    };
  }
  const text = String(entry.answer).trim();
  const numeric = /^\d+(?:\.\d+)?$/.test(text) ? Number(text) : null;
  return {
    status: "RESOLVED",
    intent: "phone_answer",
    answerSource: `answers.phoneAnswers[${entry.id}]`,
    answer: numeric !== null ? numeric : text,
    displayValue: text,
    questionType: "text",
    confidence: 0.99,
    resolver: "phone-answer-bank"
  };
}

let installed = false;

function install(log = console.log) {
  if (installed) return;
  restoreIfMissing(log);
  const semanticResolver = require("../lib/semantic-resolver");
  const original = semanticResolver.resolveSemanticAnswer;
  semanticResolver.resolveSemanticAnswer = async function resolveWithPhoneAnswers(question, sources = {}, options = {}) {
    let entry = null;
    try {
      entry = findAnswer(question);
    } catch {
      entry = null;
    }
    if (entry) {
      const resolved = toResolved(entry);
      if (resolved) {
        log(`[Phone answers] "${String(question).trim()}" -> ${resolved.displayValue}`);
        return resolved;
      }
    }
    return original.call(this, question, sources, options);
  };
  installed = true;
  log(`[Phone answers] ${loadAnswers().length} saved phone answers active for this run.`);
}

module.exports = {
  normalizeQuestion,
  normalizeAnswerValue,
  toResolved,
  loadAnswers,
  addAnswers,
  deleteAnswer,
  findAnswer,
  restoreIfMissing,
  install,
  APPLICATION_FILE
};
