import { describe, expect, it } from "vitest";
import { COMPARISON_IDS, COMPARISONS } from "../src/design-comparisons";
import { LIST_ORDERS_SQL } from "../src/order-queries";
import { QUESTION_IDS, QUESTIONS } from "../src/sales-questions";

// Static checks on the fixed SQL itself. They need no database, and they fail the
// moment someone writes a question that could read across companies, forgets to
// declare a parameter, or builds SQL out of input.

const allSql = [
  { name: "list_orders", sql: LIST_ORDERS_SQL, expectedParams: 7 },
  ...QUESTION_IDS.map((id) => ({ name: id, sql: QUESTIONS[id].sql, expectedParams: QUESTIONS[id].params.length })),
  ...COMPARISON_IDS.flatMap((id) => [
    { name: `${id} (flat)`, sql: COMPARISONS[id].flatSql, expectedParams: 0 },
    { name: `${id} (normalized)`, sql: COMPARISONS[id].normalizedSql, expectedParams: 0 },
  ]),
];

describe("every fixed query is scoped to one company", () => {
  it("has ten business questions and four comparisons", () => {
    expect(QUESTION_IDS).toHaveLength(10);
    expect(COMPARISON_IDS).toHaveLength(4);
  });

  for (const { name, sql } of allSql) {
    it(`${name}: filters by org_id = $1`, () => {
      expect(sql).toMatch(/org_id\s*=\s*\$1/);
    });

    it(`${name}: every JOIN also joins on org_id`, () => {
      const joins = sql.split("\n").filter((line) => /\bJOIN\b/.test(line) && !/CROSS JOIN/.test(line));
      for (const line of joins) expect(line, `a JOIN without org_id: ${line.trim()}`).toMatch(/org_id/);
    });

    it(`${name}: is a plain read (no write, no semicolon, nothing left to fill in)`, () => {
      expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|CREATE|GRANT)\b/i);
      expect(sql).not.toContain(";");
      expect(sql).not.toMatch(/\$MONTH|\$LIMIT/);
    });
  }

  for (const { name, sql, expectedParams } of allSql) {
    it(`${name}: uses exactly the placeholders it declares`, () => {
      const used = [...new Set([...sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])))].sort((a, b) => a - b);
      // $1 is the company, then one placeholder per declared option.
      expect(used).toEqual(Array.from({ length: expectedParams + 1 }, (_, i) => i + 1));
    });
  }
});
