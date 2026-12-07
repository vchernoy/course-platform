import { createRoot } from "react-dom/client";
import { RenewingBunnyPlayer } from "../../components/mdx/RenewingBunnyPlayer";

// A lesson's signed Bunny player, pointed at the fake player. ?ttl= sets the link lifetime;
// ?skew=<seconds> puts the "server" clock that far behind this browser's (a fast client clock).
const q = new URLSearchParams(location.search);
const ttl = Number(q.get("ttl") ?? 3600);
const serverNow = Date.now() - Number(q.get("skew") ?? 0) * 1000;
const expires = Math.floor(serverNow / 1000) + ttl;
const src = `${location.origin}/fake-bunny/embed/111/0f1e2d3c-4b5a-6978-8a9b-acbdcedf0123?token=t1&expires=${expires}`;
createRoot(document.querySelector("#root")!).render(
  <div data-testid="player" style={{ maxWidth: 640 }}>
    <RenewingBunnyPlayer
      src={src}
      expires={expires}
      serverNowMs={serverNow}
      ttlSeconds={ttl}
      title="Lesson 1 recording"
      renew={{ offering: "course-a", lesson: "lesson-1", assetId: "rec-1" }}
    />
  </div>
);
