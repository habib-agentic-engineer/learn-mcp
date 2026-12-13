import { McpServer } from "@modelcontextprotocol/server";
import type { TenantContext } from "./tenant";
import type { MemberDirectory } from "./members";
import { registerCompanyMembers } from "./tools/company-members";
import { registerCompanySettings } from "./tools/company-settings";
import { registerReviewSales } from "./prompts/review-sales";
import { registerCustomerResources } from "./resources/customer-resources";
import { registerAnswerBusinessQuestion } from "./tools/answer-business-question";
import { registerCompareDesigns } from "./tools/compare-designs";
import { registerCreateOrder } from "./tools/create-order";
import { registerDescribeSchema } from "./tools/describe-schema";
import { registerGetSalesSummary } from "./tools/get-sales-summary";
import { registerListOrders } from "./tools/list-orders";
import { registerListCompanyMembers } from "./tools/list-company-members";

// Called by createMcpHandler on EVERY request. It builds a brand-new server so
// nothing about one request can leak into another. The sales data lives in
// Neon, reached with the connection string passed in, never through a variable
// that outlives the request. So is the tenant context of the caller, verified before
// this runs: every tool uses it to scope its queries to the caller's company.
export function createServer(databaseUrl: string, members: MemberDirectory, tenant: TenantContext, cache: KVNamespace): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-07",
    version: "1.0.0",
  });

  registerListOrders(server, databaseUrl, tenant);
  registerGetSalesSummary(server, databaseUrl, tenant);
  registerCreateOrder(server, databaseUrl, tenant);
  registerDescribeSchema(server, databaseUrl, tenant);
  registerAnswerBusinessQuestion(server, databaseUrl, tenant);
  registerCompareDesigns(server, databaseUrl, tenant);
  registerListCompanyMembers(server, members, tenant);
  registerCompanyMembers(server, members, tenant);
  registerCompanySettings(server, databaseUrl, cache, tenant);
  registerCustomerResources(server, databaseUrl, tenant);
  registerReviewSales(server, tenant);

  return server;
}
