import { PROFILE } from "./policy.js";
import { scanTree } from "./scan.js";

export async function checkRoot(root, options) {
  return {
    profile: PROFILE,
    violations: await scanTree(root, options),
  };
}

export function serializeReport(report) {
  return `${JSON.stringify(report)}\n`;
}
