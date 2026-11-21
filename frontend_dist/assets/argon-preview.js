const panel = document.getElementById("argon-preview");
const close = document.getElementById("argon-preview-close");
const local = document.getElementById("argon-preview-local");
const gallery = document.getElementById("argon-preview-gallery");
const workspace = document.getElementById("argon-preview-workspace");
const site = document.getElementById("argon-preview-site");
const player = document.getElementById("argon-preview-player");
const status = document.getElementById("argon-preview-status");
const files = document.getElementById("argon-preview-files");
const refresh = document.getElementById("argon-preview-refresh");
const galleryLink = site.querySelector("a");
const videoExtension = /\.(mp4|webm|ogv)$/i;
let lastFocus;

function showPanel() {
  if (!panel.hidden) return;
  lastFocus = document.activeElement;
  panel.hidden = false;
  document.querySelector("[data-argon-preview-trigger]")?.setAttribute("aria-expanded", "true");
  document.body.classList.add("argon-preview-open");
  close.focus();
}

function closePanel() {
  document.body.classList.remove("argon-preview-open");
  const toggle = document.querySelector("[data-argon-preview-trigger]");
  toggle?.setAttribute("aria-expanded", "false");
  panel.hidden = true;
  player.querySelector("video")?.pause();
  site.querySelector("iframe")?.remove();
  (lastFocus?.isConnected ? lastFocus : toggle)?.focus();
}

function selectTab(showGallery) {
  workspace.hidden = showGallery;
  site.hidden = !showGallery;
  local.setAttribute("aria-pressed", String(!showGallery));
  gallery.setAttribute("aria-pressed", String(showGallery));
  if (showGallery) {
    player.querySelector("video")?.pause();
    if (site.querySelector("iframe")) return;
    const frame = document.createElement("iframe");
    frame.title = "Galleria degli stili di Lemo-Opuscar";
    frame.referrerPolicy = "no-referrer";
    frame.setAttribute("sandbox", "allow-scripts");
    frame.allow = "fullscreen";
    frame.src = galleryLink.href;
    site.append(frame);
  } else {
    site.querySelector("iframe")?.remove();
  }
}

function playFile(path) {
  showPanel();
  selectTab(false);
  const isVideo = videoExtension.test(path);
  const media = document.createElement(isVideo ? "video" : "img");
  const caption = document.createElement("p");
  caption.textContent = path;
  if (isVideo) {
    media.controls = true;
    media.preload = "metadata";
    media.playsInline = true;
    media.setAttribute("aria-label", path);
  } else {
    media.alt = path;
  }
  media.addEventListener("error", () => {
    caption.textContent = "Impossibile aprire l’anteprima. Verifica il percorso e il formato del file.";
  });
  media.src = "/preview?" + new URLSearchParams({path});
  player.replaceChildren(media, caption);
}

async function listVideos() {
  refresh.disabled = true;
  status.textContent = "Cerco i video nel workspace…";
  try {
    const response = await fetch("/previews");
    if (!response.ok) throw new Error("Video list unavailable");
    const {videos} = await response.json();
    const items = videos.map(path => {
      const item = document.createElement("li");
      const button = document.createElement("button");
      const folder = document.createElement("small");
      button.type = "button";
      const separator = path.lastIndexOf("/");
      button.textContent = path.slice(separator + 1);
      if (separator >= 0) {
        folder.textContent = path.slice(0, separator);
        button.append(folder);
      }
      button.addEventListener("click", () => playFile(path));
      item.append(button);
      return item;
    });
    files.replaceChildren(...items);
    status.textContent = videos.length ? "" : "Qui appariranno i video esportati nel workspace.";
  } catch {
    status.textContent = "Non riesco a leggere i video. Riprova con Aggiorna.";
  } finally {
    refresh.disabled = false;
  }
}

document.addEventListener("click", event => {
  if (!(event.target instanceof Element) || !event.target.closest("[data-argon-preview-trigger]")) return;
  if (!panel.hidden) {
    closePanel();
    return;
  }
  showPanel();
  selectTab(false);
  listVideos();
});
close.addEventListener("click", closePanel);
local.addEventListener("click", () => {
  selectTab(false);
  listVideos();
});
gallery.addEventListener("click", () => selectTab(true));
refresh.addEventListener("click", listVideos);
panel.addEventListener("keydown", event => {
  if (event.key === "Escape") closePanel();
});
document.addEventListener("argon:preview-file", event => {
  playFile(event.detail);
  if (!files.childElementCount && !refresh.disabled) listVideos();
});
