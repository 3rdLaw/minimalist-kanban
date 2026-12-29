import { vi } from "vitest";

// ── Menu ──────────────────────────────────────────────────

export class MenuItem {
  _title = "";
  _icon = "";
  _checked = false;
  _isLabel = false;
  _disabled = false;
  _onClick: (() => void) | null = null;
  _submenu: Menu | null = null;

  setTitle(t: string) { this._title = t; return this; }
  setIcon(i: string) { this._icon = i; return this; }
  setChecked(c: boolean) { this._checked = c; return this; }
  setDisabled(d: boolean) { this._disabled = d; return this; }
  setIsLabel(l: boolean) { this._isLabel = l; return this; }
  onClick(cb: () => void) { this._onClick = cb; return this; }
  setSubmenu() { this._submenu = new Menu(); return this._submenu; }
}

export class Menu {
  static instances: Menu[] = [];
  items: (MenuItem | { type: "separator" })[] = [];

  constructor() {
    Menu.instances.push(this);
  }

  addItem(cb: (item: MenuItem) => void) {
    const item = new MenuItem();
    cb(item);
    this.items.push(item);
    return this;
  }

  addSeparator() {
    this.items.push({ type: "separator" });
    return this;
  }

  showAtMouseEvent = vi.fn();
  hidden = false;
  hide() { this.hidden = true; return this; }

  /** Test helper: find a menu item by title */
  findItem(title: string): MenuItem | undefined {
    return this.items.find(
      (i): i is MenuItem => i instanceof MenuItem && i._title === title
    );
  }
}

// ── Platform ──────────────────────────────────────────────

export const Platform = {
  isPhone: false,
  isMobile: false,
};

// ── Notice ────────────────────────────────────────────────

export class Notice {
  static instances: Notice[] = [];
  noticeEl: HTMLElement;
  hidden = false;

  constructor(message: string | DocumentFragment, _timeout?: number) {
    this.noticeEl = document.createElement("div");
    if (typeof message !== "string") this.noticeEl.appendChild(message);
    else if (message) this.noticeEl.textContent = message;
    Notice.instances.push(this);
  }

  setMessage(message: string) {
    this.noticeEl.textContent = message;
    return this;
  }

  hide() {
    this.hidden = true;
  }
}

// ── Modal ─────────────────────────────────────────────────

export class Modal {
  static instances: Modal[] = [];
  app: any;
  modalEl = document.createElement("div");
  titleEl = this.modalEl.createDiv();
  contentEl = this.modalEl.createDiv();

  constructor(app: any) {
    this.app = app;
    Modal.instances.push(this);
  }

  open() {
    document.body.appendChild(this.modalEl);
    this.onOpen();
  }
  close() {
    this.modalEl.remove();
    this.onClose();
  }
  onOpen() {}
  onClose() {}
}

export class FuzzySuggestModal<T> extends Modal {
  setPlaceholder(_text: string) {}
  getItems(): T[] { return []; }
  getItemText(_item: T): string { return ""; }
  onChooseItem(_item: T, _evt?: unknown) {}
}

// ── Minimal stubs for types used in imports ───────────────

export class TFile {
  path = "";
  basename = "";
  extension = "md";
  parent: { path: string } | null = null;
  stat = { ctime: 0, mtime: 0, size: 0 };
}

export class TFolder {
  path = "";
}

export class TextFileView {
  leaf: any;
  app: any = {};
  file: TFile | null = null;
  data = "";
  contentEl: HTMLElement;
  actionsEl = document.createElement("div");
  addAction = vi.fn(() => {
    const button = document.createElement("button");
    this.actionsEl.prepend(button);
    return button;
  });

  constructor(leaf: any) {
    this.leaf = leaf;
    this.contentEl = document.createElement("div");
  }

  requestSave() {}
  save(_clear?: boolean): Promise<void> { return Promise.resolve(); }
  onRename(_file: TFile): Promise<void> { return Promise.resolve(); }
}

export class Plugin {
  app: any = {};
  loadData = vi.fn().mockResolvedValue({});
  saveData = vi.fn().mockResolvedValue(undefined);
  register = vi.fn();
  registerView = vi.fn();
  registerEvent = vi.fn();
  registerDomEvent = vi.fn();
  addCommand = vi.fn();
  addSettingTab = vi.fn();
}

export class PluginSettingTab {
  app: any;
  plugin: any;
  containerEl = document.createElement("div");
  constructor(app: any, plugin: any) {
    this.app = app;
    this.plugin = plugin;
  }
  display() {}
}

export class Setting {
  static instances: Setting[] = [];
  name = "";
  desc = "";
  toggle: {
    value: boolean;
    changeHandler: ((v: boolean) => unknown) | null;
    setValue(v: boolean): unknown;
    onChange(handler: (v: boolean) => unknown): unknown;
  } | null = null;

  constructor(_el: HTMLElement) {
    Setting.instances.push(this);
  }
  setName(n: string) { this.name = n; return this; }
  setDesc(d: string) { this.desc = d; return this; }
  addToggle(cb: any) {
    const toggle = {
      value: false,
      changeHandler: null as ((v: boolean) => unknown) | null,
      setValue(v: boolean) { toggle.value = v; return toggle; },
      onChange(handler: (v: boolean) => unknown) { toggle.changeHandler = handler; return toggle; },
    };
    this.toggle = toggle;
    cb(toggle);
    return this;
  }
}

export class WorkspaceLeaf {
  view: any = {};
  lastViewState: any = null;
  openFile = vi.fn().mockResolvedValue(undefined);

  async setViewState(state: any, _eState?: unknown): Promise<void> {
    this.lastViewState = state;
  }
}

export class MarkdownView {
  file: TFile | null = null;
  containerEl = document.createElement("div");

  /** Like ItemView.addAction: a button in the view's header actions. */
  addAction(icon: string, title: string, callback: (evt: MouseEvent) => unknown): HTMLElement {
    let actions = this.containerEl.querySelector<HTMLElement>(".view-actions");
    if (!actions) {
      actions = document.createElement("div");
      actions.className = "view-actions";
      this.containerEl.appendChild(actions);
    }
    const btn = document.createElement("button");
    btn.className = "clickable-icon view-action";
    btn.setAttribute("aria-label", title);
    btn.dataset.icon = icon;
    btn.addEventListener("click", callback);
    actions.prepend(btn);
    return btn;
  }
}

export const setIcon = vi.fn();

export class MarkdownRenderer {
  static render(
    app: any,
    markdown: string,
    el: HTMLElement,
    sourcePath: string,
    component: any
  ) {
    // Simple mock: convert [[wikilinks]] to <a> tags, wrap in <p>
    const html = markdown.replace(
      /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g,
      (_, href, display) =>
        `<a data-href="${href}" href="${href}" class="internal-link">${display || href}</a>`
    );
    const p = document.createElement("p");
    p.innerHTML = html;
    el.appendChild(p);
    // Real Obsidian (1.3.5+) returns a Promise; the content is already in
    // place here, so the component sees it after one microtask.
    return Promise.resolve();
  }
}
