# 参与贡献

感谢你愿意为「安科作者助手」做出贡献！无论是报告问题、提出建议、完善文档还是提交代码，都非常欢迎。

## 开发环境

- Node.js >= 18（推荐 20/22）
- pnpm（项目通过 `packageManager` 字段固定版本）
- Windows 桌面端打包：Windows 环境
- Android 打包：JDK 17+、Android SDK、Gradle

```bash
pnpm install
pnpm dev
```

常用检查命令：

```bash
pnpm typecheck     # TypeScript 类型检查
pnpm test          # 运行单元测试
pnpm build-web     # 构建 Web 渲染层
pnpm build:win     # 构建 Windows 桌面端
pnpm apk:debug     # 构建 Android Debug APK
```

更多构建说明见 [README.md](./README.md) 与 [docs/BUILDING.md](./docs/BUILDING.md)，代码架构与硬约束见 [AGENT.md](./AGENT.md)。

## 提交 Issue

- 使用仓库提供的 Issue 模板，尽量填写完整的复现步骤、软件版本、运行平台和截图/日志。
- 提交前先搜索是否已有相同问题。
- **请勿在公开 Issue 中粘贴 NGA Cookie、UID/CID、账号信息、个人作品数据或本地图片路径。**

## 提交 Pull Request

1. 从 `main` 创建功能分支，例如 `feat/xxx`、`fix/xxx`、`docs/xxx`。
2. 保持改动聚焦，一个 PR 尽量只解决一个问题。
3. 提交前在本地运行：

   ```bash
   pnpm typecheck
   pnpm test
   pnpm build-web
   ```

4. 涉及界面变更时，请在 PR 描述中附上截图或录屏；涉及 Android 端时请说明测试设备/模拟器。
5. 确认没有提交以下内容：
   - `data/`、`release/`、`dist/`、`android/app/build/` 等运行/构建产物
   - Cookie、密钥、keystore、`.env` 等敏感信息
   - 未经授权的图片、字体、音效或用户作品数据
6. 不要修改用户预设模板或破坏既有数据格式；如确需调整数据结构，请在 PR 中说明迁移/兼容方案。

## 提交信息

推荐使用清晰的前缀，例如：

- `feat: 新增功能`
- `fix: 修复问题`
- `docs: 文档更新`
- `refactor: 重构`
- `test: 测试相关`
- `chore: 构建/配置/杂项`

## 行为准则

参与本项目即表示同意遵守 [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md)。

## 安全问题

如发现安全漏洞，请不要公开提交 Issue，按照 [SECURITY.md](./SECURITY.md) 的方式私下报告。
