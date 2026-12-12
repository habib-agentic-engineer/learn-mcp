import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { COMPARISON_IDS, COMPARISONS } from "../design-comparisons";
import { withReadOnlyDb } from "../db";
import { salesDataUnavailable } from "../errors";
import type { Identity } from "../identity";

const MAX_DIFFERENCES = 20;

const inputSchema = z.object({
  comparison: z
    .enum(COMPARISON_IDS)
    .describe(
      "Which question to ask of both designs: " +
        COMPARISON_IDS.map((id) => `'${id}' (${COMPARISONS[id].description})`).join(" "),
    ),
});

const outputSchema = z.object({
  comparison: z.enum(COMPARISON_IDS),
  flatRows: z.number().int().describe("How many answer rows the flat spreadsheet table gave."),
  normalizedRows: z.number().int().describe("How many answer rows the normalized tables gave."),
  differenceCount: z.number().int(),
  differences: z
    .array(z.object({ key: z.string(), flat: z.string().nullable(), normalized: z.string().nullable() }))
    .describe("Where the two designs gave different answers. null means that design had no row for this key."),
  truncated: z.boolean().describe("True when there were more than 20 differences; only the first 20 are listed."),
  explanation: z.string().describe("Why the designs agree or differ, in plain words."),
  queries: z.object({ flat: z.string(), normalized: z.string() }).describe("The exact SQL that ran, so it can be read and checked."),
});

const squash = (sql: string) => sql.trim().replace(/\s+/g, " ");

export function registerCompareDesigns(server: McpServer, databaseUrl: string, identity: Identity): void {
  server.registerTool(
    "compare_designs",
    {
      title: "Compare the flat sheet with the normalized tables",
      description:
        "Ask the same question of the original flat spreadsheet table and of the normalized tables, and show exactly where the answers differ and why (update anomaly, first normal form). Use it when the user asks why the data was redesigned, what was wrong with the spreadsheet, or wants proof that the normalized design is right. Four comparisons: customer_cities, units_sold_per_product, total_revenue and product_count. It reads YOUR company's data only and takes no company or SQL. For ordinary business questions use answer_business_question instead.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ comparison }) => {
      const def = COMPARISONS[comparison];
      try {
        const [flat, normalized] = await withReadOnlyDb(databaseUrl, async (client) => {
          const a = await client.query<{ key: string; value: string }>(def.flatSql, [identity.orgId]);
          const b = await client.query<{ key: string; value: string }>(def.normalizedSql, [identity.orgId]);
          return [a.rows, b.rows] as const;
        });

        // Line the two answers up by key; keep only the keys where they differ.
        const flatByKey = new Map(flat.map((r) => [r.key, r.value]));
        const normalizedByKey = new Map(normalized.map((r) => [r.key, r.value]));
        const keys = [...new Set([...flatByKey.keys(), ...normalizedByKey.keys()])].sort();
        const all = keys
          .map((key) => ({ key, flat: flatByKey.get(key) ?? null, normalized: normalizedByKey.get(key) ?? null }))
          .filter((d) => d.flat !== d.normalized);
        const differences = all.slice(0, MAX_DIFFERENCES);

        const explanation = all.length === 0 ? def.whenSame : def.whenDifferent;
        const lines = differences.map((d) => `${d.key}: flat = ${d.flat ?? "(no row)"}, normalized = ${d.normalized ?? "(no row)"}`);
        const text =
          `${comparison}: ${all.length === 0 ? "the designs agree" : `${all.length} difference(s)`}.\n` +
          (lines.length > 0 ? `${lines.join("\n")}\n` : "") +
          (all.length > MAX_DIFFERENCES ? `(Showing the first ${MAX_DIFFERENCES}.)\n` : "") +
          explanation;

        return {
          content: [{ type: "text", text }],
          structuredContent: {
            comparison,
            flatRows: flat.length,
            normalizedRows: normalized.length,
            differenceCount: all.length,
            differences,
            truncated: all.length > MAX_DIFFERENCES,
            explanation,
            queries: { flat: squash(def.flatSql), normalized: squash(def.normalizedSql) },
          },
        };
      } catch (error) {
        console.error("compare_designs failed:", error instanceof Error ? error.message : error);
        return salesDataUnavailable("compare_designs");
      }
    },
  );
}
