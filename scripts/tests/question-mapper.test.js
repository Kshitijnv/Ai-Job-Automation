const assert = require("assert");
const questionMapper = require("../lib/question-mapper");

const appConfig = require("../../config/application.json");

const canonicalAnswers = appConfig.answers || {};

assert.strictEqual(canonicalAnswers.experience.totalYears, 3, "Canonical experience totalYears must be 3");
assert.ok(canonicalAnswers.experience.technologies, "Technology durations have a dedicated config map");
assert.strictEqual(canonicalAnswers.skills.Angular, 3, "Canonical Angular skill value must be 3");
assert.strictEqual(canonicalAnswers.skills.Laravel, 0, "Canonical Laravel skill value must be 0");
assert.strictEqual(canonicalAnswers.noticePeriod.days, 90, "Canonical noticePeriod.days must be 90");
const currentLoc = canonicalAnswers.contact.currentLocation || "Pune";
assert.ok(["Pune", "Noida"].includes(currentLoc), "Canonical currentLocation must be valid");

function expectResolved(question, expected, expectedType = "RESOLVED") {
  const result = questionMapper.resolveSemanticAnswer(question, { applicationConfig: appConfig, profile: {} });
  assert.strictEqual(result.status, expectedType, `Expected ${expectedType} for: ${question} but got ${result.status}`);
  if (expectedType === "RESOLVED") {
    assert.deepStrictEqual(result.answer, expected, `Wrong answer for: ${question}`);
  }
}

const unconfiguredConfig = JSON.parse(JSON.stringify(appConfig));
unconfiguredConfig.answers.experience.technologies = {};

function expectNeedsUserInput(question) {
  const result = questionMapper.resolveSemanticAnswer(question, { applicationConfig: unconfiguredConfig, profile: {} });
  assert.strictEqual(result.status, "NEEDS_USER_INPUT", `Expected NEEDS_USER_INPUT for: ${question} but got ${result.status}`);
}

function resolveWithConfig(question, applicationConfig) {
  return questionMapper.resolveSemanticAnswer(question, { applicationConfig, profile: {} });
}

expectResolved("How many years of experience do you have?", 3);
expectResolved("What is your total work experience?", 3);
expectResolved("How many years of professional experience do you have?", 3);
expectNeedsUserInput("How many years have you worked with Angular?");
expectNeedsUserInput("How many years of experience do you have with C#?");
expectNeedsUserInput("How many years of experience do you have with .NET?");
expectNeedsUserInput("How many years of experience do you have with .NET Core?");
expectNeedsUserInput("How many years of experience do you have with React?");
expectNeedsUserInput("How many years of experience do you have with Laravel?");
expectNeedsUserInput("How many years of experience do you have with Kubernetes?");
expectNeedsUserInput("How many years of experience do you have with Web Service?");
expectNeedsUserInput("How many years of experience do you have with Django?");
expectNeedsUserInput("How many years of experience do you have with Ruby on Rails?");
expectNeedsUserInput("How many years of experience do you have in C#/.NET development?");
expectNeedsUserInput("How many years of experience do you have in GenAI / LLM / RAG?");
expectNeedsUserInput("How many years of experience do you have in Python Development?");
expectNeedsUserInput("How many years of experience do you have in FastAPI?");
expectNeedsUserInput("How much experience do you have in Redis?");

for (const skill of ["Go", "React", "React.js", "Laravel", "WordPress", "Azure", "AWS", "GCP", "Docker", "Kubernetes", "Machine Learning", "MLOps"]) {
  expectNeedsUserInput(`How many years of experience do you have with ${skill}?`);
}

