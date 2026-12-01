import { App, PluginSettingTab, Setting } from "obsidian";
import type KanbanBoardPlugin from "./main";

export interface KBSettings {
  showCheckboxes: boolean;
  enterNewline: boolean;
  mobileEnterNewline: boolean;
  prependCards: boolean;
  showArchive: boolean;
}

export const DEFAULT_SETTINGS: KBSettings = {
  showCheckboxes: false,
  enterNewline: false,
  mobileEnterNewline: false,
  prependCards: false,
  showArchive: false,
};

export class KBSettingTab extends PluginSettingTab {
  plugin: KanbanBoardPlugin;

  constructor(app: App, plugin: KanbanBoardPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl)
      .setName("Show checkboxes")
      .setDesc(
        "Display a checkbox on every card. Cards are always saved as Markdown tasks; this only toggles whether the checkbox is shown."
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.showCheckboxes)
          .onChange(async (value) => {
            this.plugin.settings.showCheckboxes = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Enter key adds new line")
      .setDesc(
        "When enabled, Enter adds a new line in card text, and Shift+Enter or the check-mark button submits. " +
          "When disabled, Enter submits and Shift+Enter adds a new line."
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.enterNewline)
          .onChange(async (value) => {
            this.plugin.settings.enterNewline = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Enter key adds new line on mobile")
      .setDesc(
        "On phones and tablets, Enter adds a new line in card text, and a check-mark button next to the text submits. " +
          "On-screen keyboards cannot type Shift+Enter, so this is how to write multi-line cards there. " +
          "Has no effect on desktop."
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.mobileEnterNewline)
          .onChange(async (value) => {
            this.plugin.settings.mobileEnterNewline = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Prepend new cards")
      .setDesc(
        "Add new cards to the top of the list instead of the bottom."
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.prependCards)
          .onChange(async (value) => {
            this.plugin.settings.prependCards = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Show archive list")
      .setDesc(
        "Display the archive list on boards that have archived cards."
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.showArchive)
          .onChange(async (value) => {
            this.plugin.settings.showArchive = value;
            await this.plugin.saveSettings();
          })
      );
  }
}
