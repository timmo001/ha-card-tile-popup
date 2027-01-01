import { repository } from "../../package.json";
import type { CSSResultGroup } from "lit";
import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { assert } from "superstruct";
import type { ActionHandlerEvent } from "../../vendor/home-assistant-frontend/src/data/lovelace/action_handler";
import { computeCssColor } from "../../vendor/home-assistant-frontend/src/common/color/compute-color";
import { CARD_DESCRIPTION, CARD_NAME, CARD_NAME_FRIENDLY } from "./const";
import {
  type TilePopupConfig,
  tilePopupConfigStruct,
} from "./tile-popup-config";
import type {
  TilePopupDialog,
  TilePopupDialogParams,
} from "./tile-popup-dialog";

interface HomeAssistant {
  localize?(key: string): string;
  themes: {
    darkMode?: boolean;
  };
}

interface LovelaceCardConfig {
  type: string;
}

interface LovelaceCardEditor extends HTMLElement {
  setConfig(config: LovelaceCardConfig): void;
}

interface LovelaceGridOptions {
  columns?: number | "full";
  rows?: number | "auto";
  max_columns?: number;
  min_columns?: number;
  min_rows?: number;
  max_rows?: number;
}

interface LovelaceCard extends HTMLElement {
  hass?: HomeAssistant;
  getCardSize(): number | Promise<number>;
  getGridOptions?(): LovelaceGridOptions;
  setConfig(config: LovelaceCardConfig): void;
}

type CustomCardRegistration = {
  type: string;
  name: string;
  description: string;
  preview: boolean;
  documentationURL: string;
};

declare global {
  interface Window {
    customCards?: CustomCardRegistration[];
  }
}

// Home Assistant's dialogs, which the dialogs it opens are built from
const DIALOG_TAGS = ["ha-dialog", "ha-adaptive-dialog", "ha-bottom-sheet"];

const customCards = window.customCards ?? [];

if (!window.customCards) {
  window.customCards = customCards;
}

if (!customCards.some((card) => card.type === CARD_NAME)) {
  customCards.push({
    type: CARD_NAME,
    name: CARD_NAME_FRIENDLY,
    description: CARD_DESCRIPTION,
    preview: true,
    documentationURL: `${repository.url}/blob/main/docs/cards/${CARD_NAME}.md`,
  });
}

@customElement(CARD_NAME)
export class TilePopup extends LitElement implements LovelaceCard {
  public static async getConfigElement(): Promise<LovelaceCardEditor> {
    const { TilePopupEditor, ensureTilePopupEditor } =
      await import("./tile-popup-editor");

    await ensureTilePopupEditor();

    return new TilePopupEditor();
  }

  public static getStubConfig(): TilePopupConfig {
    return {
      type: `custom:${CARD_NAME}`,
      label: "Popup",
      cards: [],
    };
  }

  @property({ attribute: false }) public hass!: HomeAssistant;

  @state() private _config?: TilePopupConfig;

  @query("ha-tile-container") private _container?: LitElement;

  @state() private _open = false;

  // Only set where there's no dialog manager to open the popup
  private _ownDialog?: TilePopupDialog;

  protected override updated(changedProps: PropertyValues<this>): void {
    super.updated(changedProps);
    void this._describePopup();

    if (!changedProps.has("hass") || !this.hass) {
      return;
    }

    if (this._ownDialog) {
      this._ownDialog.hass = this.hass;
    }

    const previousHass: HomeAssistant | undefined = changedProps.get("hass");

    const previousDarkMode = previousHass
      ? Boolean(previousHass.themes.darkMode)
      : false;

    const currentDarkMode = Boolean(this.hass.themes.darkMode);

    if (previousDarkMode !== currentDarkMode) {
      this.toggleAttribute("dark-mode", currentDarkMode);
    }
  }

  public setConfig(config: TilePopupConfig): void {
    assert(config, tilePopupConfigStruct);
    this._config = config;
  }

  public getCardSize(): number {
    return 1;
  }

  public getGridOptions(): LovelaceGridOptions {
    return {
      columns: 6,
      rows: 1,
      min_columns: 3,
      min_rows: 1,
    };
  }

