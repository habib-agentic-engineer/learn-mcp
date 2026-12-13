import type { Client } from "pg";

// What describe_schema reports. The list of tables is a constant in this file,
// never a tool argument: the model chooses a group of tables, not a table name,
// so a table name is never built from anything it sent.

export const SCHEMA_GROUPS = ["normalized", "flat", "all"] as const;
export type SchemaGroup = (typeof SCHEMA_GROUPS)[number];

interface TableInfo {
  /** Schema-qualified name as Postgres knows it. */
  qualified: string;
  group: "normalized" | "flat";
  /** What the table is for, in words the model can repeat to a business user. */
  about: string;
}

const TABLES: TableInfo[] = [
  { qualified: "public.categories", group: "normalized", about: "Product categories. Each category exists once, so renaming one is one change." },
  { qualified: "public.products", group: "normalized", about: "The catalogue. Each product belongs to one category and has today's list_price." },
  { qualified: "public.customers", group: "normalized", about: "The companies and shops that buy. Each customer exists once, with one email and one city." },
  { qualified: "public.orders", group: "normalized", about: "One row per order: which customer, and on which date. order_number is the human-readable number such as SO-1001." },
  {
    qualified: "public.order_items",
    group: "normalized",
    about: "One row per product on an order. unit_price is the price the customer actually paid. It is a copy on purpose: it must not change when the catalogue price does.",
  },
  {
    qualified: "staging.flat_sales",
    group: "flat",
    about: "The original spreadsheet, one row per order line, with the customer's and product's details repeated on every row. Kept to show the problems normalization fixes.",
  },
];

export interface ColumnInfo {
  name: string;
  type: string;
  nullable: boolean;
}
export interface KeyInfo {
  columns: string[];
}
export interface ForeignKeyInfo {
  columns: string[];
  references: { table: string; columns: string[] };
}
export interface TableDescription {
  table: string;
  about: string;
  /** Rows this company has in the table. */
  rows: number;
  columns: ColumnInfo[];
  primaryKey: string[];
  uniqueKeys: KeyInfo[];
  foreignKeys: ForeignKeyInfo[];
  checks: string[];
}

// "public.orders" is shown as "orders"; the staging table keeps its schema.
const shown = (qualified: string) => qualified.replace(/^public\./, "");

export async function describeTables(client: Client, orgId: string, group: SchemaGroup): Promise<TableDescription[]> {
  const chosen = TABLES.filter((t) => group === "all" || t.group === group);
  const names = chosen.map((t) => t.qualified);

  const columns = await client.query<{ tbl: string; name: string; type: string; nullable: boolean }>(
    `SELECT n.nspname || '.' || c.relname AS tbl, a.attname AS name,
            format_type(a.atttypid, a.atttypmod) AS type, NOT a.attnotnull AS nullable
     FROM pg_attribute a
     JOIN pg_class c ON c.oid = a.attrelid
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE a.attnum > 0 AND NOT a.attisdropped AND n.nspname || '.' || c.relname = ANY($1::text[])
     ORDER BY tbl, a.attnum`,
    [names],
  );

  const constraints = await client.query<{
    tbl: string;
    kind: string;
    columns: string[] | null;
    ref_table: string | null;
    ref_columns: string[] | null;
    definition: string;
  }>(
    `SELECT n.nspname || '.' || c.relname AS tbl, con.contype AS kind,
            -- ::text because the driver cannot parse Postgres's "name[]" type.
            (SELECT array_agg(a.attname::text ORDER BY k.ord)
               FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
               JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum) AS columns,
            fn.nspname || '.' || fc.relname AS ref_table,
            (SELECT array_agg(a.attname::text ORDER BY k.ord)
               FROM unnest(con.confkey) WITH ORDINALITY AS k(attnum, ord)
               JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.attnum) AS ref_columns,
            pg_get_constraintdef(con.oid) AS definition
     FROM pg_constraint con
     JOIN pg_class c ON c.oid = con.conrelid
     JOIN pg_namespace n ON n.oid = c.relnamespace
     LEFT JOIN pg_class fc ON fc.oid = con.confrelid
     LEFT JOIN pg_namespace fn ON fn.oid = fc.relnamespace
     WHERE con.contype IN ('p', 'u', 'f', 'c') AND n.nspname || '.' || c.relname = ANY($1::text[])
     ORDER BY tbl, con.conname`,
    [names],
  );

  const result: TableDescription[] = [];
  for (const table of chosen) {
    // The table name comes from the constant list above, never from the model.
    const count = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table.qualified} WHERE org_id = $1`, [orgId]);
    const mine = constraints.rows.filter((c) => c.tbl === table.qualified);
    result.push({
      table: shown(table.qualified),
      about: table.about,
      rows: count.rows[0]?.n ?? 0,
      columns: columns.rows
        .filter((c) => c.tbl === table.qualified)
        .map((c) => ({ name: c.name, type: c.type, nullable: c.nullable })),
      primaryKey: mine.find((c) => c.kind === "p")?.columns ?? [],
      uniqueKeys: mine.filter((c) => c.kind === "u").map((c) => ({ columns: c.columns ?? [] })),
      foreignKeys: mine
        .filter((c) => c.kind === "f")
        .map((c) => ({
          columns: c.columns ?? [],
          references: { table: shown(c.ref_table ?? ""), columns: c.ref_columns ?? [] },
        })),
      checks: mine.filter((c) => c.kind === "c").map((c) => c.definition),
    });
  }
  return result;
}
