// Node treats an explicit directory argument as a module entry point.
// Keep `node --test api/test/` usable without changing package.json.
import "./cost-calculator.test.ts";
import "./cost-calculator-stats.test.ts";
import "./schedule-helpers.test.ts";
import "./deliveries.test.ts";
