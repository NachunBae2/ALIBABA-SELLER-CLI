import { agentTurn } from "../codex-agent.mjs";
import { callTool, tools } from "./mcp-read.mjs";

// The browser selects a store, but cannot change the MCP server's account binding.
export function appAdapter(agent) {
  const account = agent.amyAccount ?? process.env.AMY_ACCOUNT;
  const allows = (key, accounts) => Boolean(account && account === key && accounts.includes(account));
  return {
    allows,
    turn(input, context, accounts) {
      if (!allows(input.account, accounts)) throw Error("account_mismatch");
      return agentTurn({ ...input, account, permission:"read" }, { ...context, launch: agent.launch });
    },
    async read(body, accounts) {
      if (!allows(body.account, accounts)) return [403];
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
