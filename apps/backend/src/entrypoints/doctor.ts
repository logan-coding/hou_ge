import { loadConfig, redact, featuresFor, requirePrConfig } from "../config/load.js";
import { createPool } from "../db/client.js";
import { pullChat } from "../integrations/feishu/cli.js";
import { GitHub } from "../integrations/github/client.js";
const config = loadConfig();
const pool = createPool(config);
try {
  await pool.query("SELECT 1");
  console.log("Database OK");
  if (!featuresFor(config).prApproval) {
    console.log("PR approval disabled; database check passed.");
  } else {
  const pr = requirePrConfig(config);
  const github = new GitHub(pr);
  await github.initialize();
  console.log(`GitHub identity: ${github.login}`);
  for (const chatId of pr.feishu.chatIds) {
    const messages = await pullChat(pr,chatId,new Date(Date.now()-24*60*60*1000),new Date());
    console.log(`Feishu readable: ${chatId}; identity=${pr.feishu.identity}; source=${pr.feishu.messageSource.mode}; messages=${messages.length}`);
  }
  console.log(`Repository mode: ${pr.github.repositories.length ? "configured list" : "ANY"}`);
  console.log("Read-only checks passed. No PR was approved.");
  }
} catch (error) {
  console.error(redact(config,error));
  process.exitCode = 1;
} finally { await pool.end(); }
