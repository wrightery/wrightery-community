// Only single public posts. Never forward tracking parameters or an arbitrary host to a provider.
export function videoLink(value: unknown) {
  if (typeof value !== "string" || value.length > 2000) return;
  const u = URL.parse(value.trim());
  if (!u || !["http:", "https:"].includes(u.protocol) || u.username || u.password || u.port) return;
  const host = u.hostname.replace(/^(www|m)\./, "");
  const path = u.pathname;
  if (host === "instagram.com") {
    const m = /^\/(reel|reels|p|tv)\/([\w-]{5,64})\/?$/.exec(path);
    if (m) return { entityType: "Instagram", url: `https://www.instagram.com/${m[1] === "reels" ? "reel" : m[1]}/${m[2]}/` };
  }
  if (host === "tiktok.com" && /^\/(?:@[\w.-]{1,64}\/video\/\d{8,24}|t\/[\w-]{5,64})\/?$/.test(path))
    return { entityType: "TikTok", url: "https://www.tiktok.com" + path };
  if (["vm.tiktok.com","vt.tiktok.com"].includes(u.hostname) && /^\/[\w-]{5,64}\/?$/.test(path))
    return { entityType: "TikTok", url: "https://" + u.hostname + path };
  const id = host === "youtu.be" ? /^\/([\w-]{11})\/?$/.exec(path)?.[1]
    : ["youtube.com","music.youtube.com"].includes(host)
      ? path === "/watch" ? u.searchParams.get("v") : /^\/(?:shorts|embed|live)\/([\w-]{11})\/?$/.exec(path)?.[1]
      : undefined;
  if (id && /^[\w-]{11}$/.test(id)) return { entityType: "YouTube", url: "https://www.youtube.com/watch?v=" + id };
}
