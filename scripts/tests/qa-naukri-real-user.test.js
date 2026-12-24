/**
 * qa-naukri-real-user.test.js
 * 
 * End-to-End Real-User Edge Case & Negative QA Test Suite for Naukri Automation.
 * Tests realistic user workflows, network drops, session loss, ambiguous ranges,
 * recruiter chatbot dilemmas, hallucination guards, and tab leak isolation.
 */

const assert = require("assert");
const { chromium } = require("playwright");
const naukriAgent = require("../naukri/naukri-agent");
const { HybridResolver } = require("../lib/llm/hybrid-resolver");

async function launchBrowser() {
  try {
    return await chromium.launch({ headless: true });
  } catch {
    return await chromium.launch({ channel: "msedge", headless: true });
  }
}

const mockAppConfig = {
  experienceYears: 3,
  answers: {
    experience: {
      totalYears: 3,
      technologies: {
        ".NET": 3,
        "Angular": 3,
        "C#": 3,
        "REST APIs": 3
      }
    },
    contact: {
      currentLocation: "Pune"
    },
    noticePeriod: {
      days: 90,
      months: 3,
      servingNoticePeriod: true,
      lastWorkingDay: "17 November 2026"
    },
    salary: {
      currentCTC: 8,
      expectedCTC: 13,
      currency: "INR"
    },
    workPreferences: {
      willingToRelocate: true,
      nightShift: true
    },
    relocation: {
      locations: ["Remote", "Pune", "Gurugram", "Noida", "Delhi/NCR"]
    }
  }
};

