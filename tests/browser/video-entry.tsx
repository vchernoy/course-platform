import { useState } from "react";
import { createRoot } from "react-dom/client";
import { RenewingBunnyPlayer } from "../../components/mdx/RenewingBunnyPlayer";

// A lesson's signed Bunny player, pointed at the fake player.
//   ?ttl=     link lifetime (s)
//   ?skew=    the "server" clock is that many seconds behind this browser's (a fast client clock)
//   ?age=     the props were signed that many seconds ago (a page restored from the router cache)
//   ?noready  the first link is dead: the fake player never talks player.js
//   ?defer    the player mounts only on "Open lesson", like a client navigation
const q = new URLSearchParams(location.search);
const ttl = Number(q.get("ttl") ?? 3600);

function Lesson() {
  // Signed when the "server" rendered it: now, or `age` seconds ago.
  const [props] = useState(() => {
    const serverNow = Date.now() - Number(q.get("skew") ?? 0) * 1000 - Number(q.get("age") ?? 0) * 1000;
    const expires = Math.floor(serverNow / 1000) + ttl;
    const dead = q.has("noready") ? "&noready=1" : "";
    return { serverNow, expires, src: `${location.origin}/fake-bunny/embed/111/0f1e2d3c-4b5a-6978-8a9b-acbdcedf0123?token=t1&expires=${expires}${dead}` };
  });
  return (
    <div data-testid="player" style={{ maxWidth: 640 }}>
      <RenewingBunnyPlayer
        src={props.src}
        expires={props.expires}
        serverNowMs={props.serverNow}
        ttlSeconds={ttl}
        title="Lesson 1 recording"
        renew={{ offering: "course-a", lesson: "lesson-1", assetId: "rec-1" }}
      />
    </div>
  );
}

function App() {
  const [open, setOpen] = useState(!q.has("defer"));
  return open ? <Lesson /> : <button type="button" onClick={() => setOpen(true)}>Open lesson</button>;
}

createRoot(document.querySelector("#root")!).render(<App />);
