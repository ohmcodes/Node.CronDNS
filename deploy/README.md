# Deploy extras

The canonical `Dockerfile` and `docker-compose.yaml` live in the **repo root**, because Docker tooling looks for them there. This folder holds optional extras.

| File | What it is |
|---|---|
| `nginx.conf.example` | nginx site: HTTP to HTTPS redirect, TLS, HSTS, WebSocket upgrade for `/ws` |
| `caddy/Caddyfile.example` | Caddy site: automatic Let's Encrypt TLS and reverse proxy (WebSockets work with no extra config) |

## Putting CronDNS behind HTTPS

CronDNS listens on plain HTTP on port 8080 and is published on every interface. For anything reachable from outside your LAN, put a TLS reverse proxy in front of it.

1. Pick nginx or Caddy and copy the example:

   ```bash
   # bash
   sudo cp deploy/nginx.conf.example /etc/nginx/sites-available/crondns.conf
   sudo ln -s /etc/nginx/sites-available/crondns.conf /etc/nginx/sites-enabled/
   sudo nginx -t && sudo systemctl reload nginx
   ```

   ```bash
   # Caddy
   sudo cp deploy/caddy/Caddyfile.example /etc/caddy/Caddyfile
   sudo systemctl reload caddy
   ```

2. Replace `crondns.example.com` with your hostname. For nginx, also point the certificate paths at your certificates (for example from certbot).
3. In `.env` set:

   ```dotenv
   COOKIE_SECURE=true
   TRUST_PROXY=true
   ```

4. Restart CronDNS: `docker compose up -d`.
5. Firewall port 8080 so only the proxy can reach it:

   ```bash
   # Linux (ufw)
   sudo ufw deny 8080/tcp
   sudo ufw allow 443/tcp
   ```

   ```powershell
   # Windows (PowerShell, admin)
   New-NetFirewallRule -DisplayName "Block CronDNS 8080" -Direction Inbound -LocalPort 8080 -Protocol TCP -Action Block
   ```

   Note: Docker publishes ports through its own iptables rules, which can bypass `ufw`. If the proxy runs on the same host, the simplest fix is to put the proxy in the same compose network and remove the `ports:` entry from `docker-compose.yaml`.

## Why `COOKIE_SECURE` and `TRUST_PROXY` matter

- `COOKIE_SECURE=true` makes the browser send the session cookie over HTTPS only. Leave it `false` when you browse to `http://<host>:8080` directly, or login will silently fail.
- `TRUST_PROXY=true` makes the app read the real client IP from `X-Forwarded-For`. Without it, every request looks like it comes from the proxy, so the login rate limit would lock out everyone at once.
