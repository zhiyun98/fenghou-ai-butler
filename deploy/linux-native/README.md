# Linux native deployment

This profile runs the packaged server JAR as an unprivileged systemd service.
It is intended for small hosts where PostgreSQL and a Redis-compatible service
are installed directly instead of running the full Docker Compose stack.

Server layout:

- application: `/opt/fenghou/server.jar`
- environment: `/etc/fenghou/fenghou.env` (mode `0600`, never commit it)
- unit: `/etc/systemd/system/fenghou.service`
- HTTP port: `8080`

Required environment variables are documented in
`server/src/main/resources/application.yml`. Generate unique database and JWT
secrets for every environment.

Useful checks:

```bash
systemctl status fenghou
journalctl -u fenghou -f
curl http://127.0.0.1:8080/actuator/health
```
