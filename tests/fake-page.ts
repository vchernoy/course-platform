/** Just enough of a page to test a calculator's controls in Node: elements that keep what they are given, and events. */

export class FakeElement extends EventTarget {
  type = "";
  role = "";
  textContent = "";
  hidden = false;
  disabled = false;
  checked = false;
  readonly style: Record<string, string> = {};
  readonly dataset: Record<string, string> = {};
  private readonly attributes = new Set<string>();
  readonly children: FakeElement[] = [];
  readonly firstElementChild = null;
  parent?: FakeElement;
  onclick?: () => void;

  append(...nodes: (FakeElement | string)[]) {
    for (const node of nodes) {
      if (typeof node === "string") this.textContent += node;
      else this.children.push(node);
    }
  }
  after() {}
  remove() {}
  setAttribute(name: string, value: string) {
    this.attributes.add(name);
    if (name === "role") this.role = value;
  }
  hasAttribute(name: string) {
    return this.attributes.has(name);
  }
  /** Every selector means the calculator's block: the only thing around it that the code asks for. */
  closest() {
    return this.parent ?? null;
  }
  querySelector() {
    return this.children[0] ?? null;
  }
  /** Likewise: the calculators of a block. */
  querySelectorAll() {
    return this.children;
  }
  click() {
    if (this.disabled) return;
    if (this.type === "checkbox") {
      this.checked = !this.checked;
      this.dispatchEvent(new Event("change"));
    }
    this.onclick?.();
    this.dispatchEvent(new Event("click"));
  }
}

export class FakePage {
  private readonly elements: FakeElement[] = [];
  private readonly blocks: FakeElement[] = [];
  /** The global `document`. */
  readonly document = Object.assign(new EventTarget(), {
    createElement: () => {
      const element = new FakeElement();
      this.elements.push(element);
      return element;
    },
    querySelectorAll: (selector: string) => selector === "[data-scenario-id]" ? this.blocks.filter(block => block.dataset.scenarioId) : [],
  });

  /** Puts a block with this ID on the page. */
  block(scenario?: string, calculators = 1): HTMLElement {
    const block = new FakeElement();
    if (scenario) block.dataset.scenarioId = scenario;
    for (let i = 0; i < calculators; i++) {
      const doc = new FakeElement();
      doc.parent = block;
      block.append(doc);
    }
    this.blocks.push(block);
    return block as unknown as HTMLElement;
  }
  checkbox(): FakeElement {
    return this.only(element => element.type === "checkbox");
  }
  button(label: string): FakeElement {
    return this.only(element => element.type === "button" && element.textContent === label);
  }
  /** What the page tells the reader in a status line. */
  status(): string {
    return this.only(element => element.role === "status").textContent;
  }
  private only(is: (element: FakeElement) => boolean): FakeElement {
    const [element, ...more] = this.elements.filter(is);
    if (!element || more.length) throw new Error("Expected one such element");
    return element;
  }
}
