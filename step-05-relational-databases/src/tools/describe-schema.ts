import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { withReadOnlyDb } from "../db";
import { salesDataUnavailable } from "../errors";
import type { Identity } from "../identity";
import { describeTables, SCHEMA_GROUPS } from "../schema-info";

const inputSchema = z.object({
  tables: z
    .enum(SCHEMA_GROUPS)
    .default("normalized")
    .describe(
      "Which tables to describe: 'normalized' (the 5 business tables, the default), 'flat' (the original spreadsheet table) or 'all'. Ask for 'flat' or 'all' only to compare the designs.",
    ),
});

const outputSchema = z.object({
  tables: z.array(
    z.object({
      table: z.string(),
      about: z.string().describe("What the table is for, in plain words."),
      rows: z.number().int().describe("How many rows YOUR company has in this table."),
      columns: z.array(z.object({ name: z.string(), type: z.string(), nullable: z.boolean() })),
      primaryKey: z.array(z.string()).describe("Columns that identify one row. Every key starts with org_id, the company."),
      uniqueKeys: z.array(z.object({ columns: z.array(z.string()) })),
      foreignKeys: z.array(
        z.object({
          columns: z.array(z.string()),
          references: z.object({ table: z.string(), columns: z.array(z.string()) }),
        }),
      ),
      checks: z.array(z.string()).describe("Rules the database enforces on every row, such as quantity > 0."),
    }),
  ),
});

export function registerDescribeSchema(server: McpServer, databaseUrl: string, identity: Identity): void {
  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Describe the structure of the sales database: each table, what it is for, its columns, primary and foreign keys, the rules it enforces and how many rows your company has in it. Use this FIRST when the user asks how the data is organised, what can be asked of it, or why it is designed this way, and before choosing a question for answer_business_question. It describes structure only, never the sales figures themselves: call answer_business_question for those. It describes your own company's database and takes no company or table name.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ tables }) => {
      try {
        const described = await withReadOnlyDb(databaseUrl, (client) => describeTables(client, identity.orgId, tables));
        const text = described
          .map((t) => {
            const fks = t.foreignKeys.map((f) => `${f.columns.join(", ")} -> ${f.references.table}(${f.references.columns.join(", ")})`);
            return [
              `${t.table} (${t.rows} rows): ${t.about}`,
              `  columns: ${t.columns.map((c) => `${c.name} ${c.type}${c.nullable ? "" : " not null"}`).join(", ")}`,
              `  primary key: ${t.primaryKey.join(", ") || "none"}`,
              fks.length > 0 ? `  foreign keys: ${fks.join("; ")}` : "",
            ]
              .filter(Boolean)
              .join("\n");
          })
          .join("\n\n");
        return { content: [{ type: "text", text }], structuredContent: { tables: described } };
      } catch (error) {
        console.error("describe_schema failed:", error instanceof Error ? error.message : error);
        return salesDataUnavailable("describe_schema");
      }
    },
  );
}
