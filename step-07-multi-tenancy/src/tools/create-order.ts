import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createOrder } from "../create-order";
import { forTenant } from "../tenant-db";
import { logFailure, invalidInput, orderNotSaved } from "../errors";
import type { TenantContext } from "../tenant";

const inputSchema = z.object({
  request_key: z
    .string()
    .regex(/^[A-Za-z0-9_-]{8,64}$/, "8 to 64 letters, digits, - or _.")
    .describe("A new random id for each new order, for example a UUID. If a call fails or you get no answer, retry with the SAME key: it never creates the order twice."),
  customer_email: z.string().trim().min(3).max(200).describe("The exact email of an existing customer."),
  lines: z
    .array(
      z.object({
        product: z.string().trim().min(1).max(100).describe("The exact product name."),
        quantity: z.number().int().min(1).max(10_000),
      }),
    )
    .min(1)
    .max(20)
    .describe("One line per product."),
});

const outputSchema = z.object({
  replayed: z.boolean().describe("True when this request_key had already created the order, so nothing new was written."),
  order: z.object({
    order_number: z.string(),
    order_date: z.string(),
    customer: z.string(),
    customer_email: z.string(),
    total: z.number(),
    lines: z.array(z.object({ product: z.string(), quantity: z.number().int(), unit_price: z.number() })),
  }),
});

export function registerCreateOrder(server: McpServer, databaseUrl: string, tenant: TenantContext): void {
  server.registerTool(
    "create_order",
    {
      title: "Create an order",
      description:
        "Record a new sales order for an existing customer, dated today, at today's catalogue prices. It writes to your company's real data, so confirm the customer, products and quantities with the user first. Orders cannot be edited or deleted here.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ request_key, customer_email, lines }) => {
      try {
        const result = await forTenant(
          databaseUrl,
          tenant,
          (client) => createOrder(client, tenant.orgId, { requestKey: request_key, customerEmail: customer_email, lines }),
          { write: true },
        );
        if (!result.ok) return invalidInput(`${result.reason} Nothing was saved.`);

        const { order, replayed } = result;
        const text =
          `${replayed ? "Already saved earlier" : "Created"}: order ${order.order_number} for ${order.customer}, ` +
          `${order.order_date}, total ${order.total}.\n` +
          order.lines.map((l) => `${l.quantity} x ${l.product} @ ${l.unit_price}`).join("\n");
        return { content: [{ type: "text", text }], structuredContent: { replayed, order } };
      } catch (error) {
        logFailure("create_order", error);
        return orderNotSaved();
      }
    },
  );
}
