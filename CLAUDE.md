# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Running the app

```bash
npm start          # starts Express server on http://localhost:3000
```

No build step. The frontend is static HTML served from `public/`.

To kill a running instance on Windows when port 3000 is already in use:
```bash
netstat -ano | grep ":3000"          # find the PID
powershell -Command "Stop-Process -Id <PID> -Force"
```

## Environment variables (`.env`)

| Variable | Purpose |
|---|---|
| `VOAPP_USERNAME` | HTTP Basic Auth user for `https://8x8.tools/voapp/` |
| `VOAPP_PASSWORD` | HTTP Basic Auth password |
| `SSH_KEY_PATH` | Absolute path to the PuTTY `.ppk` private key |
| `SSH_KEY_PASSPHRASE` | Passphrase for the `.ppk` key |

## Architecture

Single-file Express backend (`server.js`) + single-page frontend (`public/index.html`). No framework on the frontend — plain JS.

**Request flow for `POST /api/search` (`{ pbx, gun }`)**:

1. **voapp lookup** — `axios` GET to `https://8x8.tools/voapp/?pbx=<name>` with Basic Auth. The Active Server IP is scraped from the HTML response via regex (`parseActiveIP`).
2. **Host key fingerprint** — `ssh-keyscan` fetches the server's ed25519 key; `ssh-keygen -lf -` extracts the `SHA256:…` fingerprint. This avoids interactive host-key prompts with plink (`-batch -hostkey <fingerprint>`).
3. **SSH command** — `plink.exe` (`C:\Program Files\PuTTY\plink.exe`) runs a remote pipeline on the Active Server. The `.ppk` key and passphrase come from `.env`.
4. **Remote pipeline** runs in `/usr/local/ipbx/IntraSwitch/http/out/`:
   ```bash
   grep -A1 "<gun>" "<pbx>".{log.{300..1},log} | grep "create mEndpoint" \
     | awk '{gsub(/\(|\)|mEndpoint/,""); print $1,$2,$13}' \
     | cut -d";" -f1 | cut -d"-" -f2,3,4
   ```
   Output format: `MM-DD HH:MM:SS,ms] sip:<gun>@<ip>:<port>[;transport=TLS]`
5. **Result parsing** — regex extracts `timestamp`, `ip`, `port` from each output line. The frontend renders a table plus an auto-generated conclusion (last seen, IP stability, avg re-registration interval, port behaviour).

## Key behaviours to be aware of

- **`cd` must use `&&`**, not `|`, before the grep pipeline — grep needs to run in the log directory or it won't find files.
- **Brace expansion** (`{log.{300..1},log}`) requires bash on the remote host. If the remote shell is `sh`, no files will match and results will be empty.
- **plink host key**: `-batch` + `-hostkey <fingerprint>` is the correct pattern. Do not use `-batch` alone (fatal error on uncached keys) and do not remove `-batch` to rely on stdin `y\n` (Windows plink writes prompts directly to the console, not stderr).
- **`.ppk` format**: The key is PuTTY v3 format (Argon2 KDF). `ssh-keygen` cannot convert it. Only `plink`/`puttygen` (from `C:\Program Files\PuTTY\`) can use it directly.