  protected render() {
    if (!this._config || !this.hass) {
      return nothing;
    }

    const label = this._config.label || CARD_NAME_FRIENDLY;
    const icon = this._config.icon;

    const iconColor = this._config.icon_color
      ? computeCssColor(this._config.icon_color)
      : undefined;

    return html`
      <ha-card style=${iconColor ? `--tile-color: ${iconColor};` : nothing}>
        <ha-tile-container
          .interactive=${true}
          .actionHandlerOptions=${{}}
          @action=${this._handleAction}
        >
          <ha-tile-icon
            slot="icon"
            .icon=${icon || undefined}
            .iconPath=${"M19,4H15.5L14.5,3H9.5L8.5,4H5V6H19M6,19A2,2 0 0,0 8,21H16A2,2 0 0,0 18,19V7H6V19Z"}
          ></ha-tile-icon>
          <ha-tile-info slot="info">
            <span slot="primary">${label}</span>
            ${
              this._config.secondary
                ? html`<span slot="secondary">${this._config.secondary}</span>`
                : nothing
            }
          </ha-tile-info>
        </ha-tile-container>
      </ha-card>
    `;
  }

  // ha-tile-container has no way to say that its button opens a dialog
  private async _describePopup() {
    const container = this._container;

    await container?.updateComplete;

    const button = container?.shadowRoot?.querySelector("[role='button']");

    if (this._config?.cards.length) {
      button?.setAttribute("aria-haspopup", "dialog");
      button?.setAttribute("aria-expanded", String(this._open));
    } else {
      button?.removeAttribute("aria-haspopup");
      button?.removeAttribute("aria-expanded");
    }
  }

  private _handleAction = (_ev: ActionHandlerEvent) => {
    if (!this._config?.cards?.length || !this.hass || this._open) {
      return;
    }

    this._open = true;

    const dialogParams: TilePopupDialogParams = {
      title: this._config.label || CARD_NAME_FRIENDLY,
      cards: this._config.cards,
      width: this._config.width,
      lockScroll: this._config.lock_scroll === true,
      anchor: this,
      onClosed: () => {
        this._open = false;
      },
    };

    const { hasDialogManager, inDialog } = this._findSurroundings();

    if (!hasDialogManager) {
      void this._showOwnDialog(dialogParams);

      return;
    }

    // Kept in this card's shadow root, so it has the theme of the view or
    // section the card is in. It opens in the top layer, so nothing clips it.
    // Inside a dialog, such as the card editor's preview, it goes beside that
    // dialog instead, which would also close on an Escape meant for the popup.
    this.dispatchEvent(
      new CustomEvent("show-dialog", {
        bubbles: true,
        composed: true,
        detail: {
          dialogTag: "tile-popup-dialog",
          dialogImport: () => import("./tile-popup-dialog"),
          dialogParams,
          parentElement: inDialog ? undefined : this,
        },
      })
    );
  };

  // Home Assistant's embed components have no dialog manager. It also keeps
  // one element per dialog tag, so a tile inside a popup opens its own.
  private _findSurroundings() {
    let node: Node | null = this.parentNode;
    let inDialog = false;

    while (node) {
      if (node instanceof Element) {
        if (node.localName === "tile-popup-dialog") {
          break;
        }

        if (node.localName === "home-assistant") {
          return { hasDialogManager: true, inDialog };
        }

        inDialog ||= DIALOG_TAGS.includes(node.localName);
      }

      node = node instanceof ShadowRoot ? node.host : node.parentNode;
    }

    return { hasDialogManager: false, inDialog };
  }

  private async _showOwnDialog(params: TilePopupDialogParams) {
    const { TilePopupDialog } = await import("./tile-popup-dialog");
    const dialog = new TilePopupDialog();
    dialog.hass = this.hass;
    dialog.addEventListener("dialog-closed", (ev) => {
      ev.stopPropagation();

      if (ev.target === dialog) {
        this._ownDialog = undefined;
        dialog.remove();
      }
    });
    dialog.showDialog(params);
    this._ownDialog = dialog;
    this.renderRoot.append(dialog);
  }

  static get styles(): CSSResultGroup {
    return [
      css`
        ha-card:has(ha-tile-container[focused]) {
          --shadow-default: var(--ha-card-box-shadow, 0 0 0 0 transparent);
          --shadow-focus: 0 0 0 1px var(--tile-color);
          border-color: var(--tile-color);
          box-shadow: var(--shadow-default), var(--shadow-focus);
        }
        ha-card {
          height: 100%;
          transition:
            box-shadow 180ms ease-in-out,
            border-color 180ms ease-in-out;
        }
        :host {
          --tile-color: var(--primary-color);
        }
        ha-tile-icon {
          --tile-icon-color: var(--tile-color);
        }
      `,
    ];
  }
}
