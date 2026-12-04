// Test-only module hook, registered by cost-module.ts. cost-calculator.ts's only import is
// `import { type TankReading, type Delivery } from "../schema.js"`: type stripping erases the
// names but keeps the import, and only schema.ts exists (whose real body needs drizzle-orm and zod
// installed). The import binds nothing at runtime, so serve exactly that specifier, from exactly
// that importer, as an empty module. Everything else resolves as before; production never loads this.
const TYPE_ONLY = new Set(["../schema.js"]);
const IMPORTER = /\/api\/src\/utils\/cost-calculator\.ts$/;

export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context);
  } catch (error) {
    if (error?.code === "ERR_MODULE_NOT_FOUND" && TYPE_ONLY.has(specifier) && IMPORTER.test(context.parentURL ?? "")) {
      return { url: "data:text/javascript,export%20%7B%7D", shortCircuit: true };
    }
    throw error;
  }
}
