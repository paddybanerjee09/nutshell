type SetupState = {
  csrf: string;
  google?: boolean;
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
  h1,h2,p{margin:0;text-wrap:pretty}h1{font-size:32px;line-height:1.25;letter-spacing:-.03em}
  h2{font-size:19px;line-height:1.4;letter-spacing:-.015em}p{margin-top:8px;color:#616172}
  nav{display:flex;gap:0 20px;flex-wrap:wrap;margin-top:12px}
  nav a{display:inline-flex;align-items:center;min-height:44px;font-size:14px;font-weight:600}
  a{color:#6242ce;text-underline-offset:3px}a:hover{color:#4d31ae}
  section{margin-top:32px;padding-top:24px;border-top:1px solid #d3d3df}
  nav+section{margin-top:8px}section:target h2{color:#6242ce}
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
    <p>To configure Google sign-in, GitHub and email, copy the setup key from this file on the computer running Nutshell.</p>
    <code>.local/provider-review/setup-key.txt</code>
    <p>The mail viewer uses a different key. Keep both keys private and out of URLs.</p>
    <form method="post" action="/unlock" autocomplete="off">
      <label>Setup key<input type="password" name="key" required autocomplete="off"></label>
      <div class="actions"><button class="primary" type="submit">Unlock setup</button></div>
    </form>`;
}

function googleSetup(saved: boolean, token: string) {
  return `<section id="google">
    <h2>Google sign-in${saved ? " · Saved" : " (optional)"}</h2>
    ${saved ? "<p>After activation, choose <strong>Continue with Google</strong> to test sign-in. You’ll still need GitHub for repository access.</p>" :
      `<p>Choose a project in <a href="https://console.cloud.google.com/auth/overview" target="_blank" rel="noreferrer">Google Auth Platform</a>.
        Set up the app name, contact email and audience. For external testing, add the Google accounts you’ll use.</p>
      <p>In <a href="https://console.cloud.google.com/auth/clients" target="_blank" rel="noreferrer">Clients</a>,
        create a <strong>Web application</strong> OAuth client. Add this exact address under <strong>Authorized redirect URIs</strong>.</p>
      <code tabindex="0">https://127.0.0.1:3443/api/auth/callback/google</code>
      <form method="post" action="/google" autocomplete="off">${token}
        <label>Google client ID<input name="GOOGLE_CLIENT_ID" required maxlength="267" autocapitalize="none" spellcheck="false" autocomplete="off"></label>
        <label>Google client secret<input type="password" name="GOOGLE_CLIENT_SECRET" required maxlength="256" autocomplete="off" aria-describedby="google-storage"></label>
        <small id="google-storage">Nutshell saves both values on this computer. Keep the secret out of chat and source control.</small>
        <div class="actions"><button type="submit">Save Google settings</button></div>
      </form>`}
  </section>`;
}

function providers(state: SetupState, token: string) {
  const install = "After signup, install the app on GitHub and select only the private repository you want to connect.";
  if (state.activated) return `<h1>GitHub and email are active</h1>
    ${state.google ? "<p>Google sign-in is configured. Choose <strong>Continue with Google</strong> to test it, then link GitHub.</p>" : ""}
    <p>Create an account in the separate database, or sign in if you already have one there.
    Check your inbox for verification and password reset links.</p>
    <p>${install}</p>
    <div class="actions"><a class="primary" href="https://127.0.0.1:3443/login?intent=signup">Create an account</a>
      <a href="https://127.0.0.1:3443/login">Sign in</a></div>`;
  return `<h1>Set up sign-in and email</h1>
    <p>Verify GitHub and SMTP to activate external delivery. Save Google settings first if you want Google sign-in.</p>
    ${state.error ? `<p role="alert">${escapeHtml(state.error)}</p>` : ""}
    ${state.notice ? `<p role="status">${escapeHtml(state.notice)}</p>` : ""}
    <nav aria-label="Setup sections">
      <a href="#google">Google</a><a href="#github">GitHub</a><a href="#smtp">Email</a><a href="#activate">Activation</a>
    </nav>
    ${googleSetup(!!state.google, token)}
    <section id="github">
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
    <section id="smtp">
      <h2>SMTP email${state.smtp ? " · Verified" : ""}</h2>
      ${state.smtp ? "<p>The mail server accepted your credentials. Verification sent no email.</p>" :
        `<p>Use your provider’s SMTP settings with TLS on port 465 or STARTTLS on 587. Verification signs in without sending a message.</p>
        <p>For Gmail, use <strong>smtp.gmail.com</strong>, your full email address and a dedicated
          <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noreferrer">app password</a>
          if your account supports it. Keep your regular Google password private.</p>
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
          <small id="recipients">Only these addresses can receive verification links, password resets and task emails. Include your own address.
            Separate up to 50 addresses with commas.</small>
          <div class="actions"><button type="submit">Verify SMTP</button></div>
        </form>`}
    </section>
    <section id="activate">
      <h2>Switch to real email delivery</h2>
      <p>Activation briefly stops Nutshell and starts it with a separate database. Your local accounts stay intact.
        The local mail viewer stops. Use your inbox to open verification links after switching.</p>
      ${state.github && state.smtp ? `<form method="post" action="/activate">${token}
        <button class="primary" type="submit">${state.google ? "Activate all three providers" : "Activate GitHub and email"}</button></form>` :
        "<p>Complete both GitHub and SMTP verification to enable activation.</p>"}
    </section>`;
}

function page(content: string, compact: boolean, token = "") {
  return `<!doctype html>
    <html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <link rel="icon" type="image/png" href="/logo.png"><title>Sign-in and email setup · Nutshell</title><style>${styles}</style></head>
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
