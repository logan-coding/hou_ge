import type { Pool } from "pg";
import type { Config } from "../../config/load.js";
import type { MessageEvent, PrRef } from "@hou-ge/contracts";
import { requestRefs } from "./rules.js";

// Only links in this message trigger processing; no model or earlier-message inference.
export async function identifyRequest(_pool: Pool, _config: Config, event: MessageEvent): Promise<PrRef[]> {
  return requestRefs(event.content);
}
