import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { withReadOnlyDb } from "../db";
import { salesDataUnavailable, unsupportedOption } from "../errors";
import type { Identity } from "../identity";
import { QUESTION_IDS, QUESTIONS, type QuestionId } from "../sales-questions";
import { monthSchema, rowSchema, rowsAsText, type Row } from "../schemas";

const inputSchema = z.object({
  question: z
    .enum(QUESTION_IDS)
    .describe(
      "Which business question to answer: " +
        QUESTION_IDS.map((id) => `'${id}' (${QUESTIONS[id].description})`).join(" ") +
        " Pick the closest one.",
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .default(10)
    .describe("For questions that rank things (top_products, best_customers, slowest_products, quiet_customers): how many to show, 1 to 50. Defaults to 10."),
  month: monthSchema.optional(),
});

const outputSchema = z.object({
  question: z.enum(QUESTION_IDS),
  rows: z.array(rowSchema),
  rowCount: z.number().int(),
  truncated: z.boolean().describe("True when more rows exist than were returned: raise limit to see them."),
  month: z.string().nullable().describe("The month the answer covers, or null for the whole data."),
});

// Questions that take each option, so an error can say which ones to use instead.
const takes = (option: "month" | "limit") => QUESTION_IDS.filter((id) => QUESTIONS[id].params.includes(option));

export function registerAnswerBusinessQuestion(server: McpServer, databaseUrl: string, identity: Identity): void {
  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a business question",
      description:
        "Answer one of ten named business questions about your company's sales (monthly revenue, top products, best customers, revenue by category or city, average order value, repeat customers, slowest products, quiet customers, price changes) from the sales database. Choose the question by name; you cannot write SQL, and each question runs a fixed, reviewed query on YOUR company's data only. Optional: month (YYYY-MM) and limit, for the questions that take them. Amounts are in the company's currency. If you are unsure what the data looks like, call describe_schema first. Returns rows plus a short text summary.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ question, limit, month }, _extra) => {
      const def = QUESTIONS[question as QuestionId];

      // Tell the model, instead of silently ignoring an option it thought applied.
      // `limit` has a default, so only a month can be "extra" here.
      if (month !== undefined && !def.params.includes("month")) return unsupportedOption(question, "month", takes("month"));

      // $1 is always the company, from the verified identity. The rest follow
      // the question's own `params` order.
      const values: unknown[] = [identity.orgId, ...def.params.map((p) => (p === "limit" ? limit : (month ?? null)))];

      try {
        const result = await withReadOnlyDb(databaseUrl, (client) => client.query(def.sql, values));
        let rows = result.rows as Row[];
        // Ranking queries ask for one extra row, so we can say there is more.
        const ranked = def.params.includes("limit");
        const truncated = ranked && rows.length > limit;
        if (truncated) rows = rows.slice(0, limit);

        const scope = month ? ` for ${month}` : "";
        const text =
          rows.length === 0
            ? `No rows for "${question}"${scope}. Either this company has no sales data${month ? " in that month" : " yet"}, or nothing matches. ` +
              (month ? "Try without a month, or run monthly_revenue to see which months have data." : "If it has none yet, there is nothing to answer from until sales data is loaded.")
            : `${question}${scope}: ${rows.length} row(s)${truncated ? ` (more exist: raise limit up to 50)` : ""}\n${rowsAsText(rows)}`;
        return {
          content: [{ type: "text", text }],
          structuredContent: { question, rows, rowCount: rows.length, truncated, month: month ?? null },
        };
      } catch (error) {
        console.error("answer_business_question failed:", error instanceof Error ? error.message : error);
        return salesDataUnavailable("answer_business_question");
      }
    },
  );
}
