#!/usr/bin/env node

const fs = require("fs");
const path = require("path");
const { loadBrowserConfig, launchEdge, isCutshortLoginRequired, hasCutshortSecurityCheck } = require("../lib/browser");

const ROOT = path.resolve(__dirname, "..", "..");
const OUTPUT = path.join(ROOT, "output");
const HISTORY_FILE = path.join(OUTPUT, "cutshort_application_history.json");
const CONFIG_FILE = path.join(ROOT, "config", "application.json");
const PROFILE_FILE = path.join(ROOT, "config", "profile.json");
const BROWSER_CONFIG_FILE = path.join(ROOT, "config", "browser.json");
const RESUME_FILE = path.join(ROOT, "data", "Resume_Kshitij_Varshney_2026.pdf");
const RESUME_MD_FILE = path.join(ROOT, "data", "resume.md");

const DEFAULT_URL = "https://cutshort.io/profile/recommended-jobs";
const MAX_EXPERIENCE_FILTER_YEARS = 3;

function readJson(filePath, fallback = {}) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return fallback;
    throw error;
  }
}

function loadHistory() {
  const history = readJson(HISTORY_FILE, { jobs: {} });
  return {
    jobs: history.jobs && typeof history.jobs === "object" ? history.jobs : {}
  };
}

function saveHistory(history) {
  fs.mkdirSync(OUTPUT, { recursive: true });
  const tempPath = `${HISTORY_FILE}.tmp`;
  const payload = { generatedAt: new Date().toISOString(), jobs: history.jobs || {} };
  fs.writeFileSync(tempPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  fs.renameSync(tempPath, HISTORY_FILE);
}

function isTerminalHistoryStatus(status) {
  const s = String(status || "").toUpperCase();
  return s === "APPLIED" || s === "ALREADY_APPLIED" || s === "SKIPPED_EXTERNAL";
}

function createCurrentRunStats() {
  return {
    jobsDiscovered: 0,
    jobsExcludedHistory: 0,
    eligibleNewJobs: 0,
    attempted: 0,
    newJobsConsidered: 0,
    processed: 0,
    applied: 0,
    skippedExternal: 0,
    needsUserInput: 0,
    unverified: 0,
    failed: 0,
    alreadyProcessed: 0,
    jobsNotAttempted: 0,
    notAttemptedReason: "None",
    hasUndiscoveredCardsOrPages: false,
    paginationStatus: "All discoverable cards on current view inspected",
    totalTrackedBefore: 0,
    totalTrackedAfter: 0,
    unverifiedJobs: []
  };
}

function formatAutomationSummary(stats) {
  const lines = [
    "==================================================",
    "Cutshort Job Automation Summary",
    "==================================================",
    "",
    "Discovery & Eligibility",
    "-----------------------",
    `Total job cards discovered: ${stats.jobsDiscovered || 0}`,
    `Jobs excluded by existing history: ${stats.jobsExcludedHistory !== undefined ? stats.jobsExcludedHistory : (stats.alreadyProcessed || 0)}`,
    `Eligible new jobs: ${stats.eligibleNewJobs !== undefined ? stats.eligibleNewJobs : (stats.newJobsConsidered || 0)}`,
    `Jobs actually attempted: ${stats.attempted !== undefined ? stats.attempted : (stats.processed || 0)}`,
    `Jobs not attempted: ${stats.jobsNotAttempted || 0} (Reason: ${stats.notAttemptedReason || "None"})`,
    `Pagination / Discovery status: ${stats.paginationStatus || (stats.hasUndiscoveredCardsOrPages ? "More cards/pages may remain undiscovered" : "All discoverable cards on current view inspected")}`,
    "",
    "Current Run Results",
    "-------------------",
    `Processed: ${stats.processed || 0}`,
    `Applied: ${stats.applied || 0}`,
    `Skipped external: ${stats.skippedExternal || 0}`,
    `Needs user input: ${stats.needsUserInput || 0}`,
    `Unverified: ${stats.unverified || 0}`,
    `Failed: ${stats.failed || 0}`,
    `Already processed: ${stats.alreadyProcessed || 0}`,
    "",
    "History",
    "-------",
    `Already tracked before this run: ${stats.totalTrackedBefore || 0}`,
    `Total tracked after this run: ${stats.totalTrackedAfter || 0}`,
    "",
    "Unverified Jobs",
    "---------------"
  ];

  if (!stats.unverifiedJobs || stats.unverifiedJobs.length === 0) {
    lines.push("None. All considered jobs were either successfully confirmed or skipped.");
  } else {
    for (const uj of stats.unverifiedJobs) {
      lines.push(`• Job ID: ${uj.jobId} | ${uj.title} at ${uj.company}`);
      lines.push(`  Flow: ${uj.detectedFlow || "Unknown"} | Failed Step: ${uj.failedStep || "Unknown"} | Reason: ${uj.reason || "Unknown"}`);
      if (uj.details) lines.push(`  Details: ${uj.details}`);
    }
  }

  lines.push("");
  lines.push("==================================================");
  return lines.join("\n");
}

function noteHistory(history, job, status, extra = {}) {
  const jobId = String(job.jobId || job.id || "").trim();
  if (!jobId) return;
  history.jobs[jobId] = {
    jobId,
    title: String(job.title || ""),
    company: String(job.company || ""),
    location: String(job.location || ""),
    experience: String(job.experience || ""),
    salary: String(job.salary || ""),
    skills: Array.isArray(job.skills) ? job.skills : [],
    status,
    url: String(job.url || ""),
    processedAt: new Date().toISOString(),
    ...extra
  };
}

/**
 * Extracts a clean Cutshort Job ID from URL or DOM attributes.
 * Cutshort URLs format: /job/<title-slug>-<id> or /job/...-<id>
 */
function extractCutshortJobId(rawSource) {
  if (!rawSource) return "";
  if (typeof rawSource === "object") {
    if (rawSource.jobId) return String(rawSource.jobId).trim();
    if (rawSource.id) return String(rawSource.id).trim();
    if (rawSource.url) return extractCutshortJobId(rawSource.url);
  }

  const str = String(rawSource).trim();

  // URL matching: /job/[...]-([a-zA-Z0-9_-]{5,20})
  const jobUrlMatch = str.match(/\/job\/[^\/\s"'>]+-([a-zA-Z0-9_-]{5,20})/i);
  if (jobUrlMatch) return jobUrlMatch[1];

  const genericJobUrl = str.match(/\/job\/([^\/\s"'>]+)/i);
  if (genericJobUrl) {
    const parts = genericJobUrl[1].split("-");
    const lastPart = parts[parts.length - 1];
    if (lastPart && lastPart.length >= 5) return lastPart;
    return genericJobUrl[1];
  }

  // Direct alphanumeric ID check
  if (/^[a-zA-Z0-9_-]{6,16}$/.test(str)) {
    return str;
  }

  return "";
}

/**
 * Formats a configured date string into dd/MMM/yyyy or dd-mm-yyyy accepted by Cutshort react-datepicker
 */
function formatNoticePeriodDate(dateStr) {
  if (!dateStr || typeof dateStr !== "string") return "";

  // If already in 17/Nov/2026 or dd-mm-yyyy format
  if (/^\d{1,2}\/[a-zA-Z]{3}\/\d{4}$/.test(dateStr.trim())) {
    return dateStr.trim();
  }
  if (/^\d{1,2}-\d{1,2}-\d{4}$/.test(dateStr.trim())) {
    return dateStr.trim();
  }

  const parsed = new Date(dateStr);
  if (isNaN(parsed.getTime())) {
    // Try matching "17 September 2026"
    const m = dateStr.match(/(\d{1,2})\s+([a-zA-Z]+)\s+(\d{4})/);
    if (m) {
      const day = m[1].padStart(2, "0");
      const monthAbbr = m[2].substring(0, 3);
      const year = m[3];
      return `${day}/${monthAbbr}/${year}`;
    }
    return "";
  }

  const day = String(parsed.getDate()).padStart(2, "0");
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const monthAbbr = months[parsed.getMonth()];
  const year = parsed.getFullYear();
  return `${day}/${monthAbbr}/${year}`;
}

/**
 * Resolves candidate's verified college/institution
 */
function resolveCollege(appConfig) {
  const direct = appConfig?.answers?.education?.institution;
  if (direct && typeof direct === "string" && direct.trim()) {
    return direct.trim();
  }

  // Fallback to verified resume data
  try {
    if (fs.existsSync(RESUME_MD_FILE)) {
      const resumeContent = fs.readFileSync(RESUME_MD_FILE, "utf8");
      if (resumeContent.includes("C-DAC ACTS, Pune")) {
        return "C-DAC ACTS, Pune";
      }
      if (resumeContent.includes("Dr. Bhimrao Ambedkar University")) {
        return "Dr. Bhimrao Ambedkar University";
      }
    }
  } catch {}

  return "Dr. Bhimrao Ambedkar University";
}

/**
 * Resolves candidate's verified previous/current employers
 */
function resolvePastCompanies(appConfig) {
  const currentCompany = appConfig?.answers?.employment?.company || appConfig?.answers?.experience?.company;
  if (currentCompany && typeof currentCompany === "string" && currentCompany.trim()) {
    return [currentCompany.trim()];
  }

  // Check verified resume
  const verifiedCompanies = [];
  try {
    if (fs.existsSync(RESUME_MD_FILE)) {
      const resumeContent = fs.readFileSync(RESUME_MD_FILE, "utf8");
      if (resumeContent.includes("T-Systems")) {
        verifiedCompanies.push("T-Systems");
      }
      if (resumeContent.includes("Deutsche Telekom")) {
        verifiedCompanies.push("Deutsche Telekom");
      }
    }
  } catch {}

  if (verifiedCompanies.length === 0) {
    verifiedCompanies.push("T-Systems");
  }

  return [...new Set(verifiedCompanies)];
}

/**
 * Resolves candidate achievements summary
 */
function resolveAchievements(appConfig, job = {}) {
  const configured = appConfig?.answers?.achievements;
  if (configured && typeof configured === "string" && configured.trim()) {
    return configured.trim();
  }

  const targetTitle = job.title || ".NET Full Stack Developer";
  return `Experienced Full Stack .NET Developer with 3 years building enterprise healthcare and cloud microservices using C#, .NET 8, ASP.NET Core, Angular, SQL Server, and Kafka. Architected large document processing engines and compliant FHIR/IHE XDS healthcare integrations, maintaining 99% test coverage.`;
}

/**
 * Checks whether an application modal or overlay is currently visible in the DOM
 */
async function isModalOpen(page) {
  return page.evaluate(() => {
    const modalRoot = document.getElementById("modal-root");
    if (modalRoot) {
      const hasVisibleChild = Array.from(modalRoot.children).some(el => {
        return el.getClientRects().length > 0 && window.getComputedStyle(el).display !== "none";
      });
      if (hasVisibleChild) return true;
    }

    const modalDialogs = document.querySelectorAll("[role='dialog'], .multi_step_form_container, textarea[name='message']");
    for (const d of modalDialogs) {
      if (d.getClientRects().length > 0 && window.getComputedStyle(d).display !== "none") {
        return true;
      }
    }
    return false;
  }).catch(() => false);
}

/**
 * Safely closes any open modal/dialog and verifies it is dismissed
 */
async function ensureModalClosed(page, timeoutMs = 4000) {
  const open = await isModalOpen(page);
  if (!open) return true;

  // Try clicking close button or Cancel link
  const closeSelectors = [
    "#modal-root button[aria-label*='close']",
    "#modal-root button:has-text('✕')",
    "#modal-root button:has-text('×')",
    "#modal-root [class*='close']",
    "[role='dialog'] button:has-text('Cancel')",
    "[role='dialog'] div:has-text('Cancel')",
    "button:has-text('Cancel')",
    "div:has-text('Cancel')"
  ];

  for (const sel of closeSelectors) {
    const el = page.locator(sel).first();
    if (await el.isVisible().catch(() => false)) {
      await el.click().catch(() => {});
      await page.waitForTimeout(500);
      if (!(await isModalOpen(page))) return true;
    }
  }

  // Try pressing Escape
  await page.keyboard.press("Escape").catch(() => {});
  await page.waitForTimeout(500);

  const stillOpen = await isModalOpen(page);
  return !stillOpen;
}

/**
 * Identifies the type of active application modal:
 * - MULTI_STEP_APPLICATION: contains profile verification inputs and Save and continue button
 * - DIRECT_MESSAGE_APPLICATION: contains recruiter message textarea, attached resume, Send button
 * - UNKNOWN_APPLICATION: dialog is open but controls cannot be identified reliably
 * - NONE: no modal open
 */
async function detectApplicationFlow(page) {
  const open = await isModalOpen(page);
  if (!open) {
    return { type: "NONE" };
  }

  return page.evaluate(() => {
    const text = (document.body ? document.body.innerText : "") || "";
    const hasSaveBtn = Array.from(document.querySelectorAll("button")).some(b => {
      const t = (b.innerText || "").toLowerCase();
      return t.includes("save and continue") || t.includes("save & continue");
    });

    const hasSendBtn = Array.from(document.querySelectorAll("button")).some(b => {
      const t = (b.innerText || "").trim().toLowerCase();
      return t === "send" || t.startsWith("send");
    });

    const hasMessageTextarea = Boolean(document.querySelector("textarea[name='message'], textarea[placeholder*='message']"));
    const hasProfileStep = Boolean(document.querySelector(".multi_step_form_container, .react-datepicker-wrapper, input[placeholder*='company'], input[placeholder*='institute']"));
    const hasDeclaration = text.includes("I hereby declare that the information");
    const hasApplyingForBanner = text.includes("You are applying for") || text.includes("Type your message");

    if (hasMessageTextarea && hasSendBtn && !hasSaveBtn) {
      return {
        type: "DIRECT_MESSAGE_APPLICATION",
        hasSendBtn,
        hasMessageTextarea,
        hasApplyingForBanner
      };
    }

    if (hasSaveBtn || hasProfileStep || hasDeclaration) {
      return {
        type: "MULTI_STEP_APPLICATION",
        hasSaveBtn,
        hasProfileStep,
        hasDeclaration
      };
    }

    if (hasMessageTextarea && hasSendBtn) {
      return {
        type: "DIRECT_MESSAGE_APPLICATION",
        hasSendBtn,
        hasMessageTextarea
      };
    }

    return {
      type: "UNKNOWN_APPLICATION",
      rawText: text.substring(0, 200)
    };
  }).catch(() => ({ type: "UNKNOWN_APPLICATION" }));
}

/**
 * Navigates to View Jobs page by clicking the Navbar link or checking URL
 */
async function navigateToViewJobs(page) {
  const currentUrl = page.url();
  if (currentUrl.includes("/profile/recommended-jobs") || currentUrl.includes("/profile/all-jobs")) {
    return true;
  }

  const viewJobsLink = page.locator("nav a[href*='/profile/recommended-jobs'], nav a:has-text('View jobs')").first();
  if (await viewJobsLink.isVisible().catch(() => false)) {
    await viewJobsLink.click();
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    await page.waitForTimeout(1500);
    return true;
  }

  await page.goto(DEFAULT_URL, { waitUntil: "domcontentloaded", timeout: 45000 });
  await page.waitForTimeout(1500);
  return true;
}

/**
 * Ensures the Experience range filter is applied (maximum <= 3 years)
 */
async function applyExperienceFilter(page, maxYears = MAX_EXPERIENCE_FILTER_YEARS) {
  const expFilterTrigger = page.locator("[data-intercom-target='expRange-filter'], [id*='searchFilterInnerContainer'] div:has-text('Experience range')").first();

  if (!(await expFilterTrigger.isVisible().catch(() => false))) {
    return false;
  }

  // Click to open range scroller
  await expFilterTrigger.click();
  await page.waitForTimeout(800);

  // Look for slider / range handles
  const sliders = page.locator(".rc-slider, [role='slider'], input[type='range'], .sc-8f3a368e-8, .rc-slider-handle");
  const count = await sliders.count().catch(() => 0);

  if (count > 0) {
    const rightHandle = page.locator(".rc-slider-handle-2, [role='slider']").last();
    if (await rightHandle.isVisible().catch(() => false)) {
      const box = await rightHandle.boundingBox();
      if (box) {
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x - 100, box.y + box.height / 2);
        await page.mouse.up();
      }
    }
  }

  await expFilterTrigger.click().catch(() => {});
  await page.waitForTimeout(1000);
  return true;
}

/**
 * Extracts job details from a Cutshort job card container
 */
async function extractJobCardDetails(cardLocator) {
  return cardLocator.evaluate(el => {
    const normalize = v => String(v || "").replace(/\s+/g, " ").trim();

    // Title & Link
    const linkEl = el.querySelector("a[href*='/job/']");
    const href = linkEl ? linkEl.getAttribute("href") : "";
    const title = normalize(linkEl ? linkEl.innerText : el.querySelector("h3, h2")?.innerText);

    // Job ID extraction from href or element
    let jobId = "";
    if (href) {
      const m = href.match(/\/job\/[^\/\s"'>]+-([a-zA-Z0-9_-]{5,20})/i) || href.match(/\/job\/([^\/\s"'>]+)/i);
      if (m) {
        const parts = m[1].split("-");
        jobId = parts[parts.length - 1] || m[1];
      }
    }

    // Company
    const companyEl = el.querySelector("a[href*='/company/'], .company, [class*='PZwAc'] span, img[alt]");
    let company = "";
    if (companyEl) {
      if (companyEl.tagName === "IMG") {
        company = normalize(companyEl.getAttribute("alt"));
      } else {
        company = normalize(companyEl.innerText);
      }
    }

    // Location, Experience, Salary - inspect leaf or shallow text nodes
    let location = "";
    let experience = "";
    let salary = "";

    const textNodes = Array.from(el.querySelectorAll("div, span"))
      .filter(node => node.children.length <= 1)
      .map(node => normalize(node.innerText))
      .filter(t => t.length > 0 && t.length < 50);

    for (const text of textNodes) {
      const expMatch = text.match(/\b\d+\s*-\s*\d+\s*(?:yrs|years|yr)\b/i) || text.match(/\b\d+\+?\s*(?:yrs|years|yr)\b/i);
      if (expMatch && !experience) {
        experience = expMatch[0];
      } else if (/(?:₹|INR|LPA|L\s*\/|\$|Upto)/i.test(text) && !salary && !text.includes("Save") && !text.includes("Apply")) {
        salary = text;
      } else if (/(?:Bengaluru|Bangalore|Pune|Noida|Gurgaon|Gurugram|Mumbai|Hyderabad|Delhi|Remote)/i.test(text) && !location && !text.includes("yrs") && !text.includes("yr")) {
        location = text;
      }
    }

    // Skills
    const skillEls = el.querySelectorAll("[class*='lojznf'], [class*='skill'], .skill-tag");
    const skills = Array.from(skillEls).map(s => normalize(s.innerText)).filter(Boolean);

    return {
      jobId,
      title,
      company,
      location,
      experience,
      salary,
      skills,
      url: href
    };
  }).catch(() => ({ jobId: "", title: "", company: "", location: "", experience: "", salary: "", skills: [], url: "" }));
}

/**
 * Handles Step 1 of the multi-step modal:
 * - Profile details verification
 * - Upload PDF resume if needed with readiness verification
 * - Notice period & configured last working day calendar
 * - Declaration checkbox
 * - Validates all required fields before clicking Save and continue
 * - Returns structured result: { status: "SUCCESS" | "NEEDS_USER_INPUT" | "VALIDATION_ERROR" | "FAILED", reason?: string, details?: string }
 */
async function handleModalStep1(page, appConfig) {
  // Check if declaration checkbox is present
  const declarationText = "I hereby declare that the information furnished in my resume";
  const declarationCheckbox = page.locator(`label:has-text("${declarationText}"), div:has-text("${declarationText}")`).first();

  if (await declarationCheckbox.isVisible().catch(() => false)) {
    const isChecked = await declarationCheckbox.evaluate(el => {
      const img = el.querySelector("img[src*='success_icon_p']");
      const checkDiv = el.querySelector(".debTyi, .gmRUEN");
      return Boolean(img && checkDiv && checkDiv.classList.contains("gmRUEN"));
    }).catch(() => false);

    if (!isChecked) {
      await declarationCheckbox.click().catch(() => {});
      await page.waitForTimeout(300);
    }
  }

  // Handle Employment status & Notice period
  const noticePeriodRadio = page.locator("label:has-text('On notice period'), input[type='radio'][value*='notice'], div:has-text('On notice period')").first();
  const isServingNotice = Boolean(appConfig?.answers?.noticePeriod?.servingNoticePeriod);

  if (await noticePeriodRadio.isVisible().catch(() => false) && isServingNotice) {
    await noticePeriodRadio.click().catch(() => {});
    await page.waitForTimeout(300);
  }

  // Notice period datepicker input
  const dateInput = page.locator(".react-datepicker__input-container input, input[placeholder='dd-mm-yyyy']").first();
  if (await dateInput.isVisible().catch(() => false)) {
    const configuredRawDate = appConfig?.answers?.noticePeriod?.lastWorkingDay;
    if (!configuredRawDate) {
      return {
        status: "NEEDS_USER_INPUT",
        failedStep: "Step 1",
        reason: "MISSING_NOTICE_PERIOD_DATE",
        details: "Notice period date input is displayed, but lastWorkingDay is not configured in application.json."
      };
    }

    const formattedDate = formatNoticePeriodDate(configuredRawDate);
    if (!formattedDate) {
      return {
        status: "NEEDS_USER_INPUT",
        failedStep: "Step 1",
        reason: "INVALID_NOTICE_PERIOD_DATE",
        details: `Configured notice period date "${configuredRawDate}" could not be parsed into a valid date format.`
      };
    }

    await dateInput.fill(formattedDate).catch(() => {});
    await dateInput.press("Enter").catch(() => {});
    await page.waitForTimeout(300);

    const enteredVal = await dateInput.inputValue().catch(() => "");
    if (!enteredVal) {
      return {
        status: "VALIDATION_ERROR",
        failedStep: "Step 1",
        reason: "DATE_INPUT_REJECTED",
        details: `Date input field did not accept value "${formattedDate}".`
      };
    }
  }

  // Handle Resume Upload if upload link / button is visible and no resume attached
  const uploadResumeTrigger = page.locator("div:has-text('Upload resume'), span:has-text('Upload resume')").first();
  if (await uploadResumeTrigger.isVisible().catch(() => false)) {
    if (!fs.existsSync(RESUME_FILE)) {
      return {
        status: "FAILED",
        failedStep: "Step 1",
        reason: "RESUME_FILE_NOT_FOUND",
        details: `PDF resume not found at expected path: ${RESUME_FILE}`
      };
    }

    const [fileChooser] = await Promise.all([
      page.waitForEvent("filechooser", { timeout: 4000 }).catch(() => null),
      uploadResumeTrigger.click().catch(() => {})
    ]);

    if (!fileChooser) {
      return {
        status: "FAILED",
        failedStep: "Step 1",
        reason: "FILE_CHOOSER_TIMEOUT",
        details: "Timed out waiting for file upload dialog."
      };
    }

    await fileChooser.setFiles(RESUME_FILE);

    // Wait for upload completion signal
    const uploadFinished = await page.waitForFunction(() => {
      const body = document.body ? document.body.innerText : "";
      return body.includes(".pdf") || body.includes("Resume_Kshitij") || !body.includes("Upload resume");
    }, { timeout: 10000 }).catch(() => false);

    if (!uploadFinished) {
      return {
        status: "UNVERIFIED",
        failedStep: "Step 1",
        reason: "RESUME_UPLOAD_TIMEOUT",
        details: "Resume file was selected, but completion indicator did not appear within 10s."
      };
    }
  }

  // Check for visible field validation errors
  const errorElements = await page.locator(".error, .text-danger, [class*='error-message']").allInnerTexts().catch(() => []);
  const visibleErrors = errorElements.map(e => e.trim()).filter(Boolean);
  if (visibleErrors.length > 0) {
    return {
      status: "VALIDATION_ERROR",
      failedStep: "Step 1",
      reason: "FIELD_VALIDATION_ERROR",
      details: visibleErrors.join("; ")
    };
  }

  // Click Save and continue
  const saveBtn = page.locator("button[type='submit']:has-text('Save and continue'), button:has-text('Save and continue')").first();
  if (!(await saveBtn.isVisible().catch(() => false))) {
    return {
      status: "FAILED",
      failedStep: "Step 1",
      reason: "SAVE_BUTTON_NOT_FOUND",
      details: "Save and continue button not visible on Step 1."
    };
  }

  await saveBtn.click();

  // Verify transition
  const transitioned = await page.waitForFunction(() => {
    const hasStep2 = Boolean(document.querySelector(".multi_step_form_container, textarea[name='achievements'], input[placeholder*='company']"));
    const hasStep3 = Boolean(document.querySelector("textarea[name='message']"));
    const hasDatePicker = Boolean(document.querySelector(".react-datepicker-wrapper, input[placeholder='dd-mm-yyyy']"));
    return hasStep2 || hasStep3 || !hasDatePicker;
  }, { timeout: 8000 }).catch(() => false);

  if (!transitioned) {
    const errors = await page.locator(".error, .text-danger").allInnerTexts().catch(() => []);
    return {
      status: "UNVERIFIED",
      failedStep: "Step 1",
      reason: "TRANSITION_TIMEOUT",
      details: errors.length > 0 ? errors.join("; ") : "Form remained on Step 1 after clicking Save and continue."
    };
  }

  return { status: "SUCCESS" };
}

/**
 * Handles Step 2 of the multi-step modal:
 * - Preferences ('Full time')
 * - 'Past companies' autocomplete
 * - 'Colleges attended' autocomplete
 * - 'Your achievements' textarea
 * - Validates all fields before Save and continue
 * - Returns structured result: { status: "SUCCESS" | "NEEDS_USER_INPUT" | "VALIDATION_ERROR" | "FAILED", reason?: string, details?: string }
 */
async function handleModalStep2(page, appConfig, job = {}) {
  const step2Form = page.locator(".multi_step_form_container, form:has-text('Looking for'), form:has(textarea[name='achievements'])").first();
  if (!(await step2Form.isVisible().catch(() => false))) {
    return { status: "SUCCESS", skipped: true };
  }

  // 1. Looking for - check "Full time" preference
  const fullTimeLabel = page.locator("label:has-text('Full time')").first();
  if (await fullTimeLabel.isVisible().catch(() => false)) {
    const isChecked = await fullTimeLabel.evaluate(el => {
      const checkDiv = el.querySelector(".gmRUEN");
      return Boolean(checkDiv);
    }).catch(() => false);
    if (!isChecked) {
      await fullTimeLabel.click().catch(() => {});
      await page.waitForTimeout(300);
    }
  }

  // 2. Past companies autocomplete
  const pastCompaniesInput = page.locator("fieldset:has-text('Past companies') input, input[placeholder*='typing a company']").first();
  if (await pastCompaniesInput.isVisible().catch(() => false)) {
    const existingPill = await page.locator("fieldset:has-text('Past companies') [class*='component_pills_input'] span, fieldset:has-text('Past companies') [class*='kvNJWW']").count().catch(() => 0);
    const existingVal = await pastCompaniesInput.inputValue().catch(() => "");

    if (existingPill === 0 && !existingVal) {
      const verifiedCompanies = resolvePastCompanies(appConfig);
      if (verifiedCompanies.length === 0) {
        return {
          status: "NEEDS_USER_INPUT",
          failedStep: "Step 2",
          reason: "MISSING_PAST_COMPANIES",
          details: "Past companies field is present, but no verified employment history is available."
        };
      }

      const companyToEnter = verifiedCompanies[0];
      await pastCompaniesInput.click().catch(() => {});
      await pastCompaniesInput.fill(companyToEnter).catch(() => {});
      await page.waitForTimeout(500);

      const suggestion = page.locator("[class*='dropdown'], [role='option'], .sc-3a7efe48-3 div, div:has-text('" + companyToEnter + "')").first();
      if (await suggestion.isVisible().catch(() => false)) {
        await suggestion.click().catch(() => {});
      }
      await page.waitForTimeout(300);
    }
  }

  // 3. Colleges attended autocomplete
  const collegesInput = page.locator("fieldset:has-text('Colleges attended') input, input[placeholder*='typing an institute']").first();
  if (await collegesInput.isVisible().catch(() => false)) {
    const existingPill = await page.locator("fieldset:has-text('Colleges attended') [class*='component_pills_input'] span, fieldset:has-text('Colleges attended') [class*='kvNJWW']").count().catch(() => 0);
    const existingVal = await collegesInput.inputValue().catch(() => "");

    if (existingPill === 0 && !existingVal) {
      const collegeToEnter = resolveCollege(appConfig);
      if (!collegeToEnter) {
        return {
          status: "NEEDS_USER_INPUT",
          failedStep: "Step 2",
          reason: "MISSING_COLLEGE_INFO",
          details: "Colleges attended field is present, but education institution is not configured."
        };
      }

      await collegesInput.click().catch(() => {});
      await collegesInput.fill(collegeToEnter).catch(() => {});
      await page.waitForTimeout(500);

      const suggestion = page.locator("[class*='dropdown'], [role='option'], .sc-3a7efe48-3 div, div:has-text('" + collegeToEnter + "')").first();
      if (await suggestion.isVisible().catch(() => false)) {
        await suggestion.click().catch(() => {});
      }
      await page.waitForTimeout(300);
    }
  }

  // 4. Fill achievements if textarea is present and empty
  const achievementsTextarea = page.locator("textarea[name='achievements']").first();
  if (await achievementsTextarea.isVisible().catch(() => false)) {
    const currentVal = await achievementsTextarea.inputValue().catch(() => "");
    if (!currentVal) {
      const achievementsText = resolveAchievements(appConfig, job);
      await achievementsTextarea.fill(achievementsText).catch(() => {});
      await page.waitForTimeout(300);
    }
  }

  // 5. Check for visible field validation errors
  const errorElements = await page.locator(".error, .text-danger, [class*='error-message']").allInnerTexts().catch(() => []);
  const visibleErrors = errorElements.map(e => e.trim()).filter(Boolean);
  if (visibleErrors.length > 0) {
    return {
      status: "VALIDATION_ERROR",
      failedStep: "Step 2",
      reason: "FIELD_VALIDATION_ERROR",
      details: visibleErrors.join("; ")
    };
  }

  // 6. Click Save and continue or fallback link
  const saveBtn = page.locator("button[type='submit']:has-text('Save and continue'), button:has-text('Save and continue'), .multi_step_form_submit_container button").first();
  if (await saveBtn.isVisible().catch(() => false)) {
    await saveBtn.click().catch(() => {});
  } else {
    const skipLink = page.locator("div:has-text('Apply without completing profile'), a:has-text('Apply without completing profile')").first();
    if (await skipLink.isVisible().catch(() => false)) {
      await skipLink.click().catch(() => {});
    } else {
      return {
        status: "FAILED",
        failedStep: "Step 2",
        reason: "NAVIGATION_BUTTON_NOT_FOUND",
        details: "Neither Save and continue nor Apply without completing profile was visible."
      };
    }
  }

  // Verify transition to Step 3 (message to recruiter)
  const transitioned = await page.waitForFunction(() => {
    const hasStep3 = Boolean(document.querySelector("textarea[name='message']"));
    const hasStep2 = Boolean(document.querySelector(".multi_step_form_container, textarea[name='achievements']"));
    return hasStep3 || !hasStep2;
  }, { timeout: 8000 }).catch(() => false);

  if (!transitioned) {
    return {
      status: "UNVERIFIED",
      failedStep: "Step 2",
      reason: "TRANSITION_TIMEOUT",
      details: "Form remained on Step 2 after clicking Save and continue."
    };
  }

  return { status: "SUCCESS" };
}

/**
 * Generates a concise recruiter pitch note based on job details and candidate skills
 */
function generateRecruiterMessage(job, appConfig) {
  const title = job.title || "Full Stack Developer";
  const company = job.company || "your team";
  return `Hi,\n\nI am writing to express my interest in the ${title} position at ${company}. I have 3 years of experience specializing in .NET Core, Angular, Microservices, and SQL Server, building high-throughput and reliable enterprise applications. Given my hands-on background with scalable architectures and fast delivery cycles, I am confident I can make an immediate positive contribution to your team.\n\nLooking forward to hearing from you.\n\nBest regards,\nKshitij Varshney`;
}

/**
 * Handles Direct Message application modal (or Step 3 of multi-step):
 * - Confirms message textarea is populated
 * - Verifies attached resume exists
 * - Leaves follow-company checkbox unchanged unless explicitly configured
 * - Clicks Send
 * - Verifies positive confirmation signal before returning SUCCESS
 */
async function handleDirectMessageModal(page, job, appConfig) {
  const messageTextarea = page.locator("textarea[name='message'], textarea[placeholder*='message']").first();
  if (!(await messageTextarea.isVisible().catch(() => false))) {
    return {
      status: "FAILED",
      failedStep: "Direct Message",
      reason: "MESSAGE_FIELD_NOT_FOUND",
      details: "Recruiter message textarea not visible."
    };
  }

  const message = generateRecruiterMessage(job, appConfig);
  await messageTextarea.fill(message).catch(() => {});
  await page.waitForTimeout(400);

  // Verify resume attached
  const resumeChip = page.locator("[class*='sc-d023fd03'] img[alt*='icon'], [class*='dmeNbu'], div:has-text('.pdf'), span:has-text('.pdf')").first();
  const hasResume = await resumeChip.isVisible().catch(() => false);
  if (!hasResume) {
    const modalText = await page.innerText("body").catch(() => "");
    if (!modalText.includes(".pdf") && !modalText.includes("Resume")) {
      return {
        status: "UNVERIFIED",
        failedStep: "Direct Message",
        reason: "RESUME_NOT_ATTACHED",
        details: "No attached resume chip verified before submitting direct application."
      };
    }
  }

  // Click Send button
  const sendBtn = page.locator("button:has-text('Send')").first();
  if (!(await sendBtn.isVisible().catch(() => false))) {
    return {
      status: "FAILED",
      failedStep: "Direct Message",
      reason: "SEND_BUTTON_NOT_FOUND",
      details: "Send button not visible on direct application modal."
    };
  }

  await sendBtn.click();

  // Wait for post-send confirmation signal:
  // Modal dismissal OR success alert / notification OR card updating to "Applied"
  const confirmed = await page.waitForFunction(() => {
    const buttons = Array.from(document.querySelectorAll("button"));
    const sendButtonVisible = buttons.some(b => b.innerText && b.innerText.trim() === "Send");
    const messageFieldVisible = Boolean(document.querySelector("textarea[name='message']"));
    const successToast = Boolean(document.querySelector(".success, .toast-success, [class*='success'], [class*='alert-success']"));
    // Success if modal is closed and send button is gone, or success notification is present
    return (!sendButtonVisible && !messageFieldVisible) || successToast;
  }, { timeout: 10000 }).catch(() => false);

  if (!confirmed) {
    const errorText = await page.locator(".error, .text-danger, [class*='error-message']").allInnerTexts().catch(() => []);
    if (errorText.length > 0) {
      return {
        status: "VALIDATION_ERROR",
        failedStep: "Direct Message",
        reason: "SUBMISSION_VALIDATION_ERROR",
        details: errorText.join("; ")
      };
    }

    return {
      status: "UNVERIFIED",
      failedStep: "Direct Message",
      reason: "CONFIRMATION_TIMEOUT",
      details: "Send was clicked, but application submission confirmation was not observed within 10s."
    };
  }

  return { status: "SUCCESS" };
}

/**
 * Backward compatibility alias for Step 3
 */
const handleModalStep3 = handleDirectMessageModal;

/**
 * Processes a single Cutshort job application end-to-end with modal flow detection and lifecycle management
 */
async function processSingleJob(page, history, stats, options = {}) {
  const { dryRun = false, cardLocator = null, knownJob = null } = options;
  stats.processed += 1;

  let job = knownJob;
  if (!job && cardLocator) {
    job = await extractJobCardDetails(cardLocator);
  }

  const jobId = extractCutshortJobId(job);
  if (!jobId) {
    stats.failed += 1;
    return { status: "FAILED", reason: "MISSING_JOB_ID" };
  }

  job.jobId = jobId;

  // Check history
  if (history.jobs[jobId] && isTerminalHistoryStatus(history.jobs[jobId].status)) {
    stats.alreadyProcessed += 1;
    return { status: history.jobs[jobId].status, alreadyProcessed: true };
  }

  if (dryRun) {
    console.log(`[DRY-RUN] Eligible job: ${jobId} | ${job.title} at ${job.company}`);
    noteHistory(history, job, "DRY_RUN_ELIGIBLE");
    return { status: "DRY_RUN_ELIGIBLE", job };
  }

  // Pre-condition: Check if an application modal is already open from a previous job before interacting with card
  if (cardLocator) {
    const modalAlreadyOpen = await isModalOpen(page);
    if (modalAlreadyOpen) {
      const closed = await ensureModalClosed(page);
      if (!closed) {
        const modalStuck = {
          status: "FAILED",
          failedStep: "Pre-Apply",
          reason: "PREVIOUS_MODAL_STUCK_OPEN",
          details: "A previous modal remained open and blocked interaction with subsequent job cards."
        };
        return recordUnsuccessfulJob(history, stats, job, modalStuck);
      }
    }

    // Click Apply Now button on the card
    const applyNowBtn = cardLocator.locator("button:has-text('Apply now')").first();
    if (await applyNowBtn.isVisible().catch(() => false)) {
      await applyNowBtn.click();
      await page.waitForTimeout(1500);
    }
  }

  const appConfig = options.appConfig || readJson(CONFIG_FILE, {});

  // Detect which modal flow Cutshort presented
  const flow = await detectApplicationFlow(page);

  if (flow.type === "DIRECT_MESSAGE_APPLICATION") {
    // Flow 1: Direct application modal (recruiter message + resume)
    const directResult = await handleDirectMessageModal(page, job, appConfig);
    if (directResult.status !== "SUCCESS") {
      directResult.detectedFlow = flow.type;
      await ensureModalClosed(page);
      return recordUnsuccessfulJob(history, stats, job, directResult);
    }
  } else if (flow.type === "MULTI_STEP_APPLICATION") {
    // Flow 2: Multi-step profile completion modal
    const step1 = await handleModalStep1(page, appConfig);
    if (step1.status !== "SUCCESS") {
      step1.detectedFlow = flow.type;
      await ensureModalClosed(page);
      return recordUnsuccessfulJob(history, stats, job, step1);
    }

    const step2 = await handleModalStep2(page, appConfig, job);
    if (step2.status !== "SUCCESS") {
      step2.detectedFlow = flow.type;
      await ensureModalClosed(page);
      return recordUnsuccessfulJob(history, stats, job, step2);
    }

    const step3 = await handleDirectMessageModal(page, job, appConfig);
    if (step3.status !== "SUCCESS") {
      step3.detectedFlow = flow.type;
      await ensureModalClosed(page);
      return recordUnsuccessfulJob(history, stats, job, step3);
    }
  } else if (flow.type === "UNKNOWN_APPLICATION") {
    const unknownResult = {
      status: "FAILED",
      failedStep: "Modal Detection",
      reason: "UNKNOWN_APPLICATION_MODAL",
      details: `Active modal could not be identified reliably. Initial text: ${flow.rawText || "N/A"}`,
      detectedFlow: "UNKNOWN_APPLICATION"
    };
    await ensureModalClosed(page);
    return recordUnsuccessfulJob(history, stats, job, unknownResult);
  } else {
    // Modal did not open after clicking Apply now
    const noModalResult = {
      status: "FAILED",
      failedStep: "Apply Now Click",
      reason: "APPLICATION_MODAL_DID_NOT_OPEN",
      details: "Apply now button was clicked, but no application modal opened.",
      detectedFlow: "NONE"
    };
    return recordUnsuccessfulJob(history, stats, job, noModalResult);
  }

  // Ensure modal is closed before completing
  await ensureModalClosed(page);

  // Successful submission
  stats.applied += 1;
  noteHistory(history, job, "APPLIED", {
    confirmationObserved: true,
    submissionAttempted: true,
    detectedFlow: flow.type
  });
  saveHistory(history);
  console.log(`Successfully applied: ${jobId} | ${job.title} at ${job.company}`);
  return { status: "APPLIED", job, detectedFlow: flow.type };
}

/**
 * Records an unsuccessful or uncertain job with full diagnostic details
 */
function recordUnsuccessfulJob(history, stats, job, result) {
  const status = result.status || "UNVERIFIED";
  const failedStep = result.failedStep || "Unknown";
  const reason = result.reason || "STEP_FAILED";
  const details = result.details || "";
  const detectedFlow = result.detectedFlow || "Unknown";

  if (status === "NEEDS_USER_INPUT") {
    stats.needsUserInput += 1;
  } else if (status === "VALIDATION_ERROR" || status === "FAILED") {
    stats.failed += 1;
  } else {
    stats.unverified += 1;
  }

  const diagnosticRecord = {
    detectedFlow,
    failedStep,
    reason,
    details,
    submissionAttempted: Boolean(result.submissionAttempted),
    confirmationObserved: false
  };

  noteHistory(history, job, status, diagnosticRecord);
  saveHistory(history);

  const unverifiedEntry = {
    jobId: job.jobId,
    title: job.title,
    company: job.company,
    status,
    detectedFlow,
    failedStep,
    reason,
    details
  };

  if (!stats.unverifiedJobs) {
    stats.unverifiedJobs = [];
  }
  stats.unverifiedJobs.push(unverifiedEntry);

  console.log(`${status}: ${job.jobId} | ${job.title} at ${job.company} | Flow: ${detectedFlow} | Step: ${failedStep} | Reason: ${reason}`);
  return { status, reason, failedStep, details, detectedFlow, job };
}

/**
 * Resolves the maximum number of jobs to process.
 * Priority: options.limit -> process.argv (--limit) -> appConfig.automation.cutshortLimit -> Infinity (all eligible jobs)
 */
function resolveLimit(options = {}, appConfig = {}) {
  // 1. Explicit option passed
  if (options.limit !== undefined && options.limit !== null) {
    const val = Number(options.limit);
    if (Number.isFinite(val) && val > 0) return val;
    if (options.limit === Infinity || options.limit === "unlimited") return Number.POSITIVE_INFINITY;
  }

  // 2. CLI flag --limit <N>
  if (typeof process !== "undefined" && Array.isArray(process.argv)) {
    const limitIdx = process.argv.indexOf("--limit");
    if (limitIdx !== -1 && process.argv[limitIdx + 1]) {
      const val = parseInt(process.argv[limitIdx + 1], 10);
      if (Number.isInteger(val) && val > 0) return val;
    }
  }

  // 3. Config file override
  const configLimit = appConfig?.automation?.cutshortLimit || appConfig?.automation?.jobLimit;
  if (Number.isInteger(configLimit) && configLimit > 0) {
    return configLimit;
  }

  // 4. Default: Process ALL eligible discoverable jobs
  return Number.POSITIVE_INFINITY;
}

/**
 * Discovers and loads all available job cards on Cutshort,
 * handling lazy-loading scroll and Load More controls where practical.
 */
async function discoverJobCards(page, options = {}) {
  const { maxScrollAttempts = 3, scrollDelayMs = 1000 } = options;
  const cardSelector = "div.sc-3010035d-1, div:not(:has(div.sc-3010035d-1)):has(button:has-text('Apply now'))";

  let previousCount = await page.locator(cardSelector).count().catch(() => 0);
  let scrollAttempts = 0;

  // Check for explicit "Load more" button
  const loadMoreBtn = page.locator("button:has-text('Load more'), button:has-text('Show more'), button:has-text('Load More')").first();
  if (await loadMoreBtn.isVisible().catch(() => false)) {
    while (await loadMoreBtn.isVisible().catch(() => false) && scrollAttempts < maxScrollAttempts) {
      await loadMoreBtn.click().catch(() => {});
      await page.waitForTimeout(scrollDelayMs);
      scrollAttempts++;
      const currentCount = await page.locator(cardSelector).count().catch(() => 0);
      if (currentCount <= previousCount) break;
      previousCount = currentCount;
    }
  }

  // Check lazy-loading scroll
  let idleScrolls = 0;
  while (scrollAttempts < maxScrollAttempts && idleScrolls < 2) {
    const prevScrollHeight = await page.evaluate(() => document.body ? document.body.scrollHeight : 0).catch(() => 0);
    await page.evaluate(() => window.scrollBy(0, window.innerHeight * 2)).catch(() => {});
    await page.waitForTimeout(scrollDelayMs);

    const currentCount = await page.locator(cardSelector).count().catch(() => 0);
    const newScrollHeight = await page.evaluate(() => document.body ? document.body.scrollHeight : 0).catch(() => 0);

    if (currentCount > previousCount) {
      previousCount = currentCount;
      idleScrolls = 0;
    } else if (newScrollHeight === prevScrollHeight) {
      idleScrolls++;
    } else {
      idleScrolls++;
    }
    scrollAttempts++;
  }

  // Scroll back to top so cards can be processed cleanly from top to bottom
  await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
  await page.waitForTimeout(400);

  const finalCount = await page.locator(cardSelector).count().catch(() => 0);
  const stillHasLoadMore = await loadMoreBtn.isVisible().catch(() => false);

  let paginationStatus = "";
  let hasUndiscoveredCardsOrPages = false;

  if (stillHasLoadMore) {
    hasUndiscoveredCardsOrPages = true;
    paginationStatus = `Active 'Load more' button remains visible. More matching jobs likely exist beyond ${finalCount} loaded cards.`;
  } else if (scrollAttempts >= maxScrollAttempts && idleScrolls === 0) {
    hasUndiscoveredCardsOrPages = true;
    paginationStatus = `Scroll threshold reached (${maxScrollAttempts} scrolls). Additional lazy-loaded jobs may exist.`;
  } else {
    hasUndiscoveredCardsOrPages = false;
    paginationStatus = `All discoverable job cards loaded (${finalCount} cards). Reached end of scrollable list with no active pagination controls.`;
  }

  return {
    locator: page.locator(cardSelector),
    count: finalCount,
    hasUndiscoveredCardsOrPages,
    paginationStatus
  };
}

/**
 * Main automation run loop for Cutshort
 */
async function runCutshortAutomation(options = {}) {
  const appConfig = options.appConfig || readJson(CONFIG_FILE, {});
  const limit = resolveLimit(options, appConfig);
  const dryRun = Boolean(options.dryRun);
  const inspectOnly = Boolean(options.inspectOnly);

  const history = options.history || loadHistory();
  const stats = options.stats || createCurrentRunStats();
  stats.totalTrackedBefore = Object.keys(history.jobs || {}).length;

  let context = options.context || null;
  let page = options.page || null;
  const isExternalPage = Boolean(options.page);

  try {
    if (!page) {
      const browserConfig = loadBrowserConfig();
      context = await launchEdge(browserConfig);
      page = await context.newPage();

      console.log("Navigating to Cutshort...");
      await navigateToViewJobs(page);

      if (await hasCutshortSecurityCheck(page)) {
        console.warn("Security check / CAPTCHA detected on Cutshort. Stopping safely.");
        return stats;
      }

      if (await isCutshortLoginRequired(page)) {
        console.warn("Login required for Cutshort. Please run manual Edge login first.");
        return stats;
      }

      // Apply <= 3 years experience filter
      console.log("Applying Experience range filter (max 3 years)...");
      await applyExperienceFilter(page, MAX_EXPERIENCE_FILTER_YEARS);
    }

    // Discover all available job cards
    const discovery = await discoverJobCards(page, options);
    const jobCards = discovery.locator;
    const count = discovery.count;
    stats.jobsDiscovered = count;
    stats.hasUndiscoveredCardsOrPages = discovery.hasUndiscoveredCardsOrPages;
    stats.paginationStatus = discovery.paginationStatus;
    console.log(`Discovered ${count} job cards. (${discovery.paginationStatus})`);

    if (inspectOnly) {
      console.log("Inspection only requested. Done.");
      return stats;
    }

    // Pre-classify all cards to establish exact discovery & eligibility counts
    const scannedJobs = [];
    for (let i = 0; i < count; i++) {
      const card = jobCards.nth(i);
      const isVisible = await card.isVisible().catch(() => false);
      if (!isVisible) continue;

      const job = await extractJobCardDetails(card);
      const jobId = extractCutshortJobId(job);
      if (!jobId) continue;

      const isExcluded = Boolean(history.jobs[jobId] && isTerminalHistoryStatus(history.jobs[jobId].status));
      scannedJobs.push({ card, job, jobId, isExcluded });
    }

    stats.jobsExcludedHistory = scannedJobs.filter(j => j.isExcluded).length;
    stats.alreadyProcessed = stats.jobsExcludedHistory;
    stats.eligibleNewJobs = scannedJobs.filter(j => !j.isExcluded).length;

    console.log(`Summary before processing: Discovered: ${stats.jobsDiscovered} | Excluded by history: ${stats.jobsExcludedHistory} | Eligible new: ${stats.eligibleNewJobs} | Target limit: ${Number.isFinite(limit) ? limit : "Unlimited"}`);

    // Process eligible jobs sequentially
    for (const item of scannedJobs) {
      if (item.isExcluded) {
        continue;
      }

      if (stats.attempted >= limit) {
        stats.notAttemptedReason = `Configured limit reached (Limit: ${limit})`;
        break;
      }

      // Guard: Before interacting with card, ensure no modal is lingering
      if (await isModalOpen(page)) {
        const closed = await ensureModalClosed(page);
        if (!closed) {
          console.warn("Stale modal could not be dismissed. Halting to avoid clicking through overlay.");
          stats.notAttemptedReason = "Halted early: Stale modal from previous job could not be dismissed";
          break;
        }
      }

      stats.newJobsConsidered += 1;
      stats.attempted += 1;
      await processSingleJob(page, history, stats, {
        dryRun,
        cardLocator: item.card,
        knownJob: item.job,
        appConfig
      });
    }

    stats.jobsNotAttempted = Math.max(0, stats.eligibleNewJobs - (stats.attempted || 0));
    if (stats.jobsNotAttempted === 0) {
      stats.notAttemptedReason = "None (all eligible jobs attempted)";
    } else if (!stats.notAttemptedReason || stats.notAttemptedReason === "None") {
      stats.notAttemptedReason = stats.attempted >= limit ? `Configured limit reached (Limit: ${limit})` : "Processing ended early";
    }

    stats.totalTrackedAfter = Object.keys(history.jobs).length;
    console.log(formatAutomationSummary(stats));
    return stats;
  } finally {
    if (!isExternalPage && context) {
      await context.close().catch(() => {});
    }
  }
}

module.exports = {
  extractCutshortJobId,
  extractJobCardDetails,
  formatNoticePeriodDate,
  resolveCollege,
  resolvePastCompanies,
  resolveAchievements,
  generateRecruiterMessage,
  isTerminalHistoryStatus,
  createCurrentRunStats,
  formatAutomationSummary,
  noteHistory,
  loadHistory,
  saveHistory,
  isModalOpen,
  ensureModalClosed,
  detectApplicationFlow,
  navigateToViewJobs,
  applyExperienceFilter,
  handleModalStep1,
  handleModalStep2,
  handleModalStep3,
  handleDirectMessageModal,
  processSingleJob,
  recordUnsuccessfulJob,
  resolveLimit,
  discoverJobCards,
  runCutshortAutomation,
  DEFAULT_URL,
  MAX_EXPERIENCE_FILTER_YEARS
};

if (require.main === module) {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const inspectOnly = args.includes("--inspect-only");
  const limitIdx = args.indexOf("--limit");
  const limit = limitIdx !== -1 && args[limitIdx + 1] ? parseInt(args[limitIdx + 1], 10) : Number.POSITIVE_INFINITY;

  runCutshortAutomation({ limit, dryRun, inspectOnly }).catch(err => {
    console.error("Cutshort Automation error:", err);
    process.exit(1);
  });
}
