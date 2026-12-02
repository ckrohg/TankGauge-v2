// Test-only module hook. The api's sources import siblings as "./x.js" (what esbuild and tsc
// expect), but under Node's type stripping only "./x.ts" exists on disk. Retry a relative ".js"
// specifier that is not found as ".ts"; everything else resolves exactly as before.
export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context);
  } catch (error) {
    if (error?.code === "ERR_MODULE_NOT_FOUND" && /^\.{1,2}\//.test(specifier) && specifier.endsWith(".js")) {
      return nextResolve(specifier.slice(0, -3) + ".ts", context);
    }
    throw error;
  }
}
