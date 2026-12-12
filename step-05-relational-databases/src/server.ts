import { McpServer } from "@modelcontextprotocol/server";
import type { Identity } from "./identity";
import type { MemberDirectory } from "./members";
import { registerReviewSales } from "./prompts/review-sales";
import { registerCustomerResources } from "./resources/customer-resources";
import { registerAnswerBusinessQuestion } from "./tools/answer-business-question";
import { registerCompareDesigns } from "./tools/compare-designs";
import { registerDescribeSchema } from "./tools/describe-schema";
import { registerListCompanyMembers } from "./tools/list-company-members";

// Called by createMcpHandler on EVERY request. It builds a brand-new server so
// nothing about one request can leak into another. The sales data lives in
// Neon, reached with the connection string passed in, never through a variable
// that outlives the request. So is the identity of the caller, verified before
// this runs: every tool uses it to scope its queries to the caller's company.
export function createServer(databaseUrl: string, members: MemberDirectory, identity: Identity): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-05",
    version: "1.0.0",
  });

  registerDescribeSchema(server, databaseUrl, identity);
  registerAnswerBusinessQuestion(server, databaseUrl, identity);
  registerCompareDesigns(server, databaseUrl, identity);
  registerListCompanyMembers(server, members, identity);
  registerCustomerResources(server, databaseUrl, identity);
  registerReviewSales(server);

  return server;
}
