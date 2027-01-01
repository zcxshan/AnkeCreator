# 本地打包与验证指南（Windows + Android）

本文档面向需要从源代码本地打包安装包 / APK、或运行质量验证的开发者。日常开发直接使用 `pnpm dev`。

> 仓库使用 **pnpm**（`packageManager` 已锁定版本），请优先使用 `pnpm` 命令；不要提交 `node_modules`、`data/`、`release/`、签名 keystore 等本地产物。
> 版本号保持手动维护：升级版本时同时修改 `package.json` 与 `android/app/build.gradle` 的 `versionName` / `versionCode`，打包脚本不会自动修改版本号。

## 目录

- [环境要求](#环境要求)
- [质量检查与冒烟](#质量检查与冒烟)
- [Windows 打包](#windows-打包)
- [Android 打包](#android-打包)
- [签名密钥管理](#签名密钥管理)
- [常见问题](#常见问题)
- [命令清单](#命令清单)

---

## 环境要求

### 基础

- **Node.js** >= 18（CI 使用 Node 22）
- **pnpm** >= 9（仓库 `packageManager` 字段锁定版本）
- **Git**

### Windows 打包

- Windows 10/11
- 约 2GB 可用磁盘空间（构建产物与依赖）
- `electron-builder` 已作为 devDependency 安装

### Android 打包

- **JDK 17**（推荐 Adoptium Temurin）
- **Android Studio** 或 Android SDK（compileSdk 34 / minSdk 22 / targetSdk 34）
- **Gradle**（Android Studio 自带；命令行需在 PATH 中可用，或直接用 Android Studio 构建）
- 约 5GB 可用磁盘空间（首次会下载 Gradle 依赖）

环境变量示例：

```
JAVA_HOME=C:\Program Files\Eclipse Adoptium\jdk-17.0.x.x-hotspot\
ANDROID_HOME=%LOCALAPPDATA%\Android\Sdk
```

---

## 质量检查与冒烟

```bash
pnpm install
pnpm typecheck       # 渲染层 + 主进程 TypeScript 检查
pnpm lint            # ESLint 渐进式门禁（0 error 通过，既有 warning 逐步清理）
pnpm test            # Vitest 全量单元/集成测试
pnpm build-web       # 渲染层 + Electron 主进程/preload 构建
pnpm smoke:electron  # 本地 Electron UI 冒烟（需先 build-web）
```

### 关于 lint / format

- ESLint 使用 flat config：`eslint.config.mjs`；Prettier 配置：`.prettierrc.json` + `.prettierignore`。
- 当前采用渐进式策略：CI 只强制 `pnpm lint`（0 error），不强制全库一次性 `prettier --write`，避免产生与功能无关的巨大 diff。
- 建议只对本次修改的文件执行：`pnpm exec prettier --write <文件...>`，或修复可自动修复项：`pnpm lint:fix`。
- 若本机 pnpm 报 `ERR_PNPM_UNEXPECTED_STORE`，使用项目内 store：`pnpm install --store-dir .pnpm-store`。

### Electron 本地冒烟

```bash
pnpm build-web
pnpm smoke:electron
```

脚本 `scripts/smoke-electron.mjs` 会把 `dist/`、`dist-electron/`、`package.json`、`icon.png` 复制到系统临时目录并启动 Electron，使用独立临时数据目录，不会读写项目里的 `data/`。脚本通过 CDP 验证：

1. 应用启动并渲染首页；
2. 通过「新建安科」创建测试作品并进入编辑页；
3. 点击「阅读模式」进入阅读页；
4. 页面无 ErrorBoundary 崩溃、无未捕获异常和 console error。

脚本仅用于本地验证，默认不接入 CI。

---

## Windows 打包

### 打包

```bash
pnpm install
pnpm build:win
```

`build:win` 会执行 `pnpm compile`（typecheck + vite build）后直接调用一次 `electron-builder --win --x64 --publish never`，不会重复打包。

需要重新生成图标时可使用：

```bash
pnpm build:full   # build:icons -> compile -> electron-builder -> 清理图标缓存
```

### 产物位置

```
release/
└── 安科作者助手-5.0.0-x64.exe
```

> 文件名遵循 `electron-builder` 的 `artifactName`（`${productName}-${version}-${arch}.${ext}`）；便携版解包目录位于 `release/win-unpacked/`。

### 数据目录

- 打包模式默认：`<安装路径>/data/`（无写权限时回退 `%APPDATA%/com.shanshian.ankecreator/data`）
- 开发模式（`pnpm dev`）：项目根目录 `data/`
- 作品按 `data/stories/<storyId>/` 目录保存，兼容旧 bundle 单文件；节正文侧车在 `data/sections/<sectionId>.json`
- 快照：`data/snapshots/<YYYY-MM-DD>/`，每日启动自动备份作品与节数据，仅保留最近 4 份
- 可在应用内「设置 → 数据目录与备份」迁移数据目录与手动管理快照

### 卸载行为

- NSIS 安装包卸载时询问是否删除个人数据，默认不直接静默清理；
- 选择删除时会清理安装目录下的 `data/`，并兜底清理历史 `%APPDATA%` 数据目录；
- 选择保留时下次重装可恢复数据。

### 验证清单

1. 启动应用，首页无白屏；
2. 创建作品并进入编辑页，输入/切换节/保存正常；
3. 打开阅读页、设置、资源库、发现安科等入口无报错；
4. 图片上传、NGA 抓取等网络相关功能按需单独验证；
5. 可先运行 `pnpm smoke:electron` 做基础回归。

---

## Android 打包

### 首次准备

```bash
pnpm install
pnpm keystore:gen   # 首次发布前生成 android/app/anke-release.jks 与 android/keystore.properties（不入仓）
```

### 同步与构建

```bash
pnpm cap:sync                  # build-web + 同步图标 + cap sync
pnpm cap:open:android          # 打开 Android Studio（推荐用于首次配置/调试）
pnpm cap:build:apk             # Debug APK：cap:sync + gradle -p android assembleDebug --no-daemon
pnpm cap:build:apk:release     # Release APK：cap:sync + gradle -p android assembleRelease --no-daemon
```

### 产物位置

`android/app/build.gradle` 会把 APK 重命名为 `AnkeCreator-<versionName>-<buildType>.apk`：

```
android/app/build/outputs/apk/
├── debug/AnkeCreator-5.0.0-debug.apk
└── release/AnkeCreator-5.0.0-release.apk
```

### 版本与包名核对

- 应用包名 / namespace：`com.ankecreator.app`
- `versionName` 与 `package.json` 的 `version` 保持一致（当前 5.0.0）
- `versionCode` 需随发布手动递增（当前 500）
- 版本号不会由脚本自动修改

### 数据与卸载

- 数据存储在 WebView 私有目录（IndexedDB/localStorage），卸载即清空；
- `android:allowBackup="false"` 已禁用云备份，避免卸载重装后恢复旧数据；
- 应用内可通过设置清理本地数据（以实际可用范围为准）。

### Android 回归清单

本轮按计划只整理清单，不执行模拟器回归；后续回归请使用 [ANDROID_REGRESSION_CHECKLIST.md](./ANDROID_REGRESSION_CHECKLIST.md)。

---

## 签名密钥管理

| 文件     | 路径                           | 入仓      |
| -------- | ------------------------------ | --------- |
| keystore | `android/app/anke-release.jks` | ❌ 不入仓 |
| 密码配置 | `android/keystore.properties`  | ❌ 不入仓 |

- keystore 丢失会导致已安装用户无法升级，必须妥善备份；
- 团队成员本地各自生成 keystore 即可，不要提交或共享私钥；
- 重新生成会使用新签名，已有安装包无法覆盖升级。

---

## 常见问题

### Q: `pnpm install` 报 ERR_PNPM_UNEXPECTED_STORE？

A: 使用项目内 store：`pnpm install --store-dir .pnpm-store`。

### Q: `cap:build:apk:release` 提示找不到 keystore？

A: 先运行 `pnpm keystore:gen` 生成签名配置。

### Q: `cap sync` 失败？

A: 先运行 `pnpm build-web` 确认前端构建通过，再运行 `pnpm cap:sync`。

### Q: Android 第一次打包很慢？

A: 首次需要下载 Gradle/AGP/依赖，后续会使用缓存。

### Q: Windows 安装包提示未知发布者？

A: 项目当前未做代码签名，系统 SmartScreen 提示属于正常现象；正式发布前可配置代码签名证书。

### Q: 改版本号要改哪些地方？

A: 同步修改 `package.json` 的 `version`、`android/app/build.gradle` 的 `versionName` 与 `versionCode`（递增），然后重新打包；不要把版本号修改混入无关提交。

---

## 命令清单

| 命令                          | 用途                                     |
| ----------------------------- | ---------------------------------------- |
| `pnpm dev`                    | 开发模式（Vite + Electron HMR）          |
| `pnpm typecheck`              | TypeScript 类型检查（渲染层 + 主进程）   |
| `pnpm lint` / `pnpm lint:fix` | ESLint 检查 / 自动修复可修复项           |
| `pnpm format`                 | Prettier 格式化（建议仅对改动文件执行）  |
| `pnpm test`                   | Vitest 全量测试                          |
| `pnpm build-web`              | 构建渲染层与 Electron 主进程/preload     |
| `pnpm smoke:electron`         | 本地 Electron UI 冒烟（需先 build-web）  |
| `pnpm compile`                | typecheck + vite build                   |
| `pnpm build`                  | compile + electron-builder（当前平台）   |
| `pnpm build:win`              | Windows x64 NSIS 安装包                  |
| `pnpm build:full`             | 生成图标 + compile + 打包 + 清理图标缓存 |
| `pnpm build:icons`            | 从 PNG 生成 Windows 图标                 |
| `pnpm sync:icons`             | 同步 Android 图标资源                    |
| `pnpm cap:sync`               | build-web + 同步图标 + cap sync          |
| `pnpm cap:open:android`       | 打开 Android Studio                      |
| `pnpm cap:build:apk`          | Android Debug APK                        |
| `pnpm cap:build:apk:release`  | Android Release APK（需要 keystore）     |
| `pnpm keystore:gen`           | 生成 Android release keystore            |
