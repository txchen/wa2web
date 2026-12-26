// Outlive the player so skipping never needs to wait for the notice.
export function movieSkipped() {
  if (document.querySelector(".movie-skipped")) return;
  const notice = document.createElement("div");
  notice.className = "notices movie-skipped";
  const message = document.createElement("span");
  message.className = "load-row";
  message.setAttribute("role", "status");
  message.textContent = "浏览器不支持 AV1，已跳过影片";
  notice.append(message);
  document.body.append(notice);
  setTimeout(() => notice.remove(), 2500);
}
