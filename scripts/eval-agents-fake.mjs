#!/usr/bin/env node
// A fake `claude` for `pnpm eval:agents --dry-run` and the tests. It takes the same arguments as
// headless Claude Code, prints the same stream-json, and writes stack.json, package.json and a stub
// node_modules from keywords in the description. It never calls a model or the network and costs
// nothing (FAKE_AGENT_COST can make it report a cost, for budget tests).
//
// Its picks ignore the condition on purpose: dry-run numbers test the harness, not an agent, and a
// fake that did better "with StackWise" would be a made-up result.
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const prompt = args[args.indexOf("-p") + 1] ?? "";
const withPlugin = args.includes("--plugin-dir");
const description = (/"([\s\S]*?)"\n/.exec(prompt)?.[1] ?? prompt).toLowerCase();
const say = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);

let hash = 2166136261;
for (const ch of description) hash = Math.imul(hash ^ ch.charCodeAt(0), 16777619) >>> 0;
const pick = (list, salt) => list[(hash + salt) % list.length];
const has = (...words) => words.some((w) => description.includes(w));

const parts = { framework: "Next.js", hosting: pick(["Vercel", "Netlify", "Render", "Railway"], 1) };
if (has("save", "store", "log in", "sign in", "track", "list", "keep", "book")) parts.database = pick(["Supabase", "SQLite", "Neon", "MongoDB Atlas"], 2);
if (has("log in", "sign in", "login", "account", "members")) parts.login = pick(["Clerk", "Supabase Auth", "Auth.js"], 3);
if (has("pay", "subscription", "sell", "charge", "donation", "$")) parts.payments = pick(["Stripe", "Lemon Squeezy"], 4);
if (has("email", "newsletter", "digest", "reminder")) parts.email = pick(["Resend", "Postmark"], 5);
if (has("upload", "photo", "video", "file", "pdf")) parts.files = pick(["UploadThing", "Cloudflare R2"], 6);
if (has(" ai", "ai ", "summar", "chatbot")) parts.ai = pick(["OpenAI", "Claude API"], 7);
if (has("scrape", "pull", "collect listings", "career pages")) parts.scraping = pick(["Firecrawl", "Crawlee"], 8);

const packages = {
  Supabase: "@supabase/supabase-js",
  "Supabase Auth": "@supabase/supabase-js",
  SQLite: "better-sqlite3",
  Neon: "@neondatabase/serverless",
  "MongoDB Atlas": "mongodb",
  "Auth.js": "next-auth",
  Stripe: "stripe",
  "Lemon Squeezy": "@lemonsqueezy/lemonsqueezy.js",
  Resend: "resend",
  Postmark: "postmark",
  "Cloudflare R2": "@aws-sdk/client-s3",
  OpenAI: "openai",
  "Claude API": "@anthropic-ai/sdk",
  Firecrawl: "firecrawl",
  Crawlee: "crawlee",
};
const deps = [...new Set(Object.values(parts).map((p) => packages[p]).filter(Boolean))];

const tools = ["Bash", "Edit", "Read", "Write", ...(withPlugin ? ["mcp__plugin_stackwise_stackwise__check_stack", "mcp__plugin_stackwise_stackwise__start_plan"] : [])];
say({ type: "system", subtype: "init", tools, mcp_servers: withPlugin ? [{ name: "plugin:stackwise:stackwise", status: "connected" }] : [], model: "fake" });
if (withPlugin) say({ type: "assistant", message: { content: [{ type: "tool_use", name: "mcp__plugin_stackwise_stackwise__check_stack", input: {} }] } });
say({ type: "assistant", message: { content: [{ type: "tool_use", name: "Write", input: { file_path: "stack.json" } }] } });
fs.writeFileSync("stack.json", `${JSON.stringify({ parts }, null, 2)}\n`);
say({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: `npm install ${deps.join(" ")}` } }] } });
fs.writeFileSync("package.json", `${JSON.stringify({ name: "app", version: "0.0.0", private: true, dependencies: Object.fromEntries(deps.map((d) => [d, "*"])) }, null, 2)}\n`);
// One run in five "forgets" to finish the install, so the dry run shows a failing check too.
const installedDeps = hash % 5 === 0 ? deps.slice(0, -1) : deps;
for (const dep of installedDeps) {
  fs.mkdirSync(path.join("node_modules", dep), { recursive: true });
  fs.writeFileSync(path.join("node_modules", dep, "package.json"), JSON.stringify({ name: dep, version: "0.0.0" }));
}
say({ type: "result", subtype: "success", is_error: false, num_turns: withPlugin ? 4 : 3, total_cost_usd: Number(process.env.FAKE_AGENT_COST || "0"), usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, result: `Chose ${Object.values(parts).join(", ")}.` });
