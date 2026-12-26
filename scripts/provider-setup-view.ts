type SetupState = {
  csrf: string;
  github: boolean;
  smtp: boolean;
  error?: string;
  notice?: string;
  activated?: boolean;
};

const styles = `
  *{box-sizing:border-box}
  body{margin:0;background:#ffffff;color:#30303b;color-scheme:light;overflow-wrap:anywhere;
    font:16px/1.6 Inter,-apple-system,"Segoe UI",sans-serif}
  header{background:#ffffff;border-bottom:1px solid #e2e2eb}
  header div,main{width:min(640px,100% - 40px);margin:auto}
  header div,.actions{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
  header div{padding:12px 0;font-size:19px}header form{margin-left:auto}
  img{width:40px;height:auto;object-fit:contain}
  main{padding:clamp(32px,7vw,80px) 0 56px}.compact{max-width:460px}
  h1,h2,p{margin:0}h1{font-size:32px;line-height:1.25;letter-spacing:-.03em}
  h2{font-size:19px;line-height:1.4;letter-spacing:-.015em}p{margin-top:8px;color:#616172}
  section{margin-top:24px;padding-top:24px;border-top:1px solid #d3d3df}
  code{display:block;margin:10px 0;padding:10px 12px;user-select:all;background:#f5f5f9;
    font:13px/1.6 "JetBrains Mono","Fira Code",monospace;border:1px solid #d3d3df;border-radius:4px}
  main form,.actions,.pair+label{margin-top:16px}
  .pair{display:grid;grid-template-columns:minmax(0,1fr) 158px;gap:16px}
  .pair+.pair,label+label{margin-top:16px}.credentials{grid-template-columns:repeat(2,minmax(0,1fr))}
  .pair label{margin:0}label,small{display:block;font-size:13px}small{margin-top:6px;color:#616172}
  input,select,button,.actions a{border:1px solid #d3d3df;border-radius:4px;min-height:44px;
    color:inherit;font:inherit;padding:8px 12px;max-width:100%}
  input,select{display:block;font-size:16px;width:100%;min-width:0;margin-top:6px;background:#ffffff;border-color:#9393a4;caret-color:#6242ce}
  button,.actions a{font-size:13px;font-weight:600;cursor:pointer;background:#f5f5f9}
  .actions a{display:inline-flex;align-items:center;text-decoration:none}
  button:hover,.actions a:hover{background:#efeff6;text-decoration:underline}
  .primary,.primary:hover,.actions .primary,.actions .primary:hover{background:#6242ce;color:#ffffff}
  :focus-visible{outline:2px solid #6242ce;outline-offset:3px}
  [role=alert],[role=status]{padding:10px 12px;background:#f5f5f9;border:1px solid #d3d3df;color:#30303b}
  [role=alert]{color:#a12b40}[role=status]{color:#12654e}
  @media(max-width:520px){main{padding-top:24px}.pair{grid-template-columns:minmax(0,1fr)}
    main button,.actions a{width:100%;justify-content:center}}
`;