expectNeedsUserInput("How many years of experience do you have in AWS/Azure/GCP?");
expectResolved("Do you have experience with .NET and C#?", true);
expectResolved("Do you have experience with React and .NET?", false);
expectResolved("Do you have experience with React or .NET?", true);
expectResolved("Do you have experience with React or Laravel?", false);
expectResolved("Do you have experience with React?", false);
expectResolved("Have you worked with Laravel?", false);
expectResolved("Do you have production experience with Kubernetes?", false);
expectResolved("What is your notice period in days?", 90);
expectResolved("What is your notice period in months?", 3);
expectResolved("What is your current location?", currentLoc);
expectResolved("Where are you currently located?", currentLoc);
expectResolved(`Are you currently based in ${currentLoc}?`, true);
expectResolved("Are you currently based in Mumbai?", false);
expectResolved("Are you willing to relocate?", true);
expectResolved("Are you willing to relocate to Noida?", true);
expectResolved("Are you willing to relocate to Indore?", false);
expectResolved("Are you comfortable with night shifts?", true);
expectResolved("Are you okay with night shift?", true);
expectResolved("Do you have any Azure certifications?", false);
expectResolved("Are you Azure certified?", false);
expectResolved("Can you join immediately?", false);

const frontendSkillsResult = questionMapper.resolveSemanticAnswer("In front end you have experience in which skills?", { applicationConfig: appConfig });
assert.strictEqual(frontendSkillsResult.status, "RESOLVED");
assert.ok(Array.isArray(frontendSkillsResult.answer));
assert.ok(frontendSkillsResult.answer.includes("Angular"));
assert.ok(frontendSkillsResult.answer.includes("TypeScript"));

expectNeedsUserInput("How many years of experience in CI/CD and Kubernetes?");
expectNeedsUserInput("How many years of experience in open source technologies (mention tech stack)");
expectNeedsUserInput("Describe your experience with Angular.");
expectNeedsUserInput("Preferred Employment type");
expectNeedsUserInput("Are you interested in Contract to Hire (C2H) basis?");
expectNeedsUserInput("Are you comfortable working on a 6-month contractual assignment?");
expectNeedsUserInput("What is your passport number?");
expectNeedsUserInput("How many years of experience do you have in Machine Learning?");

const specificExperienceConfig = JSON.parse(JSON.stringify(appConfig));
Object.assign(specificExperienceConfig.answers.experience.technologies, {
  "C#": 2,
  ".NET": 2.5,
  "Angular": null,
  "JavaScript": 1,
  "ASP.NET Core": null,
  "Git": 0
});
assert.strictEqual(resolveWithConfig("How many years of experience do you have?", specificExperienceConfig).answer, 3);
assert.strictEqual(resolveWithConfig("How many years have you worked as a software developer?", specificExperienceConfig).answer, 3);
assert.strictEqual(resolveWithConfig("How many years of C# experience do you have?", specificExperienceConfig).answer, 2);
assert.strictEqual(resolveWithConfig("How many years of experience do you have in .NET?", specificExperienceConfig).answer, 2.5);
assert.strictEqual(resolveWithConfig("Years of experience with .NET", specificExperienceConfig).answer, 2.5);
assert.strictEqual(resolveWithConfig("How many years of experience do you have with dotnet?", specificExperienceConfig).answer, 2.5);
assert.strictEqual(resolveWithConfig("How many years of Angular experience do you have?", specificExperienceConfig).status, "NEEDS_USER_INPUT");
assert.strictEqual(resolveWithConfig("How many years of ASP.NET Core experience do you have?", specificExperienceConfig).status, "NEEDS_USER_INPUT");
assert.strictEqual(resolveWithConfig("How many years of C Sharp experience do you have?", specificExperienceConfig).answer, 2);
assert.strictEqual(resolveWithConfig("How many years of Angular Framework experience do you have?", specificExperienceConfig).status, "NEEDS_USER_INPUT");
assert.strictEqual(resolveWithConfig("How many years of JavaScript experience do you have?", specificExperienceConfig).answer, 1);
const angularJavaScriptConfig = JSON.parse(JSON.stringify(specificExperienceConfig));
angularJavaScriptConfig.answers.experience.technologies.Angular = 4;
assert.strictEqual(resolveWithConfig("How many years of Angular experience do you have?", angularJavaScriptConfig).answer, 4);
assert.strictEqual(resolveWithConfig("How many years of JavaScript experience do you have?", angularJavaScriptConfig).answer, 1);
assert.strictEqual(resolveWithConfig("How many years of experience in C# and .NET?", specificExperienceConfig).status, "NEEDS_USER_INPUT");
assert.strictEqual(resolveWithConfig("How many years of .NET experience do you have?", { answers: { experience: { totalYears: 3, technologies: { ".NET": 2, "C#": 1 } }, skills: { ".NET": 5, "C#": 5 } } }).answer, 2);
assert.strictEqual(resolveWithConfig("Do you have at least 3 years of .NET experience?", specificExperienceConfig).answer, false);
assert.strictEqual(resolveWithConfig("Do you have at least 2 years of C# experience?", specificExperienceConfig).answer, true);
assert.strictEqual(resolveWithConfig("Do you have at least 2 years of Angular experience?", specificExperienceConfig).status, "NEEDS_USER_INPUT");
assert.strictEqual(resolveWithConfig("Do you have 2–4 years of .NET experience?", specificExperienceConfig).answer, true);
assert.strictEqual(resolveWithConfig("Do you have 3-4 years of .NET experience?", specificExperienceConfig).answer, false);
assert.strictEqual(resolveWithConfig("Do you have 2–4 years of Angular experience?", specificExperienceConfig).status, "NEEDS_USER_INPUT");
assert.strictEqual(questionMapper.lookupTechnologyExperience("dotnet", specificExperienceConfig).value, 2.5);
assert.strictEqual(questionMapper.lookupTechnologyExperience("Angular Framework", specificExperienceConfig).found, false);
const legacyConfig = JSON.parse(JSON.stringify(appConfig));
delete legacyConfig.answers.experience.technologies;
assert.strictEqual(resolveWithConfig("How many years of experience do you have?", legacyConfig).answer, 3);
assert.strictEqual(resolveWithConfig("How many years of experience do you have with Angular?", legacyConfig).status, "NEEDS_USER_INPUT");
assert.strictEqual(questionMapper.lookupTechnologyExperience("ASP.NET Core Web API", { answers: { experience: { technologies: { "ASP.NET Core": 4 } } } }).value, 4);

