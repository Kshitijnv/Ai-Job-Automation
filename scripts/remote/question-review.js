"use strict";

// Collects the questions Naukri runs could not answer, groups duplicates with Gemini
// (using config/application.json as context) and keeps them for the phone to answer.
//
// State: logs/remote/pending-questions.json
//   questions: { [normalizedKey]: { key, text, jobs: [{jobId,title,company,flow}], firstSeen } }
//   dismissed: [normalizedKey]   (skipped on the phone; never asked again)
//   groups:    [{ id, question, memberKeys, type, suggestedAnswer, suggestionSource, note }]

const fs = require("fs");
const path = require("path");
const answerBank = require("./answer-bank");

const ROOT = path.resolve(__dirname, "..", "..");
const STATE_FILE = path.join(ROOT, "logs", "remote", "pending-questions.json");
const HISTORY_FILES = {
  "naukri-apply": path.join(ROOT, "output", "naukri_application_history.json"),
  "naukri-search": path.join(ROOT, "output", "naukri_search_history.json")
};
const REVIEW_QUEUE_FILE = path.join(ROOT, "output", "review_queue.json");
const REMOTE_CONFIG_FILE = path.join(ROOT, "config", "remote-control.json");
// "gemini-flash-latest" always points at Google's current Flash model, so it does not
// break when a dated model is retired. Override with "geminiModel" in remote-control.json.
const DEFAULT_GEMINI_MODEL = "gemini-flash-latest";
// Tried in order when the model is busy (429/503) or retired (404).
const FALLBACK_GEMINI_MODELS = ["gemini-flash-lite-latest"];
const RETRYABLE_STATUS = new Set([404, 429, 500, 503]);
const GEMINI_TIMEOUT_MS = 90000;

const { normalizeQuestion } = answerBank;