function escapeHtml(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function unlock() {
  return `<h1>Unlock setup</h1>
    <p>Open this file on the computer running Nutshell and copy the setup key.</p>
    <code>.local/provider-review/setup-key.txt</code>
    <p>The mail viewer uses a different key. Keep both keys private and out of URLs.</p>
    <form method="post" action="/unlock" autocomplete="off">
      <label>Setup key<input type="password" name="key" required autocomplete="off"></label>
      <div class="actions"><button class="primary" type="submit">Unlock setup</button></div>
    </form>`;
}

function providers(state: SetupState, token: string) {
  const install = "After signup, install the app on GitHub and select only the private repository you want to connect.";
  if (state.activated) return `<h1>GitHub and email are active</h1>
    <p>Create an account in the separate database, or sign in if you already have one there.
    Check your inbox for verification and password reset links.</p>
    <p>${install}</p>
    <div class="actions"><a class="primary" href="https://127.0.0.1:3443/login?intent=signup">Create an account</a>
      <a href="https://127.0.0.1:3443/login">Sign in</a></div>`;
  return `<h1>Set up GitHub and email</h1>
    <p>Verify both connections before switching Nutshell to real email delivery.</p>
    ${state.error ? `<p role="alert">${escapeHtml(state.error)}</p>` : ""}
    ${state.notice ? `<p role="status">${escapeHtml(state.notice)}</p>` : ""}
    <section>
      <h2>GitHub App${state.github ? " · Verified" : ""}</h2>
      ${state.github ? "" : `<p>Register a private app under the account that owns your repository. It requests read access to repository metadata
        and write access to contents and pull requests so you can propose changes for review.</p>`}
      <p>${install}</p>
      ${state.github ? "" : `<form method="post" action="/github" autocomplete="off">${token}
        <label>GitHub organization (optional)<input name="organization" maxlength="39" autocapitalize="none"
          spellcheck="false" aria-describedby="owner"></label>
        <small id="owner">Leave blank for your personal account. For a team, enter the organization name from its GitHub URL.
          Only members of that organization can authorize its private app.</small>
        <div class="actions"><button type="submit">Register on GitHub</button></div>
      </form>`}
    </section>
    <section>
      <h2>SMTP email${state.smtp ? " · Verified" : ""}</h2>
      ${state.smtp ? "<p>The mail server accepted your credentials. Verification sent no email.</p>" :
        `<p>Use the SMTP settings from your mail provider. Verification signs in to the server without sending a message.</p>
        <form method="post" action="/smtp" autocomplete="off">${token}
          <div class="pair">
            <label>SMTP host<input name="SMTP_HOST" required maxlength="253" autocapitalize="none" spellcheck="false"></label>
            <label>Port<select name="SMTP_PORT" required>
              <option value="465">465 · TLS</option><option value="587">587 · STARTTLS</option>
            </select></label>
          </div>
          <div class="pair credentials">
            <label>SMTP username<input name="SMTP_USER" required maxlength="1024" autocapitalize="none" spellcheck="false"></label>
            <label>SMTP password<input type="password" name="SMTP_PASSWORD" required maxlength="1024" autocomplete="off"></label>
          </div>
          <label>Sender email address<input type="email" name="SMTP_FROM" required maxlength="254"></label>
          <label>Allowed recipients<input type="email" name="SMTP_RECIPIENTS" required multiple maxlength="12800" aria-describedby="recipients"></label>
          <small id="recipients">Only these addresses can receive codes and task emails. Include your own address.
            Separate up to 50 addresses with commas.</small>
          <div class="actions"><button type="submit">Verify SMTP</button></div>
        </form>`}
    </section>
    <section>
      <h2>Switch to real email delivery</h2>
      <p>Activation briefly stops Nutshell and starts it with a separate database. Your local accounts stay intact.
        Create a new account after switching. The local viewer stops and no longer captures codes.</p>
      ${state.github && state.smtp ? `<form method="post" action="/activate">${token}
        <button class="primary" type="submit">Activate GitHub and email</button></form>` : ""}
    </section>`;
}

function page(content: string, compact: boolean, token = "") {
  return `<!doctype html>
    <html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <link rel="icon" type="image/png" href="/logo.png"><title>GitHub and email setup · Nutshell</title><style>${styles}</style></head>
    <body><header><div><img src="/logo.png" alt="" width="192" height="192"><strong>Nutshell</strong>
      ${token ? `<form method="post" action="/lock">${token}<button type="submit">Lock setup</button></form>` : ""}
    </div></header>
    <main${compact ? ' class="compact"' : ""}>${content}</main>
    </body></html>`;
}

export function setupPage(state: SetupState | null): string {
  const token = state ? `<input type="hidden" name="csrf" value="${escapeHtml(state.csrf)}">` : "";
  return page(state ? providers(state, token) : unlock(), !state || !!state.activated, token);
}

export function registrationPage(organization: string | null, state: string, manifest: string) {
  const owner = organization ? `the <strong>${escapeHtml(organization)}</strong> organization` : "your personal account";
  const prefix = organization ? "/organizations/" + encodeURIComponent(organization) : "";
  return page(`<h1>Register on GitHub</h1>
    <p>This private app can only be installed on ${owner}. Review the owner and permissions on GitHub,
    then return to this browser. Installation and repository selection happen separately.</p>
    ${organization ? "<p>Register as an organization owner or a manager of all its apps. An owner may need to approve installation.</p>" : ""}
    <form method="post" action="https://github.com${prefix}/settings/apps/new?state=${escapeHtml(state)}">
      <input type="hidden" name="manifest" value="${escapeHtml(manifest)}">
      <div class="actions"><button class="primary">Continue to GitHub</button><a href="/">Change owner</a></div>
    </form>`, true);
}
