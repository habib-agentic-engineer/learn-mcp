// Used ONLY by the Better Auth CLI to generate the D1 schema:
//   npx auth generate --config auth.cli.ts --output migrations/0001_auth.sql
// D1 can only be reached from inside a Worker, so the CLI cannot read it. It
// reads the plugin list from createAuth() and writes the SQL for a throwaway
// in-memory SQLite database instead. Nothing here runs in the Worker.
import Database from "better-sqlite3";
import { createAuth } from "./src/auth";

export const auth = createAuth({
  database: new Database(":memory:"),
  baseURL: "http://localhost:8787",
  secret: "cli-only-this-is-not-a-real-secret-0000",
});