function readJson(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

function loadState() {
  const state = readJson(STATE_FILE, null) || {};
  return {
    questions: state.questions || {},
    dismissed: state.dismissed || [],
    groups: state.groups || [],
    groupedAt: state.groupedAt || null,
    groupingSource: state.groupingSource || null,
    groupingError: state.groupingError || null
  };
}

function saveState(state) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  const tempPath = `${STATE_FILE}.tmp`;
  fs.writeFileSync(tempPath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  fs.renameSync(tempPath, STATE_FILE);
}

function questionsFromHistoryEntry(entry) {
  const found = [];
  if (entry.question) found.push(entry.question);
  const reason = String(entry.reason || "");
  const marker = "Unresolved Naukri questions:";
  if (reason.startsWith(marker)) found.push(...reason.slice(marker.length).split(" | "));
  return found.map(text => String(text).replace(/\s+/g, " ").trim()).filter(text => text.length > 3);
}

const VALID_GROUP_TYPES = new Set(["yes_no", "choice", "multi_choice", "number", "text"]);
const MULTI_SELECT_CONTROL_TYPES = new Set(["checkbox_group", "multi_select", "custom_multi_combobox"]);

function dedupeOptions(options) {
  if (!Array.isArray(options)) return [];
  const seen = new Set();
  const out = [];
  for (const item of options) {
    const label = String(typeof item === "string" ? item : item?.label || "").replace(/\s+/g, " ").trim();
    if (!label) continue;
    const norm = label.toLowerCase();
    if (seen.has(norm)) continue;
    seen.add(norm);
    out.push(label);
  }
  return out;
}

function isMultiSelectMeta(item = {}) {
  return Boolean(item.multiSelect || MULTI_SELECT_CONTROL_TYPES.has(item.controlType));
}

function isYesNoOptions(options = []) {
  const norms = dedupeOptions(options).map(opt => opt.toLowerCase());
  return norms.length === 2 && norms.includes("yes") && norms.includes("no");
}

function mergeQuestionMeta(target, meta = {}) {
  const merged = dedupeOptions([...(target.options || []), ...(meta.options || [])]);
  if (merged.length) target.options = merged;
  if (meta.controlType && !target.controlType) target.controlType = String(meta.controlType);
  if (isMultiSelectMeta(meta)) target.multiSelect = true;
}

function groupMetaFromMembers(members = [], currentType = "text") {
  const options = dedupeOptions(members.flatMap(member => member.options || []));
  const multiSelect = members.some(isMultiSelectMeta);
  let type = VALID_GROUP_TYPES.has(currentType) ? currentType : "text";
  if (options.length) {
    if (multiSelect) type = "multi_choice";
    else if (type === "yes_no" && isYesNoOptions(options)) type = "yes_no";
    else type = "choice";
  } else if (type === "choice" || type === "multi_choice") {
    type = "text";
  }
  return { type, options, multiSelect };
}

// Adds questions to the pending list unless already answered on the phone or dismissed.
function addQuestions(state, items) {
  const answered = new Set();
  for (const entry of answerBank.loadAnswers()) {
    for (const variant of entry.variants || [entry.question]) answered.add(normalizeQuestion(variant));
  }
  const dismissed = new Set(state.dismissed);
  let added = 0;
  for (const item of items) {
    const { text, job } = item;
    const key = normalizeQuestion(text);
    if (!key || answered.has(key) || dismissed.has(key)) continue;
    const existing = state.questions[key];
    if (existing) {
      if (job && !existing.jobs.some(j => j.jobId === job.jobId)) existing.jobs.push(job);
      mergeQuestionMeta(existing, item);
      continue;
    }
    const entry = { key, text, jobs: job ? [job] : [], firstSeen: new Date().toISOString() };
    mergeQuestionMeta(entry, item);
    state.questions[key] = entry;
    added += 1;
  }
  return added;
}

// Drops pending questions that are answered by now (e.g. from another device / earlier batch).
function pruneAnswered(state) {
  const answered = new Set();
  for (const entry of answerBank.loadAnswers()) {
    for (const variant of entry.variants || [entry.question]) answered.add(normalizeQuestion(variant));
  }
  for (const key of Object.keys(state.questions)) if (answered.has(key)) delete state.questions[key];
  state.groups = state.groups
    .map(group => ({ ...group, memberKeys: group.memberKeys.filter(key => state.questions[key]) }))
    .filter(group => group.memberKeys.length);
}

function collectFromRun(flow, sinceIso, historyOverride = null) {
  const history = historyOverride || readJson(HISTORY_FILES[flow], { jobs: {} });
  const since = Date.parse(sinceIso) || 0;
  const items = [];
  for (const entry of Object.values(history.jobs || {})) {
    if (String(entry.status || "").toUpperCase() !== "NEEDS_USER_INPUT") continue;
    if ((Date.parse(entry.processedAt) || 0) < since) continue;
    const job = { jobId: String(entry.jobId || ""), title: String(entry.title || ""), company: String(entry.company || ""), flow };
    const extracted = questionsFromHistoryEntry(entry);
    for (const text of extracted) {
      const attachMeta = extracted.length === 1 || normalizeQuestion(text) === normalizeQuestion(entry.question);
      items.push({
        text,
        job,
        ...(attachMeta && Array.isArray(entry.options) && entry.options.length ? { options: entry.options } : {}),
        ...(attachMeta && entry.controlType ? { controlType: entry.controlType } : {}),
        ...(attachMeta && isMultiSelectMeta(entry) ? { multiSelect: true } : {})
      });
    }
  }
  return items;
}

function collectFromReviewQueue(queueOverride = null) {
  const queue = queueOverride || readJson(REVIEW_QUEUE_FILE, { questions: {} });
  const items = [];
  for (const entry of Object.values(queue.questions || {})) {
    if (entry.answer || String(entry.status || "").toLowerCase() !== "pending") continue;
    const apps = (entry.applications || []).filter(app => app.portal === "naukri");
    if (!apps.length) continue;
    for (const app of apps) {
      items.push({
        text: entry.question,
        job: { jobId: String(app.jobId || ""), title: String(app.title || ""), company: String(app.company || ""), flow: "review-queue" },
        ...(Array.isArray(entry.options) && entry.options.length ? { options: entry.options } : {}),
        ...(entry.controlType ? { controlType: entry.controlType } : {}),
        ...(isMultiSelectMeta(entry) ? { multiSelect: true } : {})
      });
    }
  }
  return items;
}

// ------------------------------------------------------------- grouping

function basicGroups(state) {
  return Object.values(state.questions).map((q, index) => {
    const heuristic = /^(are|is|do|does|will|would|can|could|have|has)\b/i.test(q.text)
      ? "yes_no"
      : (/\bhow many|years|number of\b/i.test(q.text) ? "number" : "text");
    const meta = groupMetaFromMembers([q], heuristic);
    return {
      id: `g${index + 1}`,
      question: q.text,
      memberKeys: [q.key],
      ...meta,
      suggestedAnswer: "",
      suggestionSource: "",
      note: ""
    };
  });
}

function buildPrompt(questions, applicationConfig) {
  const context = JSON.parse(JSON.stringify(applicationConfig));
  if (context.answers) delete context.answers.phoneAnswers;
  return [
    "You help a job seeker answer Naukri.com recruiter screening questions.",
    "",
    "TASK 1 - Group the questions below. Put two questions in the same group ONLY if one",
    "answer would be correct for both (same meaning, different wording) AND their available",
    "options (if any) are compatible. Different skills, different cities, different numbers",
    "or different time spans are DIFFERENT groups. Every question id must appear in exactly one group.",
    "",
    "TASK 2 - For each group, suggest an answer ONLY when the candidate profile JSON below",
    "states it clearly (for example years for a listed skill, notice period, relocation,",
    "current location). If the profile does not clearly answer it, leave suggestedAnswer",
    "empty - never guess. For a skill that is not in the profile, leave it empty.",
    "",
    "type: yes_no (answer Yes or No), choice (pick one listed option), multi_choice (pick one or more listed options), number (a plain number, e.g. years), or text.",
    "suggestedAnswer: for yes_no use exactly Yes or No; for number only digits; when options are listed use ONLY exact option label(s) from the list (join multiple selections with ', ').",
    "suggestionSource: the JSON path used (e.g. answers.skills.Angular), else empty.",
    "question: the clearest wording among the group's questions.",
    "",
    "CANDIDATE PROFILE (config/application.json):",
    JSON.stringify(context),
    "",
    "QUESTIONS (id: text):",
    ...questions.map(q => {
      const optNote = q.options && q.options.length
        ? ` [options (${q.multiSelect ? "multi-select checkboxes" : "single choice"}): ${JSON.stringify(q.options)}]`
        : "";
      return `${q.id}: ${q.text}${optNote}`;
    })
  ].join("\n");
}

const RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    groups: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          question: { type: "STRING" },
          memberIds: { type: "ARRAY", items: { type: "STRING" } },
          type: { type: "STRING", enum: ["yes_no", "choice", "multi_choice", "number", "text"] },
          suggestedAnswer: { type: "STRING" },
          suggestionSource: { type: "STRING" },
          note: { type: "STRING" }
        },
        required: ["question", "memberIds", "type", "suggestedAnswer"]
      }
    }
  },
  required: ["groups"]
};

