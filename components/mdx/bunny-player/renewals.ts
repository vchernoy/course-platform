import type { renewalPlan, RenewVideoLinkResult } from "@/lib/video-link";
import type { RenewalRules, Situation, Step, Trigger } from "./renewal-rules";

/** Does what the rules say: waits, asks for a new link (one request at a time) and passes on the answer. */
export function createRenewals({ rules, plan, isPaused, request, onLink, onRefused, onGivenUp, onStillSilent }: {
  rules: RenewalRules;
  plan: ReturnType<typeof renewalPlan>;
  isPaused: () => boolean;
  /** Asks the server for a new link; null when there is no answer. */
  request: () => Promise<RenewVideoLinkResult | null>;
  /** Loads the new link. `play` is what the rules said about resuming (Step in renewal-rules.ts). */
  onLink: (src: string, play: boolean | undefined) => void;
  /** With the server's message. No request follows. */
  onRefused: (message: string) => void;
  /** Too many requests failed. No request follows. */
  onGivenUp: () => void;
  onStillSilent: () => void;
}) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const situation = (): Situation => ({ now: Date.now(), paused: isPaused(), plan });
  const check = (trigger: Trigger) => {
    if (!stopped) follow(rules.next(trigger, situation()));
  };

  function wait(ms: number) {
    clearTimeout(timer);
    timer = setTimeout(() => check("timer"), ms);
  }

  async function renew(play: boolean | undefined) {
    clearTimeout(timer);
    rules.asked();
    const answer = await request();
    if (stopped) {
      rules.abandoned();
    } else if (!answer) {
      if (rules.failed(Date.now())) wait(rules.waitMs(situation()));
      else onGivenUp();
    } else if (!answer.ok) {
      rules.refused();
      onRefused(answer.message);
    } else {
      rules.renewed(answer, Date.now());
      onLink(answer.src, play);
      wait(rules.waitMs(situation()));
    }
  }

  function follow(step: Step) {
    if (step.do === "renew") void renew(step.play);
    else if (step.do === "wait") wait(step.ms);
    else if (step.do === "note") onStillSilent();
  }

  return {
    /** The first look at the link, `pageAgeMs` after the document loaded. */
    start(pageAgeMs: number) {
      const look = () => {
        if (!stopped) follow(rules.start(pageAgeMs, situation()));
      };
      rules.whenAbandoned(look);
      look();
    },
    /** Something happened that may be a reason for a new link. */
    check,
    playerAnswered: rules.playerAnswered,
    /** Nothing is asked or reported from now on, also when an answer is still on its way. */
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
