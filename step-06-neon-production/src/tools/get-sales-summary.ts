import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../tenant-db";
import { logFailure, invalidInput, salesDataUnavailable } from "../errors";
import type { Identity } from "../identity";
import { QUESTIONS } from "../sales-questions";
import { monthSchema, rowSchema, rowsAsText, type Row } from "../schemas";

// Totals only, never rows of the tables, so the answer stays small however much
// data there is. The queries are the reviewed ones from sales-questions.ts.
const GROUPINGS = {
  month: QUESTIONS.monthly_revenue,
  product: QUESTIONS.top_products,
  customer: QUESTIONS.best_customers,
} as const;

const inputSchema = z.object({
  group_by: z.enum(["month", "product", "customer"]).describe("What to total by."),
  month: monthSchema.optional(),
  limit: z.number().int().min(1).max(50).default(10).describe("For product and customer: how many to show, 1 to 50."),
});

const outputSchema = z.object({
  group_by: z.enum(["month", "product", "customer"]),
  rows: z.array(rowSchema),
  truncated: z.boolean().describe("True when more groups exist than were returned: raise limit."),
  totals: rowSchema.describe("Orders, revenue and average order value over everything in scope, not only the rows shown."),
});

export function registerGetSalesSummary(server: McpServer, databaseUrl: string, identity: Identity): void {
  server.registerTool(
    "get_sales_summary",
    {
      title: "Sales summary",
      description:
        "Total your company's sales by month, product or customer, with the overall orders and revenue. group_by month gives every month, oldest first; product and customer give the biggest first and can be narrowed to one month. For individual orders use list_orders.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ group_by, month, limit }) => {
      if (group_by === "month" && month !== undefined) {
        return invalidInput('group_by "month" already covers every month. Leave month out, or group by product or customer.');
      }
      const def = GROUPINGS[group_by];
      const values = [identity.orgId, ...def.params.map((p) => (p === "limit" ? limit : (month ?? null)))];

      try {
        const { found, totals } = await forTenant(databaseUrl, identity, async (client) => ({
          found: (await client.query(def.sql, values)).rows as Row[],
          totals: (await client.query(QUESTIONS.average_order_value.sql, [identity.orgId, month ?? null])).rows[0] as Row,
        }));
        const truncated = def.params.includes("limit") && found.length > limit;
        const rows = truncated ? found.slice(0, limit) : found;

        const scope = month ? ` in ${month}` : "";
        const text =
          rows.length === 0
            ? `No sales${scope}.`
            : `Sales by ${group_by}${scope}: ${rows.length} row(s)${truncated ? " (more exist: raise limit)" : ""}\n` +
              `${rowsAsText(rows, rows.length)}\nOverall: ${rowsAsText([totals])}`;
        return { content: [{ type: "text", text }], structuredContent: { group_by, rows, truncated, totals } };
      } catch (error) {
        logFailure("get_sales_summary", error);
        return salesDataUnavailable("get_sales_summary");
      }
    },
  );
}