async function geminiGroups(state) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error("GEMINI_API_KEY is not set on this laptop.");
  const remoteConfig = readJson(REMOTE_CONFIG_FILE, {});
  const model = remoteConfig.geminiModel || DEFAULT_GEMINI_MODEL;
  const applicationConfig = readJson(answerBank.APPLICATION_FILE, {});

  const pending = Object.values(state.questions);
  const byId = new Map();
  const questions = pending.map((q, index) => {
    const id = `q${index + 1}`;
    byId.set(id, q.key);
    return { id, text: q.text, options: q.options || [], multiSelect: isMultiSelectMeta(q) };
  });

  const body = JSON.stringify({
    contents: [{ role: "user", parts: [{ text: buildPrompt(questions, applicationConfig) }] }],
    generationConfig: { temperature: 0, responseMimeType: "application/json", responseSchema: RESPONSE_SCHEMA }
  });
  // Each model twice (busy models usually recover within seconds), then the fallbacks.
  const attempts = [...new Set([model, ...FALLBACK_GEMINI_MODELS])].flatMap(name => [name, name]);
  let data = null;
  let usedModel = model;
  let lastError = "";
  for (const [index, name] of attempts.entries()) {
    if (index > 0) await new Promise(resolve => setTimeout(resolve, 3000));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS);
    let response;
    try {
      response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(name)}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body,
        signal: controller.signal
      });
    } catch (error) {
      lastError = `${name}: ${error.name === "AbortError" ? "timed out" : error.message}`;
      continue;
    } finally {
      clearTimeout(timer);
    }
    if (response.ok) {
      data = await response.json();
      usedModel = name;
      break;
    }
    const errorBody = await response.text().catch(() => "");
    let message = errorBody;
    try { message = JSON.parse(errorBody).error.message; } catch {}
    lastError = `${name}: HTTP ${response.status} ${String(message).slice(0, 160)}`;
    if (!RETRYABLE_STATUS.has(response.status)) break;
  }
  if (!data) throw new Error(`Gemini failed (${lastError})`);
  const text = data?.candidates?.[0]?.content?.parts?.map(part => part.text || "").join("") || "";
  const parsed = JSON.parse(text);

  // Validate: each question exactly once; unknown ids ignored; missing ones get their own group.
  const used = new Set();
  const groups = [];
  for (const group of parsed.groups || []) {
    const memberKeys = (group.memberIds || []).filter(id => byId.has(id) && !used.has(id)).map(id => {
      used.add(id);
      return byId.get(id);
    });
    if (!memberKeys.length) continue;
    const members = memberKeys.map(key => state.questions[key]).filter(Boolean);
    const meta = groupMetaFromMembers(members, group.type);
    let suggestedAnswer = String(group.suggestedAnswer || "").trim();
    if (meta.type === "yes_no" && !/^(yes|no)$/i.test(suggestedAnswer)) suggestedAnswer = "";
    if (meta.type === "number" && !/^\d+(\.\d+)?$/.test(suggestedAnswer)) suggestedAnswer = "";
    groups.push({
      id: `g${groups.length + 1}`,
      question: String(group.question || state.questions[memberKeys[0]].text).trim(),
      memberKeys,
      ...meta,
      suggestedAnswer,
      suggestionSource: suggestedAnswer ? String(group.suggestionSource || "").trim() : "",
      note: String(group.note || "").trim()
    });
  }
  for (const [id, key] of byId) {
    if (used.has(id)) continue;
    const q = state.questions[key];
    const meta = groupMetaFromMembers([q], "text");
    groups.push({ id: `g${groups.length + 1}`, question: q.text, memberKeys: [key], ...meta, suggestedAnswer: "", suggestionSource: "", note: "" });
  }
  return { groups, model: usedModel };
}

