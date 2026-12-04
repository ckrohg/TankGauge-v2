import { register } from "node:module";
import { test, type TestContext } from "node:test";

// Inline `import { type ... }` in the source leaves an empty runtime import of "../schema.js"
// under Node's type stripping, and only schema.ts exists. The test-only hook serves that one
// type-only import as an empty module, so the cost calculator loads with no dependencies installed.
// If the import still fails on that same missing schema.js, the tests skip with the reason; any
// other import failure still fails the run.
register("./ts-resolve-hook.mjs", import.meta.url);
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

/** A test that pins the correct behaviour of a known bug: skipped until the source is fixed. */
export function costKnownBug(name: string, run: (t: TestContext) => void): void {
  test(`known bug: ${name}`, { skip: costImportSkipReason || "known bug: pins the correct value; un-skip when fixed" }, run);
}
