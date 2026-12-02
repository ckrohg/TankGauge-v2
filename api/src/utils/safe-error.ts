/**
 * What to log for a caught error, without what a query was bound to.
 *
 * drizzle-orm >= 0.44 wraps every driver error in DrizzleQueryError, whose message is
 * "Failed query: <sql>\nparams: <values>" and whose .params are the bound values. For
 * PUT /api/settings those values include the plaintext Tankfarm password, and console.error
 * prints all of it to Railway's logs. Log the driver error underneath instead: its message
 * and Postgres code, never the SQL text or the parameters.
 */
export function safeError(error: unknown): unknown {
  const e = error as { name?: string; params?: unknown; query?: unknown; cause?: { message?: string; code?: string } } | null;
  if (e && typeof e === "object" && ("params" in e || e.name === "DrizzleQueryError" || e.constructor?.name === "DrizzleQueryError")) {
    return { name: "DrizzleQueryError", code: e.cause?.code, cause: e.cause?.message ?? "query failed" };
  }
  return error;
}
