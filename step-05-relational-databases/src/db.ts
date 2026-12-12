import { Client } from "pg";

// The one place the Worker opens a connection to Neon (business data).
// Sign-in data stays in D1; nothing here touches it.
//
// Why a new Client per call and no shared one: a Worker must never keep request
// data or open connections in a variable that outlives the request (book lesson
// 17.4), and a TCP connection opened in one request cannot be used by another.
// Step 6 puts Hyperdrive in front of Neon, which pools connections for us, and
// only the connection string below changes.
//
// The connection string comes from the DATABASE_URL secret (.dev.vars locally,
// `wrangler secret put DATABASE_URL` when deployed). It is never logged.

// Clients we are closing on purpose. Closing a socket can raise a "socket has
// been closed" error event that is expected, not a fault worth logging.
const closing = new WeakSet<Client>();

export function createClient(connectionString: string): Client {
  const client = new Client({ connectionString });
  // Without a listener, a dropped connection is an unhandled "error" event that
  // crashes the whole request. With one, it is logged and the request fails
  // cleanly on its next query. Only the message is logged: it never contains
  // the connection string, but an error object might carry more than we want.
  client.on("error", (error) => {
    if (!closing.has(client)) console.error("Postgres connection error:", error.message);
  });
  return client;
}

// The same, but inside a READ ONLY transaction with a time limit. Every tool in
// this step only reads, so Postgres itself refuses an INSERT, UPDATE or DELETE
// here even if a query were ever written wrong. A second lock behind the fixed
// SQL, and a runaway query cannot hold a connection for more than a few seconds.
export async function withReadOnlyDb<T>(connectionString: string, work: (client: Client) => Promise<T>): Promise<T> {
  return withDb(connectionString, async (client) => {
    await client.query("BEGIN READ ONLY");
    try {
      // SET LOCAL lasts for this transaction only.
      await client.query("SET LOCAL statement_timeout = '5s'");
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    }
  });
}

// Opens a connection, runs `work`, and always closes the connection, even when
// `work` throws. Tools call this and never see the Client being created.
export async function withDb<T>(connectionString: string, work: (client: Client) => Promise<T>): Promise<T> {
  const client = createClient(connectionString);
  await client.connect();
  try {
    return await work(client);
  } finally {
    // end() can itself fail on a connection that is already gone. That must not
    // hide the real result or the real error from `work`.
    closing.add(client);
    await client.end().catch(() => {});
  }
}
