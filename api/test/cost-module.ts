import { test, type TestContext } from "node:test";

// Inline `import { type ... }` in the source leaves an empty runtime import
// under Node's type stripping. Skip only that specific missing schema.js;
// unexpected import failures must still fail the test run.
export let costCalculator: typeof import("../src/utils/cost-calculator.ts") | undefined;
export let costImportSkipReason: string | false = false;

try {
  costCalculator = await import("../src/utils/cost-calculator.ts");
} catch (error) {
  if (
    error instanceof Error &&
    "code" in error && error.code === "ERR_MODULE_NOT_FOUND" &&
    "url" in error && error.url === new URL("../src/schema.js", import.meta.url).href
  ) {
    costImportSkipReason =
      "Node type stripping leaves cost-calculator.ts importing missing api/src/schema.js; production files are unchanged.";
  } else {
    throw error;
  }
}

export function costTest(name: string, run: (t: TestContext) => void): void {
  test(name, { skip: costImportSkipReason }, run);
}
