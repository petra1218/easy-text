// Small progressive enhancements for the landing page. Everything works
// without this file; it only personalizes the download buttons and shows
// the latest release.

(function () {
  var REPO = "petra1218/easy-text";
  var RELEASES = "https://github.com/" + REPO + "/releases/latest";

  function detectOs() {
    var ua = navigator.userAgent || "";
    var platform = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || "";
    if (/android|iphone|ipad|ipod/i.test(ua)) return "mobile";
    if (/mac/i.test(platform) || /Mac OS X/.test(ua)) return "macos";
    if (/win/i.test(platform) || /Windows/.test(ua)) return "windows";
    if (/linux/i.test(platform) || /Linux/.test(ua)) return "linux";
    return "";
  }

  var NAMES = { macos: "macOS", windows: "Windows", linux: "Linux" };
  // which release asset fits each OS best
  var PATTERNS = {
    macos: /\.dmg$/i,
    windows: /setup\.exe$|\.exe$/i,
    linux: /\.AppImage$/i,
  };

  var os = detectOs();
  var label = document.getElementById("download-label");
  if (label && NAMES[os]) label.textContent = "Download for " + NAMES[os];
  if (os === "mobile") {
    // no mobile build: point at the browser version instead
    var dl = document.getElementById("download");
    if (dl && label) {
      dl.href = "app/";
      label.textContent = "Open in your browser";
    }
  }

  function setLinks(url) {
    ["download", "download-2"].forEach(function (id) {
      var el = document.getElementById(id);
      if (el && os !== "mobile") el.href = url;
    });
  }

  fetch("https://api.github.com/repos/" + REPO + "/releases/latest", {
    headers: { Accept: "application/vnd.github+json" },
  })
    .then(function (res) {
      return res.ok ? res.json() : null;
    })
    .then(function (release) {
      if (!release || !release.tag_name) return;
      var text = document.getElementById("release-text");
      if (text) text.textContent = "Oxide " + release.tag_name + " is out — see what's new";
      var tag = document.getElementById("release-tag");
      if (tag && release.html_url) tag.href = release.html_url;
      var pattern = PATTERNS[os];
      var asset =
        pattern &&
        (release.assets || []).find(function (a) {
          return pattern.test(a.name);
        });
      setLinks(asset ? asset.browser_download_url : RELEASES);
    })
    .catch(function () {});
})();