for (const question of [
  "Are you currently serving notice?",
  "Are you serving your notice period?",
  "Are you currently serving your notice period?"
]) {
  const result = resolveWithConfig(question, appConfig);
  assert.strictEqual(result.status, "RESOLVED", `Expected serving notice resolution for: ${question}`);
  assert.strictEqual(result.answer, true, `Expected true for: ${question}`);
  assert.strictEqual(result.displayValue, "Yes", `Expected Yes display value for: ${question}`);
  assert.strictEqual(result.answerSource, "answers.noticePeriod.servingNoticePeriod");
}

const expectedLwd = canonicalAnswers.noticePeriod?.lastWorkingDay || "20 October 2026";
expectResolved("What is your last working day?", expectedLwd);
expectResolved("What is your LWD?", expectedLwd);
expectResolved("When is your last working day?", expectedLwd);
expectResolved("Please mention your LWD", expectedLwd);

const compoundNoticeResult = resolveWithConfig(
  "Notice period (please mention LWD if serving/ served)",
  appConfig
);
assert.strictEqual(compoundNoticeResult.status, "RESOLVED");
assert.strictEqual(compoundNoticeResult.intent, "notice_period_with_lwd");
assert.deepStrictEqual(compoundNoticeResult.answerSources, [
  "answers.noticePeriod.days",
  "answers.noticePeriod.lastWorkingDay"
]);
assert.deepStrictEqual(compoundNoticeResult.values, {
  noticePeriodDays: 90,
  lastWorkingDay: expectedLwd
});
assert.strictEqual(compoundNoticeResult.questionType, "compound");

const notServingConfig = JSON.parse(JSON.stringify(appConfig));
notServingConfig.answers.noticePeriod.servingNoticePeriod = false;
assert.strictEqual(resolveWithConfig("What is your last working day?", notServingConfig).status, "NEEDS_USER_INPUT");
assert.strictEqual(resolveWithConfig("Notice period (please mention LWD if serving/ served)", notServingConfig).status, "NEEDS_USER_INPUT");

