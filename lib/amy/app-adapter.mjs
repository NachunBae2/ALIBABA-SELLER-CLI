import { agentTurn } from "../codex-agent.mjs";
import { callTool, tools } from "./mcp-read.mjs";

// The browser selects a store, but cannot change the MCP server's account binding.
export function appAdapter(agent) {
  const account = agent.amyAccount ?? process.env.AMY_ACCOUNT;
  return {
    turn: (input, context) => agentTurn({ ...input, permission:"read" }, { ...context, launch: agent.launch }),
    async read(body, accounts) {
      if (!account || account !== body.account || !accounts.includes(account)) return [403];
      const tool = tools.find(t => t.name === body.name && t.annotations.readOnlyHint);
      if (!tool) return [400];
      try {
        return [200, await (agent.amyTool ?? callTool)(body.name, body.args)];
      } catch {
        return [200, { success:false, reason:"query_failed" }];
      }
    },
  };
}
