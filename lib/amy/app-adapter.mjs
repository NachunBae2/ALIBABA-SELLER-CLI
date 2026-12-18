import { agentTurn } from "../codex-agent.mjs";
import { callTool, tools } from "./mcp-read.mjs";

// Only a paired startup choice can resolve an ambiguous configuration.
export function appAdapter(agent, initialKeys) {
  const envAccount = process.env.AMY_ACCOUNT;
  if (envAccount && (!initialKeys.includes(envAccount) ||
      (agent.amyAccount && agent.amyAccount !== envAccount))) throw Error("account_mismatch");
  const configured = agent.amyAccount || envAccount;
  let account = configured || (initialKeys.length === 1 ? initialKeys[0] : "");
  const choices = configured || initialKeys.length < 2 ? [] : initialKeys;
  const allows = (key, accounts) => Boolean(account && account === key && accounts.includes(account));
  return {
    allows,
    status(keys) {
      if (!account) return {account:"", accounts:choices.filter(key => keys.includes(key))};
      return allows(account, keys) ? {account, accounts:[account]} : {account:"", accounts:[]};
    },
    bind(key, keys) {
      if (account || !choices.includes(key) || !keys.includes(key)) return false;
      account = key;
      return true;
    },
    turn(input, context, accounts) {
      if (!allows(input.account, accounts)) throw Error("account_mismatch");
      return agentTurn({ ...input, account, permission:"read" }, { ...context, launch: agent.launch });
    },
    async read(body, accounts) {
      if (!allows(body.account, accounts)) return [403];
      const tool = tools.find(t => t.name === body.name && t.annotations.readOnlyHint);
      if (!tool) return [400];
      try {
        return [200, await (agent.amyTool ?? callTool)(body.name, body.args, account, agent.accountsFile)];
      } catch {
        return [200, { success:false, reason:"query_failed" }];
      }
    },
  };
}
