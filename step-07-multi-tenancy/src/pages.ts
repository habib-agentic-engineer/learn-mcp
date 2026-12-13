// The three small pages the OAuth flow sends a person to. Better Auth is an API
// with no screens of its own, so the Worker serves them. They hold no secrets
// and show no stored data as HTML: everything from the API is written with
// textContent, never innerHTML, so a company or user name can't inject markup.
//
// Each page posts back to Better Auth with the signed query string it was opened
// with (oauth_query). Better Auth answers { redirect: true, url } and the page
// follows it, which carries the flow on to the next step or back to the client.

const SHARED_SCRIPT = `
const $ = (id) => document.getElementById(id);
const oauthQuery = location.pathname === "/invitations" ? "" : location.search.slice(1);
const say = (text, bad) => { const m = $("msg"); m.textContent = text; m.className = bad ? "bad" : ""; };
async function post(path, body) {
  const res = await fetch("/api/auth" + path, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(oauthQuery ? { ...body, oauth_query: oauthQuery } : body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error_description || data.message || "Something went wrong (" + res.status + ").");
  return data;
}
// Only ever follow http(s) and same-site paths. Better Auth has already checked
// the address against the client's registered redirect URIs; this stops a
// javascript: or data: address from ever running if that check were wrong.
function follow(data, fallback) {
  if (!(data && data.redirect && data.url)) return say(fallback);
  let target;
  try { target = new URL(data.url, location.origin); } catch { return say("The redirect address was not valid.", true); }
  if (target.protocol !== "https:" && target.protocol !== "http:") return say("Refusing to follow a redirect to " + target.protocol, true);
  location.href = target.href;
}
`;

const PAGES: Record<string, { title: string; body: string; script: string }> = {
  "/sign-in": {
    title: "Sign in to Stockroom",
    body: `
      <h1>Sign in to Stockroom</h1>
      <p>Use your email and password. New here? Fill in your name too and choose <b>Create account</b>: you get your own company.</p>
      <label>Name (new accounts only)<input id="name" autocomplete="name"></label>
      <label>Email<input id="email" type="email" autocomplete="email" required></label>
      <label>Password (12 characters or more)<input id="password" type="password" autocomplete="current-password" minlength="12" required></label>
      <div class="row"><button id="in">Sign in</button><button id="up" class="alt">Create account</button></div>`,
    script: `
      const creds = () => ({ email: $("email").value.trim(), password: $("password").value });
      $("in").onclick = async () => {
        try { follow(await post("/sign-in/email", creds()), "Signed in. You can close this tab."); }
        catch (e) { say(e.message, true); }
      };
      $("up").onclick = async () => {
        const name = $("name").value.trim();
        if (!name) return say("Enter your name to create an account.", true);
        try { follow(await post("/sign-up/email", { ...creds(), name }), "Account created. You can close this tab."); }
        catch (e) { say(e.message, true); }
      };`,
  },
  "/select-company": {
    title: "Choose a company",
    body: `
      <h1>Which company are you connecting for?</h1>
      <p>The connection is tied to one company. Notes and members you see through it belong to that company only.</p>
      <div id="list" class="list"></div>`,
    script: `
      async function choose(id) {
        try {
          await post("/organization/set-active", { organizationId: id });
          follow(await post("/oauth2/continue", { postLogin: true }), "Company chosen.");
        } catch (e) { say(e.message, true); }
      }
      (async () => {
        try {
          const res = await fetch("/api/auth/organization/list", { credentials: "same-origin" });
          const orgs = res.ok ? await res.json() : [];
          if (!orgs.length) return say("You are not a member of any company. Sign in again, or ask an admin to invite you.", true);
          if (orgs.length === 1) return choose(orgs[0].id);
          for (const org of orgs) {
            const b = document.createElement("button");
            b.textContent = org.name;
            b.onclick = () => choose(org.id);
            $("list").appendChild(b);
          }
        } catch (e) { say(e.message, true); }
      })();`,
  },
  "/invitations": {
    title: "Accept an invitation",
    body: `
      <h1>Join a company on Stockroom</h1>
      <p>Sign in with the email address that was invited, then accept. New here? Fill in your name and choose <b>Create account</b>.</p>
      <label>Name (new accounts only)<input id="name" autocomplete="name"></label>
      <label>Email<input id="email" type="email" autocomplete="email"></label>
      <label>Password (12 characters or more)<input id="password" type="password" autocomplete="current-password" minlength="12"></label>
      <div class="row"><button id="in">Sign in</button><button id="up" class="alt">Create account</button></div>
      <div class="row"><button id="accept">Accept invitation</button></div>`,
    script: `
      const creds = () => ({ email: $("email").value.trim(), password: $("password").value });
      const run = async (work, done) => { try { await work(); say(done); } catch (e) { say(e.message, true); } };
      $("in").onclick = () => run(() => post("/sign-in/email", creds()), "Signed in. Now choose Accept invitation.");
      $("up").onclick = () => run(() => post("/sign-up/email", { ...creds(), name: $("name").value.trim() }), "Account created. Your email must be verified before you can accept.");
      $("accept").onclick = () => run(
        () => post("/organization/accept-invitation", { invitationId: new URLSearchParams(location.search).get("id") || "" }),
        "You have joined. Connect the Stockroom server again and choose this company.");`,
  },
  "/consent": {
    title: "Allow access",
    body: `
      <h1>Allow this app to use Stockroom?</h1>
      <p id="who"></p>
      <p>It will be able to read and change <b>your</b> notes in the company you chose, and nothing else. You can disconnect it at any time.</p>
      <div class="row"><button id="yes">Allow</button><button id="no" class="alt">Deny</button></div>`,
    script: `
      const q = new URLSearchParams(oauthQuery);
      let host = q.get("client_id") || "an app";
      try { host = new URL(host).hostname; } catch {}
      $("who").textContent = "App: " + host;
      const answer = async (accept) => {
        try { follow(await post("/oauth2/consent", { accept }), accept ? "Allowed." : "Denied."); }
        catch (e) { say(e.message, true); }
      };
      $("yes").onclick = () => answer(true);
      $("no").onclick = () => answer(false);`,
  },
};

const STYLE = `
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 26rem; margin: 3rem auto; padding: 0 1rem; color: #1a1a1a; }
  label { display: block; margin: .8rem 0; font-size: .9rem; }
  input { display: block; width: 100%; box-sizing: border-box; padding: .5rem; font: inherit; margin-top: .2rem; }
  button { padding: .55rem 1rem; font: inherit; cursor: pointer; border: 1px solid #1a1a1a; background: #1a1a1a; color: #fff; border-radius: 6px; }
  button.alt { background: #fff; color: #1a1a1a; }
  .row { display: flex; gap: .6rem; margin-top: 1rem; } .list { display: grid; gap: .6rem; }
  #msg { margin-top: 1rem; min-height: 1.4rem; } #msg.bad { color: #b00020; }
  @media (prefers-color-scheme: dark) { body { background: #111; color: #eee; } button { background: #eee; color: #111; border-color: #eee; } button.alt { background: #111; color: #eee; } }`;

export function pageFor(pathname: string): Response | null {
  const page = PAGES[pathname];
  if (!page) return null;
  // A fresh nonce per response lets exactly this inline script run, and nothing
  // else. frame-ancestors stops another site framing the consent screen.
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${page.title}</title><style>${STYLE}</style></head><body>${page.body}<p id="msg" role="status"></p><script nonce="${nonce}">${SHARED_SCRIPT}${page.script}</script></body></html>`;
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    },
  });
}