let groupingPromise = null;

async function regroup(log = console.log) {
  if (groupingPromise) return groupingPromise;
  groupingPromise = (async () => {
    const state = loadState();
    pruneAnswered(state);
    if (!Object.keys(state.questions).length) {
      Object.assign(state, { groups: [], groupedAt: new Date().toISOString(), groupingSource: null, groupingError: null });
      saveState(state);
      return state;
    }
    try {
      const { groups, model } = await geminiGroups(state);
      Object.assign(state, { groups, groupingSource: `gemini (${model})`, groupingError: null });
      log(`[Questions] Gemini grouped ${Object.keys(state.questions).length} questions into ${groups.length}.`);
    } catch (error) {
      Object.assign(state, { groups: basicGroups(state), groupingSource: "basic (Gemini unavailable)", groupingError: error.message });
      log(`[Questions] Gemini grouping failed, showing ungrouped questions: ${error.message}`);
    }
    state.groupedAt = new Date().toISOString();
    saveState(state);
    return state;
  })();
  try {
    return await groupingPromise;
  } finally {
    groupingPromise = null;
  }
}

async function afterRun(flow, startedAt, log) {
  const state = loadState();
  const added = addQuestions(state, collectFromRun(flow, startedAt));
  saveState(state);
  if (added) {
    log(`${added} new unanswered question(s) found. Grouping with Gemini...`);
    await regroup(log);
  }
  return added;
}

async function importReviewQueue(log) {
  const state = loadState();
  const added = addQuestions(state, collectFromReviewQueue());
  saveState(state);
  await regroup(log);
  return added;
}

function viewFromState(state) {
  pruneAnswered(state);
  const groups = state.groups.map(group => {
    const members = group.memberKeys.map(key => state.questions[key]).filter(Boolean);
    const jobs = new Map();
    for (const member of members) for (const job of member.jobs) jobs.set(job.jobId, job);
    const meta = groupMetaFromMembers(members, group.type);
    return { ...group, ...meta, variants: members.map(m => m.text), jobs: [...jobs.values()] };
  });
  // Questions added after the last grouping (e.g. grouping still running).
  const grouped = new Set(state.groups.flatMap(group => group.memberKeys));
  const ungrouped = Object.values(state.questions).filter(q => !grouped.has(q.key)).length;
  return {
    totalQuestions: Object.keys(state.questions).length,
    groups,
    ungrouped,
    grouping: Boolean(groupingPromise),
    groupedAt: state.groupedAt,
    groupingSource: state.groupingSource,
    groupingError: state.groupingError
  };
}

function view() {
  return viewFromState(loadState());
}

// answers: [{ groupId, answer }], skip: [groupId]
function submit({ answers = [], skip = [] }) {
  const state = loadState();
  const groupsById = new Map(state.groups.map(group => [group.id, group]));
  const toSave = [];
  for (const item of answers) {
    const group = groupsById.get(item.groupId);
    if (!group) continue;
    let answer;
    if (Array.isArray(item.answer)) {
      const choices = [...new Set(item.answer.map(v => String(v ?? "").trim()).filter(Boolean))];
      if (!choices.length) continue;
      if (choices.join(", ").length > 500) throw new Error("An answer is too long (max 500 characters).");
      answer = choices.length === 1 ? choices[0] : choices;
    } else {
      answer = String(item.answer ?? "").trim();
      if (!answer) continue;
      if (answer.length > 500) throw new Error("An answer is too long (max 500 characters).");
    }
    const variants = group.memberKeys.map(key => state.questions[key]?.text).filter(Boolean);
    toSave.push({ question: group.question, variants, answer });
  }
  if (toSave.length) answerBank.addAnswers(toSave);
  let skipped = 0;
  for (const groupId of skip) {
    const group = groupsById.get(groupId);
    if (!group) continue;
    for (const key of group.memberKeys) {
      if (!state.dismissed.includes(key)) state.dismissed.push(key);
      delete state.questions[key];
    }
    skipped += 1;
  }
  pruneAnswered(state);
  saveState(state);
  return { saved: toSave.length, skipped };
}

module.exports = {
  afterRun,
  importReviewQueue,
  regroup,
  view,
  viewFromState,
  submit,
  addQuestions,
  basicGroups,
  buildPrompt,
  collectFromRun,
  collectFromReviewQueue
};
