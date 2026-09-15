# 公网 HTTPS 入口

1. 将 `fenghou.conf.template` 复制到 Nginx 配置目录，替换域名和证书路径。
2. DNS 将 API 域名解析到服务器；使用可信 CA 证书（例如 Let's Encrypt）。
3. 服务端仅监听或映射到 `127.0.0.1:8080`，防火墙只开放 80/443；PostgreSQL、Redis、8791 均不得暴露公网。
4. 复制 `deploy/production.env.example` 并生成三份不同的随机密钥，文件权限设为 `0600`。
5. 先运行 `nginx -t`，再平滑加载配置。微信公众平台的 request 合法域名填写最终 HTTPS API 域名。

SSE 已在模板中关闭代理缓冲，并设置 960 秒读取超时，覆盖服务端默认 900 秒流生命周期。生产环境不要使用 IP 地址或自签名证书作为小程序合法域名。
