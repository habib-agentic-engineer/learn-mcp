import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forbiddenForRole, invalidInput, logFailure, salesDataUnavailable } from "../errors";
import { readSettings, settingsSchema, updateSettings, type Settings } from "../settings";
import type { TenantContext } from "../tenant";

const asText = (s: Settings) =>
  `Currency: ${s.currency}. Fiscal year starts in month ${s.fiscal_year_start_month}. Sales threshold: ${s.sales_threshold}.`;

export function registerCompanySettings(server: McpServer, databaseUrl: string, cache: KVNamespace, tenant: TenantContext): void {
  server.registerTool(
    "get_company_settings",
    {
      title: "Get company settings",
      description:
        "Read your company's settings: currency, the month the fiscal year starts, and the sales threshold. Use it before reporting amounts or yearly figures.",
      inputSchema: z.object({}),
      outputSchema: settingsSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      try {
        const settings = await readSettings(databaseUrl, tenant, cache);
        return { content: [{ type: "text", text: asText(settings) }], structuredContent: settings };
      } catch (error) {
        logFailure("get_company_settings", error);
        return salesDataUnavailable("get_company_settings");
      }
    },
  );

  server.registerTool(
    "update_company_settings",
    {
      title: "Update company settings",
      description:
        "Change your company's settings for everyone in it. Admins only: a member gets a 403-style error. Give only the settings to change. Confirm the new values with the user first.",
      inputSchema: settingsSchema.partial(),
      outputSchema: settingsSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (changes) => {
      if (tenant.role !== "admin") return forbiddenForRole("update_company_settings", "admin", tenant.role);
      if (Object.values(changes).every((v) => v === undefined)) return invalidInput("Give at least one setting to change. Nothing was changed.");
      try {
        const settings = await updateSettings(databaseUrl, tenant, cache, changes);
        return { content: [{ type: "text", text: `Saved. ${asText(settings)}` }], structuredContent: settings };
      } catch (error) {
        logFailure("update_company_settings", error);
        return salesDataUnavailable("update_company_settings");
      }
    },
  );
}
