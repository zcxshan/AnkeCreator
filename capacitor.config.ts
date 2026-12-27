// ============================================================
// Capacitor 移动端打包配置（Android）
//
// - appId: 与 electron-builder 对齐（com.shanshian.ankecreator）
// - Android backgroundColor: 与项目暗色 UI 一致（#1e293b slate-800）
// - webContentsDebuggingEnabled: 仅开发模式开启
// - SplashScreen: 完善 spinner / 资源名 / 缩放
// - StatusBar: 暗色样式 + 暗色背景
// ============================================================

import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.shanshian.ankecreator',
  appName: '安科作者助手',
  webDir: 'dist',
  android: {
    // 与项目暗色 UI 一致（#1e293b slate-800）
    backgroundColor: '#1e293b',
    // 仅开发模式开启（NODE_ENV !== production）
    webContentsDebuggingEnabled: process.env.NODE_ENV !== 'production',
    // 安全策略：允许 http/https 混排（兜底，让边界场景图片可加载）
    allowMixedContent: true,
  },
  plugins: {
    // 原生 HTTP：收集安价/安科/骨碌碌时绕过 WebView 的 CORS 限制
    CapacitorHttp: {
      enabled: true,
    },
    SplashScreen: {
      launchShowDuration: 2000,
      backgroundColor: '#1e293b',
      showSpinner: false,
      androidSplashResourceName: 'splash',
      androidScaleType: 'CENTER_CROP',
    },
    StatusBar: {
      style: 'DARK',
      backgroundColor: '#1e293b',
    },
    Keyboard: {
      // 'none'：不做原生缩放，由前端订阅 keyboardWillShow/Hide 事件后
      // 自行把根容器高度减去键盘高度（App.tsx / EditorPage.tsx）。
      // 这样 Android（windowSoftInputMode=adjustNothing）下编辑区也能避开键盘，
      // 且不会与原生 body padding 补偿叠加造成双倍偏移。
      resize: 'none',
      style: 'DARK',
      resizeOnFullScreen: false,
    },
  },
};

export default config;
