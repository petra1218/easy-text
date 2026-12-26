// Settings → About: what this is, which version, where to find more.

import { h } from "../../dom";
import { LOGO_DARK, LOGO_LIGHT } from "../../logo";
import { isDesktop, platform } from "../../platform";
import { env } from "../../store";
import { actionRow } from "../controls";

const GITHUB_URL = "https://github.com/petra1218/easy-text";
const GITCODE_URL = "https://gitcode.com/petra1218/easy-text";
const RELEASES_FALLBACK = `${GITCODE_URL}/releases`;

/**
 * Check → (Windows desktop) download+silent install in-app;
 * otherwise open the release page in the browser.
 */
function updateRow(): HTMLElement {
  let releaseUrl = RELEASES_FALLBACK;
  let canInstall = false;
  let state: "idle" | "checking" | "newer" | "downloading" = "idle";
  const row = actionRow("更新", `当前版本 v${env.version}`, "检查", () => void run());
  const sub = row.querySelector("small")!;
  const btn = row.querySelector("button")!;

  const setBusy = (label: string) => {
    btn.textContent = label;
    btn.disabled = true;
    btn.classList.remove("primary");
  };
  const setIdle = () => {
    state = "idle";
    btn.textContent = "检查";
    btn.disabled = false;
    btn.classList.remove("primary");
  };

  platform.onUpdateProgress(({ received, total }) => {
    if (state !== "downloading") return;
    if (total > 0) {
      const pct = Math.min(100, Math.round((received / total) * 100));
      sub.textContent = `下载中 ${pct}%`;
      btn.textContent = `${pct}%`;
    } else if (received > 0) {
      const mb = (received / (1024 * 1024)).toFixed(1);
      sub.textContent = `下载中 ${mb} MB`;
    }
  });

  const run = async () => {
    if (state === "checking" || state === "downloading") return;

    if (state === "newer") {
      if (canInstall) {
        state = "downloading";
        setBusy("下载中…");
        sub.textContent = "正在下载安装包…";
        try {
          await platform.applyUpdate();
          sub.textContent = "正在安装，即将退出…";
          setBusy("安装中…");
        } catch (err) {
          console.error("[oxide] apply update failed", err);
          sub.textContent = "下载或安装失败 —— 可打开网页手动下载";
          canInstall = false;
          state = "newer";
          btn.textContent = "打开网页";
          btn.disabled = false;
          btn.classList.add("primary");
        }
        return;
      }
      platform.openExternal(releaseUrl);
      return;
    }

    state = "checking";
    setBusy("检查中…");
    try {
      const result = await platform.checkUpdate(env.version);
      if (result.status === "available") {
        state = "newer";
        releaseUrl = result.releaseUrl || RELEASES_FALLBACK;
        canInstall = isDesktop && result.canInstall;
        const tag = result.latest || "";
        sub.textContent = `有新版本 v${tag.replace(/^v/i, "")}（当前 v${env.version}）`;
        btn.textContent = canInstall ? "下载安装" : "下载";
        btn.disabled = false;
        btn.classList.add("primary");
        return;
      }
      if (result.status === "upToDate") {
        sub.textContent = `v${env.version} 已是最新版本`;
      } else {
        sub.textContent = "无法连接更新源 —— 请稍后重试";
        if (result.releaseUrl) releaseUrl = result.releaseUrl;
      }
    } catch (err) {
      console.error("[oxide] update check failed", err);
      sub.textContent = "无法连接更新源 —— 请稍后重试";
    }
    setIdle();
  };

  return row;
}

export function aboutRows(): HTMLElement[] {
  const hero = h("div", "info-hero");
  const mark = h("div", "info-mark");
  for (const [src, cls] of [
    [LOGO_LIGHT, "logo-light"],
    [LOGO_DARK, "logo-dark"],
  ] as const) {
    const img = document.createElement("img");
    img.src = src;
    img.alt = "EText 标志";
    img.className = cls;
    img.draggable = false;
    mark.appendChild(img);
  }
  hero.appendChild(mark);
  hero.appendChild(h("div", "info-logo", "EText"));
  hero.appendChild(h("div", "info-version", `v${env.version} · 开源`));
  hero.appendChild(
    h(
      "div",
      "info-desc",
      "一款悬浮、键盘优先的便签，收集 AI 工作中零散的内容。双击即可从任意处捕获文本、暂存提示词、批量复制为列表。"
    )
  );

  const linkRow = (title: string, sub: string, url: string) =>
    actionRow(title, sub, "打开", () => platform.openExternal(url));

  return [
    hero,
    updateRow(),
    h("div", "set-group", "链接"),
    linkRow("GitHub", "源代码、问题反馈与版本发布", GITHUB_URL),
    linkRow("GitCode", "国内镜像仓库与版本发布", GITCODE_URL),
    h(
      "div",
      "set-note",
      "基于 Rust + Tauri 构建。所有数据仅保存在本机，无账号、无同步、无遥测。"
    ),
  ];
}
