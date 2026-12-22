// Turn one endpoint report into at most one issue update. See .github/workflows/endpoints.yml.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const title = "第三方端点巡检发现异常";
const marker = /<!-- failures: (.*?) -->/g;
export const lastFailures = (texts) => texts.flatMap((text) => [...text.matchAll(marker)].map((match) => match[1])).at(-1);

// `issue` is the open issue with its comments, oldest first, or null.
export function plan({ report, crashed, issue }) {
  const current = lastFailures([report]);
  // No marker means the check itself broke, which must never look like a healthy day.
  if (crashed || !current) return { action: "none", red: true, reason: "巡检脚本没有完成" };
  if (current === "none") return issue ? { action: "close", red: false } : { action: "none", red: false };
  if (!issue) return { action: "create", red: true };
  if (lastFailures([issue.body, ...issue.comments
    // Anyone can comment on a public issue; only the workflow's own records count.
    .filter(({ author }) => author?.login === "github-actions").map(({ body }) => body)]) === current) {
    return { action: "none", red: false, reason: `异常与 issue #${issue.number} 的最近记录相同` };
  }
  return { action: "comment", red: true };
}

function run(reportPath) {
  const gh = (...args) => execFileSync("gh", args, { encoding: "utf8" });
  const report = readFileSync(reportPath, "utf8");
  const [open] = JSON.parse(gh("issue", "list", "--state", "open", "--search", `in:title ${title} author:app/github-actions`, "--json", "number"));
  const issue = open ? JSON.parse(gh("issue", "view", String(open.number), "--json", "number,body,comments")) : null;
  const { action, red, reason } = plan({ report, crashed: !["0", "1"].includes(process.env.STATUS), issue });
  writeFileSync("body.md", `${report}\n运行记录：${process.env.RUN_URL}\n`);
  if (action === "create") gh("issue", "create", "--title", title, "--body-file", "body.md");
  if (action === "comment") gh("issue", "comment", String(issue.number), "--body-file", "body.md");
  if (action === "close") gh("issue", "close", String(issue.number), "--comment", `所有端点已恢复，自动关闭。运行记录：${process.env.RUN_URL}`);
  console.log(`${red ? "::error::" : reason ? "::warning::" : ""}${reason ?? action}`);
  if (red) process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) run(process.argv[2]);
