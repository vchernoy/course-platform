import { describe, expect, it } from "vitest";
import { oneAtATime } from "../lib/one-at-a-time";

/** A server that answers when the test says so. */
function slowServer() {
  const requests: { question: string; answer: (a: string) => void; fail: () => void }[] = [];
  const ask = oneAtATime((question: string) => new Promise<string>((answer, reject) => requests.push({ question, answer, fail: () => reject(new Error("offline")) })));
  const heard: (string | null)[] = [];
  return { requests, heard, ask: (q: string) => ask(q, (a) => heard.push(a)), sent: () => requests.map((r) => r.question) };
}
const settle = () => new Promise((resolve) => setTimeout(resolve));

describe("one request at a time", () => {
  it("waits for the answer, then sends only the newest question", async () => {
    const { requests, heard, ask, sent } = slowServer();
    for (const q of ["a", "ab", "abc"]) ask(q);
    await settle();
    expect(sent()).toEqual(["a"]);
    requests[0]!.answer("A");
    await settle();
    // The first answer came after newer questions: nobody hears it.
    expect([sent(), heard]).toEqual([["a", "abc"], []]);
    requests[1]!.answer("ABC");
    await settle();
    expect([sent(), heard]).toEqual([["a", "abc"], ["ABC"]]);
    ask("d");
    expect(sent()).toEqual(["a", "abc", "d"]);
  });

  it("drops the answer to a question that was called off, and never sends one still waiting", async () => {
    const { requests, heard, ask, sent } = slowServer();
    const callOffA = ask("a");
    const callOffB = ask("b");
    callOffA();
    callOffB();
    requests[0]!.answer("A");
    await settle();
    expect([sent(), heard]).toEqual([["a"], []]);
    // Calling off an old question doesn't touch a newer one.
    ask("c");
    callOffB();
    requests[1]!.answer("C");
    await settle();
    expect(heard).toEqual(["C"]);
  });

  it("answers null when a request fails, and goes on", async () => {
    const { requests, heard, ask } = slowServer();
    ask("a");
    requests[0]!.fail();
    await settle();
    ask("b");
    requests[1]!.answer("B");
    await settle();
    expect(heard).toEqual([null, "B"]);
  });
});