const missingLwdConfig = JSON.parse(JSON.stringify(appConfig));
delete missingLwdConfig.answers.noticePeriod.lastWorkingDay;
assert.strictEqual(resolveWithConfig("What is your LWD?", missingLwdConfig).status, "NEEDS_USER_INPUT");
assert.strictEqual(resolveWithConfig("Notice period (please mention LWD if serving/ served)", missingLwdConfig).status, "NEEDS_USER_INPUT");

const naukriAgent = require("../naukri/naukri-agent");
(async () => {
  const terminalMessage = "Thank you for your responses.";
  assert.strictEqual(naukriAgent.classifyNaukriChatbotMessage(terminalMessage), "COMPLETION_MESSAGE");
  assert.strictEqual(naukriAgent.classifyNaukriChatbotMessage("Thank you for answering the questions"), "COMPLETION_MESSAGE");
  assert.strictEqual(naukriAgent.classifyNaukriChatbotMessage("  THANK   YOU FOR YOUR RESPONSES.  "), "COMPLETION_MESSAGE");
  assert.strictEqual(naukriAgent.classifyNaukriChatbotMessage("Good Communication skills"), "INFORMATIONAL_TEXT");
  assert.strictEqual(naukriAgent.classifyNaukriChatbotMessage("Select all that apply"), "INFORMATIONAL_TEXT");
  assert.strictEqual(naukriAgent.classifyNaukriChatbotMessage("Years of experience with .NET", { hasAnswerControl: true }), "USER_QUESTION");
  assert.strictEqual(naukriAgent.classifyNaukriChatbotMessage("Once offer released"), "AMBIGUOUS");

  let answerResolverCalls = 0;
  const resolverSpy = async message => {
    answerResolverCalls += 1;
    return `resolved: ${message}`;
  };
  const terminalDispatch = await naukriAgent.resolveNaukriChatbotMessage(terminalMessage, resolverSpy);
  assert.deepStrictEqual(terminalDispatch, { disposition: "COMPLETION_MESSAGE" });
  assert.strictEqual(answerResolverCalls, 0, "Terminal acknowledgements must not enter answer resolution");
  assert.strictEqual(naukriAgent.isSuccessfulChatbotCompletion({ status: "TERMINAL_ACKNOWLEDGED", answeredCount: 6 }), true);
  assert.strictEqual(naukriAgent.isSuccessfulChatbotCompletion({ status: "TERMINAL_ACKNOWLEDGED", answeredCount: 0 }), false);
  assert.strictEqual(naukriAgent.isSuccessfulChatbotCompletion({ status: "TERMINAL_ACKNOWLEDGED", answeredCount: 0, terminalAcknowledgement: true }), true);
  assert.strictEqual(naukriAgent.isSuccessfulChatbotCompletion({ status: "COMPLETED", answeredCount: 6 }), false);

  const navigatedTerminalPage = {
    locator(selector) {
      if (selector === ".chatbot_Drawer") {
        return { first() { return this; }, async count() { return 0; }, async isVisible() { return false; } };
      }
      if (selector === ".botMsg.msg") return { async evaluateAll() { return []; } };
      return { async innerText() { return "Thank you for your responses."; } };
    }
  };
  const afterNavigation = await naukriAgent.handleNaukriRecruiterChatbot(navigatedTerminalPage, {}, appConfig, {});
  assert.strictEqual(afterNavigation.status, "TERMINAL_ACKNOWLEDGED");
  assert.strictEqual(afterNavigation.terminalAcknowledgement, true);
  assert.strictEqual(answerResolverCalls, 0, "A terminal page acknowledgement must not enter answer resolution");

  const originalJobUrl = "https://www.naukri.com/job-listings/example-123";
  assert.strictEqual(naukriAgent.captureOriginalJobUrl({ url: originalJobUrl }, { url: () => "https://www.naukri.com/faq/job-seeker" }), originalJobUrl);
  assert.strictEqual(naukriAgent.captureOriginalJobUrl({}, { url: () => originalJobUrl }), originalJobUrl);

  const restoreTarget = "https://www.naukri.com/job-listings/example-123";
  let currentUrl = "https://www.naukri.com/faq/job-seeker";
  const restorePage = {
    async goto(url) { currentUrl = url; },
    locator() { return { async waitFor() {} }; },
    async waitForTimeout() {},
    url() { return currentUrl; }
  };
  assert.deepStrictEqual(await naukriAgent.navigateBackToOriginalJobUrl(restorePage, restoreTarget), { restored: true });
  assert.strictEqual(currentUrl, restoreTarget);
  const failedRestore = await naukriAgent.navigateBackToOriginalJobUrl({
    async goto() { throw new Error("network unavailable"); }
  }, restoreTarget);
  assert.strictEqual(failedRestore.restored, false);
  assert.match(failedRestore.reason, /network unavailable/);
  assert.strictEqual(naukriAgent.isSuccessfulChatbotCompletion({ status: "TERMINAL_ACKNOWLEDGED", answeredCount: 6 }), true);

  for (const question of [
    "How many years of experience do you have?",
    "Notice period (please mention LWD if serving/ served)"
  ]) {
    assert.strictEqual(naukriAgent.classifyNaukriChatbotMessage(question), "USER_QUESTION");
    const questionDispatch = await naukriAgent.resolveNaukriChatbotMessage(question, resolverSpy);
    assert.strictEqual(questionDispatch.disposition, "USER_QUESTION");
    assert.strictEqual(questionDispatch.answer, `resolved: ${question}`);
  }
  assert.strictEqual(answerResolverCalls, 2, "Recognized recruiter questions must enter answer resolution");

  const militaryConfig = JSON.parse(JSON.stringify(appConfig));
  assert.strictEqual(questionMapper.resolveSemanticAnswer("Have you served in the military?", { applicationConfig: militaryConfig }).status, "NEEDS_USER_INPUT");
  assert.strictEqual(questionMapper.resolveSemanticAnswer("Are you currently employed?", { applicationConfig: appConfig }).answer, true);
  const noDotNetSkill = JSON.parse(JSON.stringify(appConfig));
  delete noDotNetSkill.answers.skills[".NET"];
  delete noDotNetSkill.answers.skills["C#"];
  delete noDotNetSkill.answers.skills[".NET Core"];
  if (noDotNetSkill.answers.experience?.technologies) {
    delete noDotNetSkill.answers.experience.technologies[".NET"];
    delete noDotNetSkill.answers.experience.technologies["C#"];
    delete noDotNetSkill.answers.experience.technologies[".NET Core"];
  }
  assert.strictEqual(questionMapper.resolveSemanticAnswer("How many years of experience do you have in C#/.NET?", { applicationConfig: noDotNetSkill }).status, "NEEDS_USER_INPUT");
  assert.strictEqual(questionMapper.resolveSemanticAnswer("Are you willing to relocate?", { applicationConfig: appConfig }).answer, true);
  assert.strictEqual(questionMapper.resolveSemanticAnswer("Have you applied through the link in the job description?", { applicationConfig: appConfig }).status, "NEEDS_USER_INPUT");

  for (const phrase of ["Total work experience?", "Years of professional experience?", "How many years of overall experience do you have?"]) {
    const category = questionMapper.canonicalizeQuestion(phrase);
    assert.strictEqual(category.category, "TOTAL_EXPERIENCE", phrase);
    assert.strictEqual(questionMapper.resolveSemanticAnswer(phrase, { applicationConfig: appConfig }).answer, 3, phrase);
  }
  for (const phrase of ["Are you currently employed?", "Are you employed currently?", "Are you working at present?"]) {
    assert.strictEqual(questionMapper.canonicalizeQuestion(phrase).category, "CURRENT_EMPLOYMENT", phrase);
    assert.strictEqual(questionMapper.resolveSemanticAnswer(phrase, { applicationConfig: appConfig }).answer, true, phrase);
  }
  const currentSalary = questionMapper.resolveSemanticAnswer("What is your current annual compensation?", { applicationConfig: appConfig });
  const expectedSalary = questionMapper.resolveSemanticAnswer("Expected CTC?", { applicationConfig: appConfig });
  assert.strictEqual(currentSalary.canonicalCategory, "CURRENT_SALARY");
  assert.strictEqual(currentSalary.answer, 8);
  assert.strictEqual(expectedSalary.canonicalCategory, "EXPECTED_SALARY");
  assert.strictEqual(expectedSalary.answer, appConfig.salary.expectedCTC);
  assert.strictEqual(questionMapper.resolveSemanticAnswer("Are you authorized to work in Canada?", { applicationConfig: appConfig }).status, "NEEDS_USER_INPUT");
  assert.strictEqual(questionMapper.resolveSemanticAnswer("Are you willing to relocate and work from the office?", { applicationConfig: appConfig }).status, "NEEDS_USER_INPUT");
  assert.strictEqual(questionMapper.resolveSemanticAnswer("Are you willing to travel for work?", { applicationConfig: appConfig }).status, "NEEDS_USER_INPUT");
  assert.strictEqual(questionMapper.canonicalizeQuestion("How many years of experience do you have with C#?").category, "TECHNOLOGY_EXPERIENCE");
  const missingSalaryConfig = JSON.parse(JSON.stringify(appConfig));
  delete missingSalaryConfig.answers.salary.currentCTC;
  delete missingSalaryConfig.salary.currentCTC;
  assert.strictEqual(questionMapper.resolveSemanticAnswer("Current salary?", { applicationConfig: missingSalaryConfig }).status, "NEEDS_USER_INPUT");
  const missingExperienceConfig = JSON.parse(JSON.stringify(appConfig));
  delete missingExperienceConfig.answers.experience.totalYears;
  delete missingExperienceConfig.experienceYears;
  assert.strictEqual(questionMapper.resolveSemanticAnswer("How many years of professional experience do you have?", { applicationConfig: missingExperienceConfig }).status, "NEEDS_USER_INPUT");

  const noRiskyDefaults = { answers: { compliance: {}, employment: {}, workPreferences: {}, education: {}, salary: {}, certifications: {} } };
  for (const question of ["What is your PAN number?", "Have you served in the armed forces?", "Are you disabled?", "Are you legally authorized to work?", "What is your current salary?", "Are you willing to work night shifts?"]) {
    assert.strictEqual(questionMapper.resolveSemanticAnswer(question, { applicationConfig: noRiskyDefaults }).status, "NEEDS_USER_INPUT", question);
  }
  assert.strictEqual(questionMapper.resolveSemanticAnswer("What is your veteran status?", { applicationConfig: appConfig }).answer, "No");
  assert.strictEqual(questionMapper.resolveSemanticAnswer("Do you have military service history?", { applicationConfig: appConfig }).status, "NEEDS_USER_INPUT");
  assert.strictEqual(questionMapper.resolveSemanticAnswer("Are you authorized to work in India?", { applicationConfig: appConfig }).answer, "India");
  assert.strictEqual(questionMapper.lookupSkillValue("UnconfiguredSkill", appConfig).value, undefined);

  const answers = await Promise.all([
  naukriAgent.resolveNaukriAnswer("Notice period (please mention LWD if serving/ served)", appConfig, {}),
  naukriAgent.resolveNaukriAnswer("What is your notice period in days?", appConfig, {}),
  naukriAgent.resolveNaukriAnswer("What is your notice period in months?", appConfig, {}),
  naukriAgent.resolveNaukriAnswer("Are you currently serving notice?", appConfig, {}),
  naukriAgent.resolveNaukriAnswer("What is your last working day?", appConfig, {}),
  naukriAgent.resolveNaukriAnswer("What is your LWD?", appConfig, {})
  ]);
  assert.deepStrictEqual(answers, [
    `90 days, LWD: ${expectedLwd}`,
    90,
    3,
    "Yes",
    expectedLwd,
    expectedLwd
  ]);
  console.log("Shared resolver tests passed");
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
