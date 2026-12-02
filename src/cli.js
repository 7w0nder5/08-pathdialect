import { checkRoot, serializeReport } from "./core.js";
import {
  ERROR_MESSAGES,
  PathDialectError,
  safeOperationalError,
} from "./errors.js";

export const VERSION = "0.1.0";

export const HELP_TEXT = `Usage:
  pathdialect check <root>
  pathdialect --help
  pathdialect --version

Audit an existing directory tree against portable-v1.

Exit codes:
  0  No violations, or help/version was shown.
  1  One or more portability violations.
  2  Invocation, root, encoding, I/O, race, or limit error.
`;

export function parseArguments(argv) {
  if (argv.length === 1 && argv[0] === "--help") {
    return { action: "help" };
  }
  if (argv.length === 1 && argv[0] === "--version") {
    return { action: "version" };
  }
  if (argv.length === 2 && argv[0] === "check" && argv[1] !== "--") {
    return { action: "check", root: argv[1] };
  }

  throw new PathDialectError(ERROR_MESSAGES.usage);
}

export async function run(
  argv,
  {
    stdout = process.stdout,
    stderr = process.stderr,
    inspect = checkRoot,
  } = {},
) {
  try {
    const request = parseArguments(argv);
    if (request.action === "help") {
      stdout.write(HELP_TEXT);
      return 0;
    }
    if (request.action === "version") {
      stdout.write(`pathdialect ${VERSION}\n`);
      return 0;
    }

    const report = await inspect(request.root);
    stdout.write(serializeReport(report));
    return report.violations.length === 0 ? 0 : 1;
  } catch (error) {
    const safeError = safeOperationalError(error);
    stderr.write(`pathdialect: ${safeError.message}\n`);
    return 2;
  }
}
