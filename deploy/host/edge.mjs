import { readFileSync } from "node:fs";
import { isIP } from "node:net";
import process from "node:process";
import { URL } from "node:url";

const maintenance = `{
	admin off
}
http://127.0.0.1:8443 {
	bind 127.0.0.1
	respond "Maintenance" 503
}
`;

export function edge(mode, operator) {
  if (mode === "maintenance" && !operator) return maintenance;
  const privateOnly = mode === "private";
  const restricted = mode === "restricted";
  if ((!privateOnly && !restricted && mode !== "public") ||
      (restricted ? !isIP(operator) || operator.includes("%") : operator !== undefined)) {
    throw new Error("Specify maintenance, private, restricted with a single operator IP, or public.");
  }
  const port = privateOnly ? ":8443" : "";
  const local = privateOnly ? "\n\tbind 127.0.0.1\n\ttls internal" : "";
  const users = restricted ? `remote_ip ${operator} 127.0.0.1 ::1` : "path *";
  const common = readFileSync(new URL("Caddyfile", import.meta.url), "utf8");
  return `{
	admin off
	skip_install_trust
	${privateOnly ? "auto_https disable_redirects" : ""}
	servers {
		timeouts {
			read_header 10s
			read_body 60s
			idle 90s
		}
	}
	log default {
		exclude http.log.error http.log.access
	}
}
${common}
https://nutshelldev.com${port} {${local}
	@operator ${users}
	import nutshell
}
https://www.nutshelldev.com${port} {${local}
	redir https://nutshelldev.com{uri} 308
}
${privateOnly ? "" : `http://www.nutshelldev.com {
	redir https://nutshelldev.com{uri} 308
}
`}`;
}

if (import.meta.main) process.stdout.write(edge(...process.argv.slice(2)));
