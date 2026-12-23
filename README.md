# Chatwoot Telegram Bot Bridge

将 Chatwoot 会话转发到 Telegram 客服群，客服可在独立话题内回复客户。可选本地垃圾识别服务为客户 Telegram Bot 提供入站过滤。

## 服务组成

| 服务 | 用途 |
|---|---|
| bot | Chatwoot 与客服 Telegram Bot 双向桥接，管理话题、附件和审核 |
| spam-model | 本地运行文本分类模型，输出 legitimate、spam、fraud 分数 |

模型使用 [Horizon-Labs/phishing-scam-detector-base](https://huggingface.co/Horizon-Labs/phishing-scam-detector-base)，许可为 Apache-2.0。模型首次启动下载权重，后续从持久化缓存加载。中文广告识别效果需要用真实样本评估。

## 功能

- 每个会话独立 Telegram Forum Topic
- 文字、图片、文档、视频、语音、贴纸等附件转发
- 会话解决、重开、客户资料和 /canned 预设回复
- SQLite 保存消息与话题映射
- 可选入站文本过滤、管理员审核与人工放行

## 服务器本地打包

需要 Docker、Docker Compose 和可访问 GitHub、Docker Hub、Hugging Face 的网络。GitHub Actions 仅执行测试，镜像在服务器本地构建。

在仓库目录执行，使用当前提交 SHA 作为镜像标签。

```sh
export BOT_IMAGE_SHA=$(git rev-parse HEAD)
docker build -t imrelax/chatwoot-telegram-bot:$BOT_IMAGE_SHA .
docker build -t imrelax/chatwoot-telegram-spam-model:$BOT_IMAGE_SHA ./spam-model
```

两个镜像均保存在当前 Docker 主机。无需推送镜像仓库。

## 部署

复制 `.env.example` 为 `.env`，填写客服 Bot Token、管理员 ID、Chatwoot 地址、账户 ID 和访问令牌。客户 Bot 与客服 Bot 必须使用不同 Token。建议设置 Chatwoot Webhook 签名密钥，并在 Chatwoot Webhook 中启用对应密钥和 message_created、conversation_status_changed 事件。

对于连接到外部 `chatwoot_default` 网络的现有部署，保留原 Compose 的数据卷、网络和话题样式覆盖，使用本仓库 `docker-compose.deploy.yml` 作为覆盖文件。在部署目录的 .env 中设置 `BOT_IMAGE_SHA` 为已构建的完整提交 SHA。

```sh
docker compose -f docker-compose.yml -f docker-compose.deploy.yml up -d --no-build --pull never
docker compose -f docker-compose.yml -f docker-compose.deploy.yml ps
```

其他部署可使用 `docker-compose.yml` 与 `docker-compose.spam.yml` 从源码构建启动，并根据实际环境配置网络。务必持久化 `/app/data` 和模型缓存。

## 启用入站过滤

部署容器后过滤入口默认关闭。只有完成以下配置并切换客户 Bot 的 Telegram Webhook 后，消息才会经过模型。

1. 设置 `TELEGRAM_INGRESS_SECRET` 为随机密钥。
2. 设置 `TELEGRAM_INGRESS_UPSTREAM` 为客户 Bot 的 Chatwoot 原生 Telegram Webhook 完整地址，包含客户 Bot Token。妥善保护该变量。
3. 设置 `SPAM_MODEL_URL` 为模型服务的内网地址。使用上述部署覆盖文件时可填 `http://spam-model:8000`。
4. 设置 `SPAM_FILTER_MODE=observe` 和 `SPAM_THRESHOLD=0.95`，重新创建 bot 容器。
5. 使用 HTTPS 反向代理公开中间件的 `/telegram-ingress`，并通过 Telegram Bot API 的 setWebhook 为客户 Bot 设置该地址和 `secret_token`。密钥须与第一步一致。切换前保存原 Webhook 地址。

观察模式记录高分事件并继续转发。评估误判后，可改为 `SPAM_FILTER_MODE=review`。高分消息将存入 SQLite 并通知管理员，管理员可在客服 Bot 私聊中放行或拒绝。`/spam_pending` 可查看最近 20 条待审核记录。

模型故障或超时会放行消息。非文本更新直接转发。Chatwoot 转发失败时返回 502，Telegram 可重试。模型服务端口无需公开。待审核数据包含原始消息，应限制数据目录访问并安排清理。

Chatwoot 保存 Telegram 渠道配置时可能重新注册原生 Webhook。检查当前地址，必要时重新设置过滤入口。回滚时恢复原 Webhook，并使用旧镜像和原 Compose 配置。

## 开发与测试

```sh
npm ci
npm test
npm run build
```

测试文字、附件、客服回复及人工放行后再启用自动暂存。
