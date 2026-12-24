const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const cutshortAgent = require("../cutshort/cutshort-agent");
const { isCutshortLoginRequired, hasCutshortSecurityCheck } = require("../lib/browser");

async function runTests() {
  console.log("==================================================");
  console.log("Running Cutshort Flow Detection & Lifecycle Tests");
  console.log("==================================================\n");

  // Test 1: Extract Job ID from Cutshort URL formats
  {
    assert.strictEqual(
      cutshortAgent.extractCutshortJobId("https://cutshort.io/job/Cloud-Platform-Engineer-GCP-Bengaluru-Bangalore-Cutshort-Lightning-CRYhaeiy"),
      "CRYhaeiy"
    );
    assert.strictEqual(
      cutshortAgent.extractCutshortJobId("/job/Senior-Dotnet-Developer-Pune-92-Abc123XY"),
      "Abc123XY"
    );
    assert.strictEqual(
      cutshortAgent.extractCutshortJobId({ jobId: "CRYhaeiy" }),
      "CRYhaeiy"
    );
    assert.strictEqual(
      cutshortAgent.extractCutshortJobId({ url: "https://cutshort.io/job/FullStack-Engineer-XYZ-123456" }),
      "123456"
    );
    assert.strictEqual(
      cutshortAgent.extractCutshortJobId("CRYhaeiy"),
      "CRYhaeiy"
    );
    console.log("✓ Test 1 Passed: Cutshort Job ID accurately extracted across various URL formats and objects.");
  }

  // Test 2: History terminal status and persistence checks
  {
    assert.strictEqual(cutshortAgent.isTerminalHistoryStatus("APPLIED"), true);
    assert.strictEqual(cutshortAgent.isTerminalHistoryStatus("SKIPPED_EXTERNAL"), true);
    assert.strictEqual(cutshortAgent.isTerminalHistoryStatus("UNVERIFIED"), false);
    assert.strictEqual(cutshortAgent.isTerminalHistoryStatus("FAILED"), false);
    assert.strictEqual(cutshortAgent.isTerminalHistoryStatus("NEEDS_USER_INPUT"), false);
    assert.strictEqual(cutshortAgent.isTerminalHistoryStatus("DRY_RUN_ELIGIBLE"), false);

    const testHistory = { jobs: {} };
    cutshortAgent.noteHistory(testHistory, { jobId: "CRYhaeiy", title: "Cloud Platform Engineer", company: "Cutshort Lightning" }, "APPLIED");
    assert.strictEqual(testHistory.jobs["CRYhaeiy"].status, "APPLIED");
    assert.strictEqual(testHistory.jobs["CRYhaeiy"].company, "Cutshort Lightning");
    console.log("✓ Test 2 Passed: History terminal statuses and job recording operate correctly.");
  }

  // Test 3: Notice Period Date Formatting from Config
  {
    assert.strictEqual(cutshortAgent.formatNoticePeriodDate("17 September 2026"), "17/Sep/2026");
    assert.strictEqual(cutshortAgent.formatNoticePeriodDate("2026-10-21"), "21/Oct/2026");
    assert.strictEqual(cutshortAgent.formatNoticePeriodDate("17/Nov/2026"), "17/Nov/2026");
    assert.strictEqual(cutshortAgent.formatNoticePeriodDate("15-08-2026"), "15-08-2026");
    assert.strictEqual(cutshortAgent.formatNoticePeriodDate("invalid-date-string"), "");
    console.log("✓ Test 3 Passed: Notice period dates format cleanly and reliably from config.");
  }

  // Test 4: College & Past Companies resolution from verified data
  {
    const mockConfigWithDirect = {
      answers: {
        education: { institution: "BITS Pilani" },
        employment: { company: "T-Systems ICT India" }
      }
    };
    assert.strictEqual(cutshortAgent.resolveCollege(mockConfigWithDirect), "BITS Pilani");
    assert.deepStrictEqual(cutshortAgent.resolvePastCompanies(mockConfigWithDirect), ["T-Systems ICT India"]);

    const mockConfigFallback = { answers: {} };
    const resolvedCollege = cutshortAgent.resolveCollege(mockConfigFallback);
    assert.ok(resolvedCollege.includes("University") || resolvedCollege.includes("C-DAC"), "Should resolve verified college");

    const resolvedCompanies = cutshortAgent.resolvePastCompanies(mockConfigFallback);
    assert.ok(resolvedCompanies.some(c => c.includes("T-Systems")), "Should resolve verified employer");
    console.log("✓ Test 4 Passed: Colleges and past companies resolved accurately from candidate data.");
  }

  // Test 5: Summary report with Unverified Jobs section
  {
    const stats = cutshortAgent.createCurrentRunStats();
    stats.jobsDiscovered = 10;
    stats.newJobsConsidered = 10;
    stats.processed = 10;
    stats.applied = 9;
    stats.unverified = 1;
    stats.unverifiedJobs.push({
      jobId: "XYZ789",
      title: "Senior Java Engineer",
      company: "Acme Corp",
      detectedFlow: "DIRECT_MESSAGE_APPLICATION",
      failedStep: "Direct Message",
      reason: "CONFIRMATION_TIMEOUT",
      details: "Application confirmation not observed within 10s."
    });

    const summary = cutshortAgent.formatAutomationSummary(stats);
    assert.ok(summary.includes("Applied: 9"), "Applied count present");
    assert.ok(summary.includes("Unverified: 1"), "Unverified count present");
    assert.ok(summary.includes("Unverified Jobs"), "Unverified section present");
    assert.ok(summary.includes("XYZ789 | Senior Java Engineer at Acme Corp"), "Unverified job identity present");
    assert.ok(summary.includes("Flow: DIRECT_MESSAGE_APPLICATION"), "Flow identified");
    console.log("✓ Test 5 Passed: Automation summary explicitly surfaces Unverified Jobs with diagnostic flow & reason.");
  }

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();

    // Test 6: Modal detection - Direct Message flow
    {
      await page.setContent(`
        <div id="modal-root">
          <div role="dialog">
            <div class="sc-d023fd03-0 iysbVo">
              <div class="sc-b6704a4e-0">You are applying for Dot Net Developer at DP</div>
              <textarea name="message" placeholder="Type your message..."></textarea>
              <div>Resume_Kshitij_Varshney_2026.pdf</div>
              <button type="button">Send</button>
              <button type="button">Cancel</button>
            </div>
          </div>
        </div>
      `);

      const flow = await cutshortAgent.detectApplicationFlow(page);
      assert.strictEqual(flow.type, "DIRECT_MESSAGE_APPLICATION");
      console.log("✓ Test 6 Passed: Direct message modal identified correctly without mistaking for multi-step.");
    }

    // Test 7: Modal detection - Multi-step flow
    {
      await page.setContent(`
        <div id="modal-root">
          <div role="dialog">
            <div class="multi_step_form_container">
              <div>Please verify your data before applying</div>
              <div class="react-datepicker__input-container"><input placeholder="dd-mm-yyyy"></div>
              <button type="submit">Save and continue</button>
            </div>
          </div>
        </div>
      `);

      const flow = await cutshortAgent.detectApplicationFlow(page);
      assert.strictEqual(flow.type, "MULTI_STEP_APPLICATION");
      console.log("✓ Test 7 Passed: Multi-step profile completion modal accurately detected.");
    }

    // Test 8: Modal detection - Unknown modal
    {
      await page.setContent(`
        <div id="modal-root">
          <div role="dialog">
            <div>Something completely different</div>
            <button>Dismiss</button>
          </div>
        </div>
      `);

      const flow = await cutshortAgent.detectApplicationFlow(page);
      assert.strictEqual(flow.type, "UNKNOWN_APPLICATION");
      console.log("✓ Test 8 Passed: Unrecognized modal safely classified as UNKNOWN_APPLICATION.");
    }

    // Test 9: Modal lifecycle - isModalOpen and ensureModalClosed
    {
      await page.setContent(`
        <div id="modal-root">
          <div role="dialog" style="display: block;">
            <div>Open Modal</div>
            <button aria-label="close">×</button>
          </div>
        </div>
      `);

      assert.strictEqual(await cutshortAgent.isModalOpen(page), true);

      // Mock close click
      await page.evaluate(() => {
        document.querySelector("button[aria-label='close']").addEventListener("click", () => {
          document.getElementById("modal-root").innerHTML = "";
        });
      });

      const closed = await cutshortAgent.ensureModalClosed(page);
      assert.strictEqual(closed, true);
      assert.strictEqual(await cutshortAgent.isModalOpen(page), false);
      console.log("✓ Test 9 Passed: Modal detection and safe dismissal lifecycle operates cleanly.");
    }

    // Test 10: Direct Message Modal execution & submission confirmation
    {
      await page.setContent(`
        <div id="modal-root">
          <div role="dialog">
            <div class="sc-d023fd03-0 iysbVo">
              <div>You are applying for Dot Net Developer at DP</div>
              <textarea name="message" placeholder="Type your message..."></textarea>
              <div class="dmeNbu">
                <div>Resume_Kshitij_Varshney_2026.pdf</div>
              </div>
              <button type="button">Send</button>
            </div>
          </div>
        </div>
      `);

      // Mock submission confirmation
      await page.evaluate(() => {
        document.querySelector("button").addEventListener("click", () => {
          document.getElementById("modal-root").innerHTML = "<div class='toast-success'>Application submitted!</div>";
        });
      });

      const res = await cutshortAgent.handleDirectMessageModal(page, {
        title: "Dot Net Developer",
        company: "DP"
      }, {});

      assert.strictEqual(res.status, "SUCCESS");
      console.log("✓ Test 10 Passed: Direct message modal filled, sent, and confirmed successfully.");
    }

    // Test 11: Direct Message Modal - unconfirmed submission marks UNVERIFIED
    {
      await page.setContent(`
        <div id="modal-root">
          <div role="dialog">
            <textarea name="message"></textarea>
            <div>Resume_Kshitij_Varshney_2026.pdf</div>
            <button type="button">Send</button>
          </div>
        </div>
      `);

      // Modal stays open with Send button still visible (no confirmation)
      const res = await cutshortAgent.handleDirectMessageModal(page, {
        title: "Dot Net Developer",
        company: "DP"
      }, {});

      assert.strictEqual(res.status, "UNVERIFIED");
      assert.strictEqual(res.reason, "CONFIRMATION_TIMEOUT");
      console.log("✓ Test 11 Passed: Direct message submission safely returns UNVERIFIED if confirmation is missing.");
    }

    // Test 12: processSingleJob handles direct-message job end-to-end without SAVE_BUTTON_NOT_FOUND error
    {
      const mockHistory = { jobs: {} };
      const mockStats = cutshortAgent.createCurrentRunStats();

      await page.setContent(`
        <div class="card">
          <button>Apply now</button>
        </div>
        <div id="modal-root">
          <div role="dialog">
            <div class="sc-d023fd03-0 iysbVo">
              <div>You are applying for Dot Net Developer at DP</div>
              <textarea name="message" placeholder="Type your message..."></textarea>
              <div class="dmeNbu"><div>Resume_Kshitij_Varshney_2026.pdf</div></div>
              <button type="button">Send</button>
            </div>
          </div>
        </div>
      `);

      // Mock confirmation on send
      await page.evaluate(() => {
        const btn = Array.from(document.querySelectorAll("button")).find(b => b.innerText.trim() === "Send");
        if (btn) {
          btn.addEventListener("click", () => {
            document.getElementById("modal-root").innerHTML = "<div class='toast-success'>Done</div>";
          });
        }
      });

      const res = await cutshortAgent.processSingleJob(page, mockHistory, mockStats, {
        knownJob: { jobId: "kdfNPjX2", title: "Dot Net Developer", company: "DP" }
      });

      assert.strictEqual(res.status, "APPLIED");
      assert.strictEqual(res.detectedFlow, "DIRECT_MESSAGE_APPLICATION");
      assert.strictEqual(mockStats.applied, 1);
      assert.strictEqual(mockHistory.jobs["kdfNPjX2"].status, "APPLIED");
      console.log("✓ Test 12 Passed: Direct-message application processed successfully end-to-end.");
    }

    // Test 13: Unknown modal flow safely halts without clicking through overlay
    {
      const mockHistory = { jobs: {} };
      const mockStats = cutshortAgent.createCurrentRunStats();

      await page.setContent(`
        <div id="modal-root">
          <div role="dialog" style="display: block;">
            <div>Unknown popup content</div>
            <button>Cancel</button>
          </div>
        </div>
      `);

      const res = await cutshortAgent.processSingleJob(page, mockHistory, mockStats, {
        knownJob: { jobId: "UNKNOWN_JOB", title: "Test Role", company: "Test Co" }
      });

      assert.strictEqual(res.status, "FAILED");
      assert.strictEqual(res.reason, "UNKNOWN_APPLICATION_MODAL");
      assert.strictEqual(mockStats.failed, 1);
      console.log("✓ Test 13 Passed: Unknown application modal safely halted without guessing answers.");
    }

    // Test 14: Stale modal blocking subsequent job card interaction
    {
      const mockHistory = { jobs: {} };
      const mockStats = cutshortAgent.createCurrentRunStats();

      // Modal root has an unclosable dialog (no cancel, no close button)
      await page.setContent(`
        <div class="card">
          <button>Apply now</button>
        </div>
        <div id="modal-root">
          <div role="dialog" style="display: block;">
            <div>Unclosable blocking modal</div>
          </div>
        </div>
      `);

      const res = await cutshortAgent.processSingleJob(page, mockHistory, mockStats, {
        cardLocator: page.locator(".card"),
        knownJob: { jobId: "BLOCKED1", title: "Role", company: "Co" }
      });

      assert.strictEqual(res.status, "FAILED");
      assert.strictEqual(res.reason, "PREVIOUS_MODAL_STUCK_OPEN");
      console.log("✓ Test 14 Passed: Pre-apply check detects stale modal and halts instead of clicking through overlay.");
    }

    // Test 15: Step 1 date handling preserves configured date
    {
      await page.setContent(`
        <div id="modal-root">
          <div role="dialog">
            <div class="multi_step_form_container">
              <div class="react-datepicker__input-container"><input placeholder="dd-mm-yyyy" value=""></div>
              <button type="submit">Save and continue</button>
            </div>
          </div>
        </div>
      `);

      await page.evaluate(() => {
        document.querySelector("button[type='submit']").addEventListener("click", (e) => {
          e.preventDefault();
          document.getElementById("modal-root").innerHTML = "<div class='step2'><button type='submit'>Save and continue</button></div>";
        });
      });

      const res = await cutshortAgent.handleModalStep1(page, {
        answers: { noticePeriod: { servingNoticePeriod: true, lastWorkingDay: "17 September 2026" } }
      });
      assert.strictEqual(res.status, "SUCCESS");
      console.log("✓ Test 15 Passed: Multi-step Step 1 correctly formats and enters configured notice date.");
    }

    // Test 16: Duplicate prevention
    {
      const mockHistory = {
        jobs: {
          "ALREADY_DONE": { jobId: "ALREADY_DONE", status: "APPLIED" }
        }
      };
      const mockStats = cutshortAgent.createCurrentRunStats();
      const res = await cutshortAgent.processSingleJob(page, mockHistory, mockStats, {
        knownJob: { jobId: "ALREADY_DONE", title: "Role", company: "Co" }
      });
      assert.strictEqual(res.alreadyProcessed, true);
      assert.strictEqual(mockStats.alreadyProcessed, 1);
      assert.strictEqual(mockStats.applied, 0);
      console.log("✓ Test 16 Passed: Duplicate prevention correctly skips already applied jobs.");
    }

    // Test 17: Process > 10 eligible jobs when limit is unlimited (default)
    {
      const mockHistory = { jobs: {} };
      const mockStats = cutshortAgent.createCurrentRunStats();

      // Generate HTML with 14 eligible job cards
      let cardsHtml = "";
      for (let i = 1; i <= 14; i++) {
        cardsHtml += `
          <div class="sc-3010035d-1" id="card-${i}">
            <a href="/job/Software-Engineer-Company-${i}-JOB${i}">Software Engineer ${i}</a>
            <div class="company">Company ${i}</div>
            <button type="button">Apply now</button>
          </div>
        `;
      }

      await page.setContent(`
        <div id="results">
          ${cardsHtml}
        </div>
        <div id="modal-root"></div>
      `);

      const resultStats = await cutshortAgent.runCutshortAutomation({
        page,
        history: mockHistory,
        stats: mockStats,
        dryRun: true
      });

      assert.strictEqual(resultStats.jobsDiscovered, 14, "All 14 cards discovered");
      assert.strictEqual(resultStats.eligibleNewJobs, 14, "All 14 cards eligible");
      assert.strictEqual(resultStats.attempted, 14, "All 14 cards attempted (not capped at 10)");
      assert.strictEqual(resultStats.jobsNotAttempted, 0, "Zero unattempted jobs");
      assert.strictEqual(resultStats.notAttemptedReason, "None (all eligible jobs attempted)");
      console.log("✓ Test 17 Passed: Automation processes all eligible jobs (>10) without arbitrary limit.");
    }

    // Test 18: Explicit limit is respected and unattempted jobs reported
    {
      const mockHistory = { jobs: {} };
      const mockStats = cutshortAgent.createCurrentRunStats();

      let cardsHtml = "";
      for (let i = 1; i <= 12; i++) {
        cardsHtml += `
          <div class="sc-3010035d-1" id="card-${i}">
            <a href="/job/Dev-Company-${i}-DEV${i}">Developer ${i}</a>
            <div class="company">Company ${i}</div>
            <button type="button">Apply now</button>
          </div>
        `;
      }

      await page.setContent(`
        <div id="results">${cardsHtml}</div>
        <div id="modal-root"></div>
      `);

      const resultStats = await cutshortAgent.runCutshortAutomation({
        page,
        history: mockHistory,
        stats: mockStats,
        limit: 4,
        dryRun: true
      });

      assert.strictEqual(resultStats.jobsDiscovered, 12);
      assert.strictEqual(resultStats.eligibleNewJobs, 12);
      assert.strictEqual(resultStats.attempted, 4, "Exactly 4 jobs attempted according to configured limit");
      assert.strictEqual(resultStats.jobsNotAttempted, 8, "8 jobs correctly reported as not attempted");
      assert.ok(resultStats.notAttemptedReason.includes("Configured limit reached (Limit: 4)"), "Reason identifies configured limit");
      console.log("✓ Test 18 Passed: Explicit limit (e.g. 4) correctly enforced with accurate unattempted tracking.");
    }

    // Test 19: History exclusion correctly discounts terminal jobs before processing
    {
      const mockHistory = {
        jobs: {
          "HIST1": { jobId: "HIST1", status: "APPLIED" },
          "HIST2": { jobId: "HIST2", status: "SKIPPED_EXTERNAL" },
          "HIST3": { jobId: "HIST3", status: "ALREADY_APPLIED" }
        }
      };
      const mockStats = cutshortAgent.createCurrentRunStats();

      let cardsHtml = `
        <div class="sc-3010035d-1"><a href="/job/Role-HIST1">Role 1</a><button>Apply now</button></div>
        <div class="sc-3010035d-1"><a href="/job/Role-HIST2">Role 2</a><button>Apply now</button></div>
        <div class="sc-3010035d-1"><a href="/job/Role-HIST3">Role 3</a><button>Apply now</button></div>
        <div class="sc-3010035d-1"><a href="/job/Role-NEW1">Role 4</a><button>Apply now</button></div>
        <div class="sc-3010035d-1"><a href="/job/Role-NEW2">Role 5</a><button>Apply now</button></div>
      `;

      await page.setContent(`
        <div id="results">${cardsHtml}</div>
        <div id="modal-root"></div>
      `);

      const resultStats = await cutshortAgent.runCutshortAutomation({
        page,
        history: mockHistory,
        stats: mockStats,
        dryRun: true
      });

      assert.strictEqual(resultStats.jobsDiscovered, 5, "Discovered 5 total cards");
      assert.strictEqual(resultStats.jobsExcludedHistory, 3, "3 jobs excluded from history");
      assert.strictEqual(resultStats.eligibleNewJobs, 2, "2 eligible new jobs");
      assert.strictEqual(resultStats.attempted, 2, "2 jobs attempted");
      assert.strictEqual(resultStats.jobsNotAttempted, 0);
      console.log("✓ Test 19 Passed: Pre-scan excludes terminal history jobs and reports accurate eligibility.");
    }

    // Test 20: Safe failure recovery across sequential batch without losing progress
    {
      const mockHistory = { jobs: {} };
      const mockStats = cutshortAgent.createCurrentRunStats();

      await page.setContent(`
        <div id="results">
          <div class="sc-3010035d-1" id="c1">
            <a href="/job/Eng-A-JOB_A">Role A</a>
            <button id="b1">Apply now</button>
          </div>
          <div class="sc-3010035d-1" id="c2">
            <a href="/job/Eng-B-JOB_B">Role B</a>
            <button id="b2">Apply now</button>
          </div>
          <div class="sc-3010035d-1" id="c3">
            <a href="/job/Eng-C-JOB_C">Role C</a>
            <button id="b3">Apply now</button>
          </div>
        </div>
        <div id="modal-root"></div>
      `);

      // Mock behavior:
      // Job A: Opens direct message modal -> send -> success
      // Job B: Opens unknown modal with cancel button -> fails & safely dismisses
      // Job C: Opens direct message modal -> send -> success
      await page.evaluate(() => {
        const root = document.getElementById("modal-root");

        document.getElementById("b1").addEventListener("click", () => {
          root.innerHTML = `
            <div role="dialog">
              <textarea name="message"></textarea>
              <div>Resume.pdf</div>
              <button id="send1">Send</button>
            </div>
          `;
          document.getElementById("send1").addEventListener("click", () => {
            root.innerHTML = "";
            const toast = document.createElement("div");
            toast.className = "toast-success";
            document.body.appendChild(toast);
          });
        });

        document.getElementById("b2").addEventListener("click", () => {
          root.innerHTML = `
            <div role="dialog">
              <div>Mystery prompt that needs user input</div>
              <button id="cancel2">Cancel</button>
            </div>
          `;
          document.getElementById("cancel2").addEventListener("click", () => {
            root.innerHTML = "";
          });
        });

        document.getElementById("b3").addEventListener("click", () => {
          root.innerHTML = `
            <div role="dialog">
              <textarea name="message"></textarea>
              <div>Resume.pdf</div>
              <button id="send3">Send</button>
            </div>
          `;
          document.getElementById("send3").addEventListener("click", () => {
            root.innerHTML = "";
            const toast = document.createElement("div");
            toast.className = "toast-success";
            document.body.appendChild(toast);
          });
        });
      });

      const resultStats = await cutshortAgent.runCutshortAutomation({
        page,
        history: mockHistory,
        stats: mockStats
      });

      assert.strictEqual(resultStats.jobsDiscovered, 3);
      assert.strictEqual(resultStats.attempted, 3);
      assert.strictEqual(resultStats.applied, 2, "Job A and Job C successfully applied");
      assert.strictEqual(resultStats.failed, 1, "Job B safely failed and closed");
      assert.strictEqual(resultStats.jobsNotAttempted, 0, "Job B failure did not block Job C");
      assert.strictEqual(mockHistory.jobs["JOB_A"].status, "APPLIED");
      assert.strictEqual(mockHistory.jobs["JOB_B"].status, "FAILED");
      assert.strictEqual(mockHistory.jobs["JOB_C"].status, "APPLIED");
      console.log("✓ Test 20 Passed: Failure on Job B recovered cleanly and allowed Job C to complete.");
    }

    // Test 21: discoverJobCards pagination and load-more detection
    {
      await page.setContent(`
        <div id="results">
          <div class="sc-3010035d-1"><a href="/job/Role-P1">Role P1</a><button>Apply now</button></div>
          <div class="sc-3010035d-1"><a href="/job/Role-P2">Role P2</a><button>Apply now</button></div>
        </div>
        <button id="loadMore">Load more</button>
      `);

      await page.evaluate(() => {
        document.getElementById("loadMore").addEventListener("click", () => {
          const div = document.createElement("div");
          div.className = "sc-3010035d-1";
          div.innerHTML = "<a href='/job/Role-P3'>Role P3</a><button>Apply now</button>";
          document.getElementById("results").appendChild(div);
          document.getElementById("loadMore").remove();
        });
      });

      const discovery = await cutshortAgent.discoverJobCards(page, { maxScrollAttempts: 2, scrollDelayMs: 200 });
      assert.strictEqual(discovery.count, 3, "Discovered loaded card after clicking Load more");
      assert.strictEqual(discovery.hasUndiscoveredCardsOrPages, false);
      assert.ok(discovery.paginationStatus.includes("All discoverable job cards loaded"));
      console.log("✓ Test 21 Passed: discoverJobCards interacts with Load More and verifies completion.");
    }

  } finally {
    await browser.close().catch(() => {});
  }

  console.log("\n==================================================");
  console.log("All 21 Cutshort Flow & Lifecycle Tests Passed Successfully!");
  console.log("==================================================");
}

runTests().catch(err => {
  console.error("Test failed:", err);
  process.exit(1);
});