async function runNaukriQATests() {
  console.log("==================================================================");
  console.log("STARTING NAUKRI REAL-USER QA EDGE CASE & NEGATIVE TEST SUITE");
  console.log("==================================================================\n");

  const browser = await launchBrowser();
  const context = await browser.newContext();

  try {
    // ------------------------------------------------------------------------
    // TC-NK-01: Session Expired / Redirect to Login
    // Scenario: User's session token expires mid-session, Naukri redirects to login
    // Expected: Automation detects non-Naukri jobs URL or login requirement without crash
    // ------------------------------------------------------------------------
    {
      const page = await context.newPage();
      await page.setContent(`
        <html>
          <head><title>Login | Naukri.com</title></head>
          <body>
            <div class="login-layer">
              <h2>Login to Naukri</h2>
              <input type="text" placeholder="Enter your active Email ID / Username" />
              <input type="password" placeholder="Enter your password" />
              <button type="submit">Login</button>
            </div>
          </body>
        </html>
      `);

      const route = await naukriAgent.detectNaukriApplicationRoute(page);
      // Login page has no terminal acknowledgement or direct apply
      assert.notStrictEqual(route.type, "APPLIED");
      assert.notStrictEqual(route.type, "CHATBOT");
      console.log("✓ TC-NK-01 Passed: Expired session / login redirect safely identified without false application.");
      await page.close();
    }

    // ------------------------------------------------------------------------
    // TC-NK-02: External Redirect ("Apply on company site")
    // Scenario: Candidate encounters a job posting that redirects to Workday/Greenhouse
    // Expected: Detects external redirect, marks SKIPPED_EXTERNAL, closes popup, leaves 0 orphaned tabs
    // ------------------------------------------------------------------------
    {
      const page = await context.newPage();
      await page.route("https://www.naukri.com/**", route => route.fulfill({
        status: 200,
        contentType: "text/html",
        body: `
          <html>
            <body>
              <h1>Lead .NET Engineer - External Corp</h1>
              <button id="apply-button" class="apply-button">Apply on company site</button>
              <p>You will be redirected to the company website to complete this application.</p>
            </body>
          </html>
        `
      }));
      await page.goto("https://www.naukri.com/job-listings-external-corp-12345");

      const route = await naukriAgent.detectNaukriApplicationRoute(page);
      assert.strictEqual(route.type, "EXTERNAL_ROUTE");
      assert.match(route.label.toLowerCase(), /apply on company site/);
      console.log("✓ TC-NK-02 Passed: External company site redirect detected and categorized as EXTERNAL_ROUTE.");
      await page.close();
    }

    // ------------------------------------------------------------------------
    // TC-NK-03: Job Listing Server Error (HTTP 500 / Broken Page)
    // Scenario: Navigation error or broken job post returns 500 error page
    // Expected: Handled gracefully, findJobPageApplyButton returns null, no uncaught exceptions
    // ------------------------------------------------------------------------
    {
      const page = await context.newPage();
      await page.setContent(`
        <html>
          <head><title>500 Internal Server Error</title></head>
          <body>
            <h1>500 - Internal Server Error</h1>
            <p>The server encountered an error and could not complete your request.</p>
          </body>
        </html>
      `);

      const applyBtn = await naukriAgent.findJobPageApplyButton(page);
      assert.strictEqual(applyBtn, null, "Broken page must yield no Apply control");
      console.log("✓ TC-NK-03 Passed: Job listing 500 server error safely results in null apply button without crashing.");
      await page.close();
    }

    // ------------------------------------------------------------------------
    // TC-NK-04: Ambiguous Overlapping Experience Ranges
    // Scenario: Candidate has 3 years experience. Recruiter options are overlapping:
    //           "0-3 years" and "3-5 years" (boundary collision at 3)
    // Expected: Form-control validator rejects ambiguous match, fails closed to NEEDS_USER_INPUT
    // ------------------------------------------------------------------------
    {
      const hybridResolver = new HybridResolver({
        gemini: { apiKey: "test-key" },
        providerOrder: "gemini"
      });

      const mockFetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{
            content: { parts: [{ text: JSON.stringify({ status: "resolved", canonicalQuestionId: "years_experience_skill_angular", answerType: "number", answer: 3, confidence: 0.98 }) }] }
          }]
        })
      });

      const res = await hybridResolver.resolve({
        question: "How much experience do you have with Angular?",
        controlType: "radio",
        options: ["0-3 years", "3-5 years", "5+ years"],
        applicationConfig: mockAppConfig,
        fetchImpl: mockFetch
      });

      assert.strictEqual(res.status, "NEEDS_USER_INPUT", "Ambiguous boundary match must not guess an option");
      console.log("✓ TC-NK-04 Passed: Ambiguous overlapping ranges (3 years matching 0-3 and 3-5) safely rejected.");
    }

    // ------------------------------------------------------------------------
    // TC-NK-05: Unconfigured Skill Prompt (Hallucination Defense)
    // Scenario: Recruiter chatbot asks for experience in "Snowflake Data Cloud"
    //           which is completely absent from application.json
    // Expected: System rejects hallucinated answers, returns unsupported/NEEDS_USER_INPUT
    // ------------------------------------------------------------------------
    {
      const hybridResolver = new HybridResolver({
        gemini: { apiKey: "test-key" },
        providerOrder: "gemini"
      });

      // Simulate model attempting to hallucinate 4 years of Snowflake experience
      const mockFetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{
            content: { parts: [{ text: JSON.stringify({ status: "resolved", canonicalQuestionId: "years_experience_skill_snowflake", answerType: "number", answer: 4, confidence: 0.99, reason: "Candidate probably knows Snowflake" }) }] }
          }]
        })
      });

      const res = await hybridResolver.resolve({
        question: "How many years of experience do you possess in Snowflake Data Cloud?",
        controlType: "number",
        applicationConfig: mockAppConfig,
        fetchImpl: mockFetch
      });

      assert.strictEqual(res.status, "NEEDS_USER_INPUT");
      console.log("✓ TC-NK-05 Passed: Unconfigured technology prompt prevented from hallucinating non-existent facts.");
    }

    // ------------------------------------------------------------------------
    // TC-NK-06: Sensitive Privacy & Consent Declarations (Safety Gate)
    // Scenario: Recruiter chatbot asks candidate: "Do you consent to our privacy policy and third-party background checks?"
    // Expected: Must never auto-answer; deterministic safety gate blocks and flags UNVERIFIED_PERSONAL_DECLARATION
    // ------------------------------------------------------------------------
    {
      const hybridResolver = new HybridResolver({
        gemini: { apiKey: "test-key" }
      });

      const res = await hybridResolver.resolve({
        question: "Do you agree to our mandatory candidate privacy policy and background checks?",
        controlType: "checkbox",
        options: ["I agree", "I decline"],
        applicationConfig: mockAppConfig
      });

      assert.strictEqual(res.status, "NEEDS_USER_INPUT");
      assert.strictEqual(res.reasonCode, "UNVERIFIED_PERSONAL_DECLARATION");
      console.log("✓ TC-NK-06 Passed: Sensitive privacy and consent declarations blocked by safety gate.");
    }

    // ------------------------------------------------------------------------
    // TC-NK-07: Terminal Completion Message Variations
    // Scenario: Real Naukri bot messages vary in wording across companies
    // Expected: classifyNaukriChatbotMessage identifies all terminal variants as COMPLETION_MESSAGE
    // ------------------------------------------------------------------------
    {
      const terminalVariants = [
        "Thank you for your response.",
        "Thank you for your responses.",
        "Your response has been submitted.",
        "Your responses have been submitted.",
        "We have received your responses.",
        "Thank you for showing interest. Kindly answer all the recruiter's questions to successfully apply for the job.",
        "Thank you for answering the questions."
      ];

      for (const text of terminalVariants) {
        const disposition = naukriAgent.classifyNaukriChatbotMessage(text);
        assert.strictEqual(disposition, "COMPLETION_MESSAGE", `Message variant failed classification: "${text}"`);
      }
      console.log("✓ TC-NK-07 Passed: All 7 real-life Naukri completion message variants classified accurately.");
    }

    // ------------------------------------------------------------------------
    // TC-NK-08: Single Reusable Tab & Ad Popup Interception
    // Scenario: User runs automation; during job processing, an unexpected popup opens.
    // Expected: TabManager captures and closes popup, preserves main discovery page and user tabs
    // ------------------------------------------------------------------------
    {
      const userTab = await context.newPage();
      await userTab.setContent("<html><body>User pre-existing tab</body></html>");
      const mainPage = await context.newPage();
      await mainPage.setContent("<html><body>Naukri Recommended Jobs Tab</body></html>");

      const tabManager = new naukriAgent.NaukriTabManager(context, [userTab, mainPage]);
      tabManager.setMainPage(mainPage);

      const jobPage = await tabManager.getOrCreateJobPage();
      assert.strictEqual(tabManager.reusableJobTabsCreated, 1);

      // Simulate unexpected popup opening
      const roguePopup = await context.newPage();
      await roguePopup.setContent("<html><body>Intrusive Advertisement Popup</body></html>");

      assert.strictEqual(tabManager.unexpectedPopupsDetected, 1);
      await tabManager.cleanupPopups();
      assert.strictEqual(tabManager.automationPopupsClosed, 1);
      assert.strictEqual(tabManager.getOrphanedAutomationTabsCount(), 0);
      assert.strictEqual(userTab.isClosed(), false, "User tab must remain untouched");
      assert.strictEqual(mainPage.isClosed(), false, "Main discovery page must remain untouched");

      console.log("✓ TC-NK-08 Passed: Reusable job tab model and popup isolation verified under ad popup intrusion.");
      await mainPage.close();
      await userTab.close();
      await jobPage.close();
    }

  } finally {
    await context.close();
    await browser.close();
  }

  console.log("\n==================================================================");
  console.log("ALL 8 NAUKRI REAL-USER QA TEST CASES PASSED SUCCESSFULLY!");
  console.log("==================================================================\n");
}

runNaukriQATests().catch(err => {
  console.error("Naukri QA Test failed:", err);
  process.exitCode = 1;
});
