import "@testing-library/jest-dom/vitest";
import { beforeEach } from "vitest";
import { Menu, Modal, Notice, Setting } from "obsidian";
import SortableMock from "./mocks/sortablejs";

// Inject mock before any Svelte component loads. `sortable.ts` reads this off
// `window`; under jsdom that is the same object, but keep the two sides named
// alike so the seam is greppable.
(window as any).__TEST_SORTABLE__ = SortableMock;

// Obsidian extends HTMLElement with helpers — stub them for jsdom
if (!HTMLElement.prototype.setCssProps) {
  HTMLElement.prototype.setCssProps = function (props: Record<string, string>) {
    for (const [key, value] of Object.entries(props)) {
      this.style.setProperty(key, value);
    }
  };
}
if (!HTMLElement.prototype.empty) {
  HTMLElement.prototype.empty = function () {
    while (this.firstChild) this.removeChild(this.firstChild);
  };
}
if (!HTMLElement.prototype.setText) {
  HTMLElement.prototype.setText = function (text: string | DocumentFragment) {
    this.textContent = String(text);
  };
}
if (!HTMLElement.prototype.addClass) {
  HTMLElement.prototype.addClass = function (...classes: string[]) {
    this.classList.add(...classes);
  };
}
if (!(globalThis as any).createFragment) {
  (globalThis as any).createFragment = (callback?: (el: DocumentFragment) => void) => {
    const fragment = document.createDocumentFragment();
    callback?.(fragment);
    return fragment;
  };
}
// Obsidian's global for the focused window's document. jsdom has a single
// window, so it is the same object as `document`.
if (!("activeDocument" in globalThis)) {
  Object.defineProperty(globalThis, "activeDocument", { get: () => document, configurable: true });
}
// On Node, as in Obsidian, so DocumentFragments get them too.
if (!(Node.prototype as any).createEl) {
  (Node.prototype as any).createEl = function (
    tag: string,
    options?: { cls?: string; text?: string; attr?: Record<string, string | number> }
  ) {
    const el = document.createElement(tag);
    if (options?.cls) el.className = options.cls;
    if (options?.text !== undefined) el.textContent = options.text;
    if (options?.attr) {
      for (const [key, value] of Object.entries(options.attr)) {
        el.setAttribute(key, String(value));
      }
    }
    this.appendChild(el);
    return el;
  };
}
for (const [name, tag] of [["createDiv", "div"], ["createSpan", "span"]] as const) {
  if (!(Node.prototype as any)[name]) {
    (Node.prototype as any)[name] = function (this: any, options?: unknown) {
      return this.createEl(tag, options);
    };
  }
}

// Obsidian's global createEl/createDiv/createSpan make a detached element.
for (const [name, tag] of [["createEl", null], ["createDiv", "div"], ["createSpan", "span"]] as const) {
  if (!(name in globalThis)) {
    (globalThis as any)[name] = (...args: any[]) => {
      const holder = createFragment();
      const el = tag ? (holder as any).createEl(tag, args[0]) : (holder as any).createEl(...args);
      holder.removeChild(el);
      return el;
    };
  }
}

beforeEach(() => {
  SortableMock.instances.length = 0;
  Menu.instances.length = 0;
  Modal.instances.length = 0;
  Notice.instances.length = 0;
  Setting.instances.length = 0;
});
