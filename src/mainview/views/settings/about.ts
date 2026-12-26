// Settings → About: what this is, which version, where to find more.

import { h } from "../../dom";
import { LOGO_DARK, LOGO_LIGHT } from "../../logo";
import { platform } from "../../platform";
import { env } from "../../store";
import { isNewerVersion } from "../../version";
import { actionRow } from "../controls";

const GITHUB_URL = "https://github.com/petra1218/easy-text";
const GITCODE_URL = "https://gitcode.com/petra1218/easy-text";
const GITCODE_RELEASES_URL = `${GITCODE_URL}/releases`;
const GITHUB_LATEST_API = "https://api.github.com/repos/petra1218/easy-text/releases/latest";
const GITCODE_LATEST_API = "https://gitcode.com/api/v5/repos/petra1218/easy-text/releases/latest";

interface ReleaseAsset {
  name?: string;
  type?: string;
  browser_download_url?: string;
}

interface LatestRelease {
  tag_name?: string;
  html_url?: string;
  assets?: ReleaseAsset[];
}

/** Prefer the Windows setup.exe attachment when the host lists one. */
function setupDownloadUrl(release: LatestRelease): string | null {
  for (const asset of release.assets ?? []) {
    const name = asset.name ?? "";
    const url = asset.browser_download_url;
    if (!url) continue;
    // GitCode marks installers as type "attach"; GitHub omits that field.
    if (asset.type && asset.type !== "attach") continue;
    if (/^EText_.*setup\.exe$/i.test(name)) return url;
  }
  return null;
}

async function fetchLatest(url: string, headers?: HeadersInit): Promise<LatestRelease> {
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as LatestRelease;
}

/**
 * "Check for updates": GitCode first (domestic mirror), GitHub as fallback.
 * Only when clicked — EText never phones home on its own.
 */
function updateRow(): HTMLElement {
  let latestUrl = GITCODE_RELEASES_URL;
  let state: "idle" | "checking" | "newer" = "idle";
  const row = actionRow("更新", `当前版本 v${env.version}`, "检查", () => void check());
  const sub = row.querySelector("small")!;
  const btn = row.querySelector("button")!;
  const check = async () => {
    if (state === "checking") return;
    if (state === "newer") {
      platform.openExternal(latestUrl);
      return;
    }
    state = "checking";
    btn.textContent = "检查中…";
    try {
      let release: LatestRelease;
      try {
        release = await fetchLatest(GITCODE_LATEST_API);
      } catch (primary) {
        console.error("[oxide] GitCode update check failed, trying GitHub", primary);
        release = await fetchLatest(GITHUB_LATEST_API, {
          Accept: "application/vnd.github+json",
        });
      }
      const tag = release.tag_name ?? "";
      if (isNewerVersion(tag, env.version)) {
        state = "newer";
        latestUrl =
          setupDownloadUrl(release) || release.html_url || GITCODE_RELEASES_URL;
        sub.textContent = `有新版本 ${tag}（当前 v${env.version}）`;
        btn.textContent = "下载";
        btn.classList.add("primary");
        return;
      }
      sub.textContent = `v${env.version} 已是最新版本`;
    } catch (err) {
      console.error("[oxide] update check failed", err);
      sub.textContent = "无法连接更新源 —— 请稍后重试";
    }
    state = "idle";
    btn.textContent = "检查";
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
