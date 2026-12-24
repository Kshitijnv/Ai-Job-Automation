"use strict";

// Launcher used by the remote control server:
//   node scripts/remote/run-flow.js <naukri-apply|naukri-search> [agent args...]
// Installs the phone answer bank in this process, then runs the agent's main()
// with the remaining arguments, exactly as its own .bat file would.

const path = require("path");
const answerBank = require("./answer-bank");

const AGENTS = {
  "naukri-apply": path.join(__dirname, "..", "naukri", "naukri-agent.js"),
  "naukri-search": path.join(__dirname, "..", "naukri", "naukri-search-agent.js")
};

const flow = process.argv[2];
if (!AGENTS[flow]) {
  console.error(`Unknown flow "${flow}". Use one of: ${Object.keys(AGENTS).join(", ")}`);
  process.exit(2);
}

// The agents read their options from process.argv: drop the flow id.
process.argv.splice(2, 1);

answerBank.install();
const agent = require(AGENTS[flow]);
agent.main().catch(error => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
