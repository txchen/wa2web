# 部署到 Cloudflare Pages

先按 [README](../README.md#本地开发) 准备资源，在项目根目录运行 `npm run build`。构建会把网页和游戏资源打包到 `dist/`。**发布后，访问者可以获取这些资源。请只部署有权公开的内容。**

## 发布

先在 Cloudflare 创建 Pages 直传项目。将项目名和生产分支换成自己的配置。

```bash
npx wrangler pages deploy dist --project-name my-player --branch main
```

更新时重新构建并发布整个 `dist/`。保留原来的域名，方便玩家继续读取本机存档。
