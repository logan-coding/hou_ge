import { loadConfig, redact } from "../config/load.js";
import { createPool } from "../db/client.js";
import { pullChat } from "../integrations/feishu/cli.js";
import { GitHub } from "../integrations/github/client.js";
const config = loadConfig();
const pool = createPool(config);
try {
  await pool.query("SELECT 1");
  console.log("Database OK");
  const github = new GitHub(config);
  await github.initialize();
  console.log(`GitHub identity: ${github.login}`);
  for (const chatId of config.feishu.chatIds) {
    const messages = await pullChat(config,chatId,new Date(Date.now()-24*60*60*1000),new Date());
    console.log(`Feishu readable: ${chatId}; identity=${config.feishu.identity}; source=${config.feishu.messageSource.mode}; messages=${messages.length}`);
  }
  console.log(`Repository mode: ${config.github.repositories.length ? "configured list" : "ANY"}`);
  console.log("Read-only checks passed. No PR was approved.");
} catch (error) {
  console.error(redact(config,error));
  process.exitCode = 1;
} finally { await pool.end(); }
