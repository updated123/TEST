#!/usr/bin/env bun

import { loadReceiptCliEnv } from "./cli/env";

loadReceiptCliEnv();

const main = async (): Promise<void> => {
  const [
    { runCliCommand },
    { ROOT },
    { isInteractiveTerminal, parseArgs, printUsage },
    { handleFactoryCommand },
  ] = await Promise.all([
    import("./cli/commands"),
    import("./cli/runtime"),
    import("./cli/shared"),
    import("./factory-cli/commands"),
  ]);
  const parsed = parseArgs(process.argv.slice(2));

  if (!parsed.command) {
    if (isInteractiveTerminal()) {
      await handleFactoryCommand(ROOT, [], {});
      return;
    }
    printUsage();
    return;
  }

  if (parsed.command === "help" || parsed.command === "--help" || parsed.command === "-h") {
    printUsage();
    return;
  }

  await runCliCommand(parsed);
};

const exitCli = (): void => {
  if (process.env.RECEIPT_CLI_NO_FORCE_EXIT === "1") return;
  const code = process.exitCode ?? 0;
  process.stdout.write("", () => {
    process.stderr.write("", () => {
      process.exit(code);
    });
  });
};

main()
  .catch((err) => {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`error: ${message}`);
    process.exitCode = 1;
  })
  .finally(() => {
    exitCli();
  });
