const assert = require("assert");
const path = require("path");
const { chromium } = require("playwright");
const {
  SECTION_ORDER,
  processSection,
  NaukriTabManager,
  findJobPageApplyButton,
  loadHistory,
  saveHistory
} = require("../naukri/naukri-agent");

async function runTabManagementTests() {
  console.log("Running comprehensive Naukri tab management & reusable tab regression tests...\n");

  const browser = await chromium.launch({ channel: "msedge", headless: true });
  const context = await browser.newContext();

  try {
    // 1. Simulate a pre-existing user tab that existed before automation started
    const userPreExistingTab = await context.newPage();
    await userPreExistingTab.setContent("<html><body><h1>Pre-existing User Tab</h1></body></html>");
    const initialPages = context.pages();
    assert.strictEqual(initialPages.length, 1, "One pre-existing user tab exists initially");

    // 2. Initialize TabManager with the pre-existing user tabs
    const tabManager = new NaukriTabManager(context, initialPages);
    assert.strictEqual(tabManager.reusableJobTabsCreated, 0);

    // 3. Initialize Main Discovery Tab
    const mainPage = await context.newPage();
    tabManager.setMainPage(mainPage);
    assert.strictEqual(tabManager.mainPage, mainPage);

    // 4. Create Reusable Job Tab once
    const jobPage = await tabManager.getOrCreateJobPage();
    assert.strictEqual(tabManager.reusableJobTabsCreated, 1);
    assert.strictEqual(tabManager.jobPage, jobPage);

    // Verify 1 main Naukri tab + 1 reusable job tab (+ 1 user tab = 3 total)
    assert.strictEqual(context.pages().length, 3);
    assert.strictEqual(tabManager.getOrphanedAutomationTabsCount(), 0);

    // Setup routes for the 20 test jobs
    await context.route("https://www.naukri.com/job-listings-**", async (route) => {
      const url = route.request().url();
      const jobIdMatch = url.match(/job-(\d+)/);
      const jobId = jobIdMatch ? `job-${jobIdMatch[1]}` : "job-unknown";
      const idNum = jobIdMatch ? Number(jobIdMatch[1]) : 0;

      if (idNum === 7) {
        // Job 7: server error / failure
        return route.fulfill({
          status: 500,
          contentType: "text/html",
          body: `<html><body><h1>500 Internal Server Error</h1></body></html>`
        });
      }

      if (idNum === 5 || idNum === 16) {
        // External jobs
        return route.fulfill({
          status: 200,
          contentType: "text/html",
          body: `<html><body><h1>Senior Engineer</h1><button id="apply-button" class="apply-button">Apply on company site</button></body></html>`
        });
      }

      if (idNum === 3 || idNum === 14) {
        // Needs user input (chatbot with unresolvable question)
        return route.fulfill({
          status: 200,
          contentType: "text/html",
          body: `<html><body><h1>Senior Engineer</h1>
            <button id="apply-button" class="apply-button">Apply</button>
            <div class="chatbot_Drawer" style="display:block;">
              <div class="chatbot_MessageContainer">
                <div class="botMsg msg">What is your favorite extraterrestrial destination?</div>
                <input type="text" name="alien_target" />
              </div>
            </div>
          </body></html>`
        });
      }

      if (idNum === 18) {
        // Unknown route: has apply button, but clicking it stays on an unclassifiable page
        return route.fulfill({
          status: 200,
          contentType: "text/html",
          body: `<html><body>
            <h1>Unknown Route Job</h1>
            <button id="apply-button" class="apply-button">Apply</button>
            <div>Random page content without drawer or saveApply</div>
          </body></html>`
        });
      }

      // Default: Direct apply job with valid apply button and terminal success
      return route.fulfill({
        status: 200,
        contentType: "text/html",
        body: `<html><body>
          <h1>Senior Full Stack Engineer ${jobId}</h1>
          <button id="apply-button" class="apply-button">Apply</button>
          <div class="chatbot_Drawer" style="display:block;">
            <div class="chatbot_MessageContainer">
              <div class="botMsg msg">Thank you for your responses.</div>
            </div>
          </div>
        </body></html>`
      });
    });

    const mockAppConfig = {
      answers: {
        contact: { currentLocation: "Pune" },
        workPreferences: { willingToRelocate: true }
      }
    };
    const mockProfile = {};
    const mockHistory = { jobs: {}, noSave: true };

    // Define 20 jobs across all 5 sections
    const jobsBySection = {
      "Handpicked for you": Array.from({ length: 12 }, (_, i) => ({
        jobId: `job-${i + 1}`,
        title: `Handpicked Job ${i + 1}`,
        company: `Company ${i + 1}`,
        url: `https://www.naukri.com/job-listings-job-${i + 1}`,
        hasSelectableCheckbox: true
      })),
      "Applies": [
        { jobId: "job-13", title: "Applies Job 13", company: "Company 13", url: "https://www.naukri.com/job-listings-job-13", hasSelectableCheckbox: true },
        { jobId: "job-14", title: "Applies Job 14", company: "Company 14", url: "https://www.naukri.com/job-listings-job-14", hasSelectableCheckbox: true }
      ],
      "Profile": [
        { jobId: "job-15", title: "Profile Job 15", company: "Company 15", url: "https://www.naukri.com/job-listings-job-15", hasSelectableCheckbox: true },
        { jobId: "job-16", title: "Profile Job 16", company: "Company 16", url: "https://www.naukri.com/job-listings-job-16", hasSelectableCheckbox: true }
      ],
      "Preferences": [
        { jobId: "job-17", title: "Preferences Job 17", company: "Company 17", url: "https://www.naukri.com/job-listings-job-17", hasSelectableCheckbox: true },
        { jobId: "job-18", title: "Preferences Job 18", company: "Company 18", url: "https://www.naukri.com/job-listings-job-18", hasSelectableCheckbox: true }
      ],
      "You might like": [
        { jobId: "job-19", title: "You might like Job 19", company: "Company 19", url: "https://www.naukri.com/job-listings-job-19", hasSelectableCheckbox: true },
        { jobId: "job-20", title: "You might like Job 20", company: "Company 20", url: "https://www.naukri.com/job-listings-job-20", hasSelectableCheckbox: true }
      ]
    };

    function renderMainSection(sectionName) {
      const sectionJobs = jobsBySection[sectionName] || [];
      const tabs = SECTION_ORDER.map(sec =>
        `<button role="tab" class="tab-list-item ${sec === sectionName ? "active" : ""}" aria-selected="${sec === sectionName}">${sec} (${(jobsBySection[sec] || []).length})</button>`
      ).join("");

      const articles = sectionJobs.map(j => `
        <article data-job-id="${j.jobId}">
          <label class="dspIB saveJobContainer tuple-check-box" for="cb-${j.jobId}">
            <input type="checkbox" id="cb-${j.jobId}" class="tuple-check-input" style="opacity:0;width:18px;height:18px;">
            <i class="dspIB naukicon naukicon-ot-checkbox" aria-hidden="true"></i>
          </label>
          <a class="title" href="${j.url}">${j.title}</a>
          <span class="companyName">${j.company}</span>
        </article>
      `).join("");

      return `
        <div class="tabs-container">${tabs}</div>
        <button id="apply-button">Apply</button>
        <div id="job-list">${articles}</div>
      `;
    }

    // Process all 5 sections sequentially covering 20 jobs
    let totalProcessedCount = 0;

    for (const sectionName of SECTION_ORDER) {
      console.log(`\n--- Testing Section: ${sectionName} ---`);
      await mainPage.setContent(renderMainSection(sectionName));

      const secObj = { name: sectionName };

      // In Job 9 and Job 10 (which are in "Handpicked for you"), simulate unexpected popups
      if (sectionName === "Handpicked for you") {
        const currentJobPage = tabManager.jobPage;
        const originalGoto = currentJobPage.goto.bind(currentJobPage);
        let openedJob9 = false;
        let openedJob10 = false;

        currentJobPage.goto = async (targetUrl, opts) => {
          // For Job 9, open an unexpected popup tab on initial navigation
          if (targetUrl.includes("job-9") && !openedJob9) {
            openedJob9 = true;
            const popup = await context.newPage();
            await popup.setContent("<html><body>Unexpected Popup from Job 9</body></html>");
          }
          // For Job 10, open an unexpected popup tab with external URL on initial navigation
          if (targetUrl.includes("job-10") && !openedJob10) {
            openedJob10 = true;
            const popup = await context.newPage();
            await popup.setContent("<html><body>External Redirect Popup from Job 10</body></html>");
          }
          return originalGoto(targetUrl, opts);
        };
      }

      // Before section "Profile", simulate closed/crashed reusable jobPage to verify recreation
      if (sectionName === "Profile") {
        console.log("[Test] Simulating closed reusable jobPage before Profile section...");
        await tabManager.jobPage.close();
      }

      const res = await processSection(
        mainPage,
        secObj,
        mockHistory,
        mockAppConfig,
        mockProfile,
        false, // inspectOnly
        false, // dryRun
        Number.POSITIVE_INFINITY,
        {},
        tabManager
      );

      totalProcessedCount += res.processedJobs;

      // Verify that after each section, exactly 1 main tab + 1 reusable job tab exist (+ user tab = 3)
      assert.strictEqual(context.pages().length, 3, `Context must contain exactly 3 pages after section ${sectionName}`);
      assert.strictEqual(tabManager.getOrphanedAutomationTabsCount(), 0, "No orphaned tabs after section");
      assert.strictEqual(userPreExistingTab.isClosed(), false, "User pre-existing tab must never be closed");
    }

    assert.strictEqual(totalProcessedCount, 20, "All 20 sequential jobs must be processed");

    // 5. Verify outcomes in mockHistory
    assert.strictEqual(mockHistory.jobs["job-1"].status, "APPLIED");
    assert.strictEqual(mockHistory.jobs["job-2"].status, "APPLIED");
    assert.strictEqual(mockHistory.jobs["job-3"].status, "NEEDS_USER_INPUT");
    assert.strictEqual(mockHistory.jobs["job-4"].status, "APPLIED");
    assert.strictEqual(mockHistory.jobs["job-5"].status, "SKIPPED_EXTERNAL");
    assert.strictEqual(mockHistory.jobs["job-6"].status, "APPLIED");
    assert.strictEqual(mockHistory.jobs["job-7"].status, "NEEDS_USER_INPUT");
    assert.strictEqual(mockHistory.jobs["job-8"].status, "APPLIED");
    assert.strictEqual(mockHistory.jobs["job-9"].status, "APPLIED");
    assert.strictEqual(mockHistory.jobs["job-10"].status, "APPLIED");
    assert.strictEqual(mockHistory.jobs["job-11"].status, "APPLIED");
    assert.strictEqual(mockHistory.jobs["job-12"].status, "APPLIED");
    assert.strictEqual(mockHistory.jobs["job-13"].status, "APPLIED");
    assert.strictEqual(mockHistory.jobs["job-14"].status, "NEEDS_USER_INPUT");
    assert.strictEqual(mockHistory.jobs["job-15"].status, "APPLIED");
    assert.strictEqual(mockHistory.jobs["job-16"].status, "SKIPPED_EXTERNAL");
    assert.strictEqual(mockHistory.jobs["job-17"].status, "APPLIED");
    assert.strictEqual(mockHistory.jobs["job-18"].status, "SKIPPED_UNKNOWN_ROUTE");
    assert.strictEqual(mockHistory.jobs["job-19"].status, "APPLIED");
    assert.strictEqual(mockHistory.jobs["job-20"].status, "APPLIED");

    console.log("\n✓ All 20 job outcomes verified correctly in history");

    // 6. Verify TabManager metrics
    // Reusable job tabs created: 2 (1 initially, + 1 when Job 11 simulated closed tab)
    assert.strictEqual(tabManager.reusableJobTabsCreated, 2, "Reusable tab created initially + 1 recreated after crash simulation");
    assert.strictEqual(tabManager.unexpectedPopupsDetected, 2, "2 unexpected popups detected for Job 9 & 10");
    assert.strictEqual(tabManager.automationPopupsClosed, 2, "Both unexpected popups closed");
    assert.strictEqual(tabManager.getOrphanedAutomationTabsCount(), 0, "Zero orphaned automation tabs");

    // 7. Verify Tab Management Summary output
    const summary = tabManager.formatTabSummary();
    console.log("\n" + summary);
    assert.match(summary, /Reusable job tabs created:\s*2/);
    assert.match(summary, /Unexpected popups detected:\s*2/);
    assert.match(summary, /Automation-owned popups closed:\s*2/);
    assert.match(summary, /Orphaned automation tabs:\s*0/);

    // 8. Verify user pre-existing tab is still completely intact
    assert.strictEqual(userPreExistingTab.isClosed(), false, "User pre-existing tab remained open");

    console.log("\n==================================================");
    console.log("ALL NAUKRI TAB MANAGEMENT TESTS PASSED SUCCESSFULLY!");
    console.log("==================================================");

  } finally {
    await context.close();
    await browser.close();
  }
}

runTabManagementTests().catch(err => {
  console.error("Test failed:", err);
  process.exitCode = 1;
});
