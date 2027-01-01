import { css, html, LitElement, nothing, type PropertyValues } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { classMap } from "lit/directives/class-map.js";
import { styleMap } from "lit/directives/style-map.js";
import { computeCardGridSize } from "../../vendor/home-assistant-frontend/src/panels/lovelace/common/compute-card-grid-size";
import {
  computeTilePopupPopoverWidth,
  type TilePopupConfig,
} from "./tile-popup-config";

interface HomeAssistant {
  localize?(key: string): string;
}

interface LovelaceGridOptions {
  columns?: number | "full";
  rows?: number | "auto";
  min_columns?: number;
  max_columns?: number;
  min_rows?: number;
  max_rows?: number;
}

interface LovelaceCardConfig {
  type: string;
  grid_options?: LovelaceGridOptions;
}

interface LovelaceCardElement extends HTMLElement {
  hass?: HomeAssistant;
  layout?: string;
  getGridOptions?(): LovelaceGridOptions | undefined;
}

interface CardHelpers {
  createCardElement(config: LovelaceCardConfig): LovelaceCardElement;
}

declare global {
  interface Window {
    loadCardHelpers?: () => Promise<CardHelpers>;
  }
}

export interface TilePopupDialogParams {
  title: string;
  cards: LovelaceCardConfig[];
  width?: TilePopupConfig["width"];
  lockScroll?: boolean;
  anchor: Element;
  onClosed: () => void;
}

// The same as Home Assistant's ha-adaptive-dialog
const BOTTOM_SHEET_MEDIA_QUERY = "(max-width: 870px), (max-height: 500px)";

// The part of it that lays the page out again, which moves the tile. Height is
// left out, as an on-screen keyboard changes it while typing in the popup.
const NARROW_MEDIA_QUERY = "(max-width: 870px)";

const CLOSE_ICON_PATH =
  "M19,6.41L17.59,5L12,10.59L6.41,5L5,6.41L10.59,12L5,17.59L6.41,19L12,13.41L17.59,19L19,17.59L13.41,12L19,6.41Z";

type WaPopoverElement = HTMLElement & {
  open: boolean;
};

// The open popovers, the top one last. Web Awesome closes every other one on
// Escape and when one opens.
const openPopovers: TilePopupDialog[] = [];

// The ones that keep the page from scrolling, which ends with the last of them
const scrollLocks = new Set<TilePopupDialog>();

let unlockBodyScroll: (() => void) | undefined;

// The same as Home Assistant's ScrollLockMixin
const lockBodyScroll = (): (() => void) => {
  const { body, documentElement: root } = document;
  const { overflow } = body.style;
  const gutter = root.style.getPropertyValue("scrollbar-gutter");

  if (window.innerWidth > root.clientWidth) {
    root.style.setProperty("scrollbar-gutter", "stable");
  }

  body.style.overflow = "hidden";

  return () => {
    body.style.overflow = overflow;
    root.style.setProperty("scrollbar-gutter", gutter);
  };
};

/**
 * The popup, opened through Home Assistant's dialog manager.
 *
 * It follows ha-adaptive-popover: a popover beside the tile, and a bottom
 * sheet on a small screen. That element isn't used itself, as Home Assistant
 * only loads it along with the few dialogs that need it, such as the date
 * picker, and a custom card can't load it. What it's made of is loaded with
 * the app.
 */
@customElement("tile-popup-dialog")
export class TilePopupDialog extends LitElement {
  @property({ attribute: false }) public hass?: HomeAssistant;

  @query("wa-popover") private _popover?: WaPopoverElement;

  @state() private _params?: TilePopupDialogParams;

  @state() private _open = false;

  @state() private _popoverOpen = false;

  @state() private _cardElements: LovelaceCardElement[] = [];

  // Decided once each time it opens, as Home Assistant does. Changing it while
  // open would rebuild the popup around what's being edited in it.
  private _usePopover = false;

  private _allowPopoverHide = false;

  private _pressedOutside = false;

  private _openPopoverAnimationFrame?: number;

  private _closing?: { promise: Promise<boolean>; resolve: () => void };

  // Set while a popover is open
  private _narrowMediaQuery?: MediaQueryList;

  // The window's height when the popover opened
  private _openedHeight = 0;

  // Closes the popover once the tile has left the screen, but not when an
  // on-screen keyboard covers the tile while typing in the popup
  private _tileObserver = new IntersectionObserver((entries) => {
    const last = entries[entries.length - 1];

    if (last.isIntersecting) {
      return;
    }

    const { top, bottom } = last.boundingClientRect;

    const behindKeyboard =
      window.innerHeight < this._openedHeight &&
      bottom > 0 &&
      top < this._openedHeight;

    if (!behindKeyboard) {
      this._close();
    }
  });

  // True while the dialog manager moves the element to the tile that opens it
  private _moving = false;

  public showDialog(params: TilePopupDialogParams): void {
    this._usePopover =
      !window.matchMedia(BOTTOM_SHEET_MEDIA_QUERY).matches &&
      customElements.get("wa-popover") !== undefined;
    this._params?.onClosed();
    this._params = params;
    this._open = true;
    this._allowPopoverHide = false;
    this._moving = true;
    queueMicrotask(() => {
      this._moving = false;
    });

    this._narrowMediaQuery?.removeEventListener("change", this._close);
    this._narrowMediaQuery = undefined;

    if (this._usePopover) {
      this._narrowMediaQuery = window.matchMedia(NARROW_MEDIA_QUERY);
      this._narrowMediaQuery.addEventListener("change", this._close);
    }

    const width = computeTilePopupPopoverWidth(params.width);

    if (width) {
      this.style.setProperty("--tile-popup-width", width);
    } else {
      this.style.removeProperty("--tile-popup-width");
    }

    void this._createCardElements(params);
  }

  public closeDialog(): Promise<boolean> | boolean {
    if (!this._params) {
      return true;
    }

    if (!this._closing) {
      let resolve = () => {};

      const promise = new Promise<boolean>((done) => {
        resolve = () => done(true);
      });

      this._closing = { promise, resolve };
    }

    const { promise } = this._closing;
    this._close();

    return promise;
  }

  disconnectedCallback() {
    super.disconnectedCallback();

    // The dialog manager keeps one element and moves it to the tile that opens
    // it. Any other move, such as a view laying its cards out again, takes the
    // popover out of the top layer, so it closes.
    if (!this._moving) {
      this._handleClosed();
    }
  }

  protected willUpdate(changedProperties: PropertyValues<this>) {
    if (changedProperties.has("hass")) {
      for (const element of this._cardElements) {
        element.hass = this.hass;
      }
    }
  }

  protected override updated() {
    if (!this._open || !this._usePopover || this._popoverOpen) {
      return;
    }

    this._openPopoverAnimationFrame ??= requestAnimationFrame(() => {
      this._openPopoverAnimationFrame = undefined;
      this._popoverOpen = this._open;
    });
  }

  private _close = () => {
    this._open = false;

    if (!this._usePopover) {
      return;
    }

    if (this._popoverOpen) {
      this._allowPopoverHide = true;
      this._popoverOpen = false;
    } else if (!this._popover?.open) {
      // Closed again before it was shown, so there's no animation to wait for
      this._handleClosed();
    }
  };

  // Built through the public card helpers rather than hui-section, which only
  // a full dashboard loads. Home Assistant's embed components define the
  // helpers but not the dashboard's section elements.
  private async _createCardElements(params: TilePopupDialogParams) {
    const helpers = await window.loadCardHelpers?.();

    if (!helpers || params !== this._params) {
      return;
    }

    this._cardElements = params.cards.map((config, index) =>
      this._createCardElement(helpers, config, index)
    );
  }

  private _createCardElement(
    helpers: CardHelpers,
    config: LovelaceCardConfig,
    index: number
  ): LovelaceCardElement {
    const element = helpers.createCardElement(config);
    element.hass = this.hass;
    element.layout = "grid";

    // Custom cards that aren't defined yet start as an error card, and fire
    // ll-rebuild once they are, the same as hui-card handles.
    element.addEventListener(
      "ll-rebuild",
      (ev) => {
        ev.stopPropagation();

        if (this._cardElements[index] !== element) {
          return;
        }

        const rebuilt = this._createCardElement(helpers, config, index);
        this._cardElements = this._cardElements.map((current, i) =>
          i === index ? rebuilt : current
        );
      },
      { once: true }
    );

    element.addEventListener(
      "ll-upgrade",
      (ev) => {
        ev.stopPropagation();
        element.hass = this.hass;
        this.requestUpdate();
      },
      { once: true }
    );

    return element;
  }

  private _renderCard(element: LovelaceCardElement, index: number) {
    const { columns, rows } = computeCardGridSize({
      ...element.getGridOptions?.(),
      ...this._params?.cards[index]?.grid_options,
    });

    return html`<div
      class=${classMap({
        card: true,
        "fit-rows": rows !== "auto",
        "full-width": columns === "full",
      })}
      style=${styleMap({
        "--column-size": columns === "full" ? null : String(columns),
        "--row-size": rows === "auto" ? null : String(rows),
      })}
    >
      ${element}
    </div>`;
  }

  protected override render() {
    if (!this.hass || !this._params) {
      return nothing;
    }

    const { title, anchor } = this._params;

    const content = html`<div class="cards">
      ${this._cardElements.map((element, index) =>
        this._renderCard(element, index)
      )}
    </div>`;

    if (!this._usePopover) {
      return html`<ha-adaptive-dialog
        .open=${this._open}
        .headerTitle=${title}
        @closed=${this._handleAdaptiveDialogClosed}
      >
        ${content}
      </ha-adaptive-dialog>`;
    }

    return html`<wa-popover
      .open=${this._popoverOpen}
      .anchor=${anchor}
      auto-size="vertical"
      auto-size-padding="16"
      placement="bottom"
      without-arrow
      trap-focus
      @pointerdown=${this._handlePopoverPointerDown}
      @click=${this._handlePopoverClick}
      @wa-show=${this._handlePopoverShow}
      @wa-hide=${this._handlePopoverHide}
      @wa-after-hide=${this._handlePopoverAfterHide}
    >
      <div class="popover-surface">
        <ha-dialog-header>
          <ha-icon-button
            slot="navigationIcon"
            .label=${this.hass.localize?.("ui.common.close") || "Close"}
            .path=${CLOSE_ICON_PATH}
            @click=${this._close}
          ></ha-icon-button>
          <span slot="title">${title}</span>
        </ha-dialog-header>
        <div class="body">${content}</div>
      </div>
    </wa-popover>`;
  }

  private get _popoverDialog() {
    return this._popover?.shadowRoot?.querySelector("dialog");
  }

  // Not one from inside it, such as a dropdown, or from the popover of an
  // earlier view, which Web Awesome only closes when the next one opens
  private _isFromPopover(ev: Event): boolean {
    return ev.target === this._popover;
  }

  private _handlePopoverShow = (ev: Event) => {
    if (this._isFromPopover(ev)) {
      // The popover's own dialog is what a screen reader announces, and it
      // doesn't take a name from outside its shadow root
      this._popoverDialog?.setAttribute(
        "aria-label",
        this._params?.title ?? ""
      );
      openPopovers.push(this);

      if (this._params?.lockScroll) {
        scrollLocks.add(this);
        unlockBodyScroll ??= lockBodyScroll();
      } else if (this._params) {
        this._openedHeight = window.innerHeight;
        this._tileObserver.observe(this._params.anchor);
      }
    }
  };

  // A press outside the popover lands on its dialog, not its body
  private _isOutside(ev: Event): boolean {
    const dialog = this._popoverDialog;
    const body = this._popover?.shadowRoot?.querySelector(".body");
    const path = ev.composedPath();

    return Boolean(
      dialog && path.includes(dialog) && !(body && path.includes(body))
    );
  }

  private _handlePopoverPointerDown = (ev: PointerEvent) => {
    this._pressedOutside = this._isOutside(ev);
  };

  // Not as soon as it's pressed: a finger may be there to scroll the page
  private _handlePopoverClick = (ev: MouseEvent) => {
    if (this._pressedOutside && this._isOutside(ev)) {
      this._close();
    }
  };

  private _handlePopoverHide = (ev: Event) => {
    if (!this._isFromPopover(ev) || this._allowPopoverHide) {
      return;
    }

    // A press or Escape meant for a popup or another dialog on top of this.
    // The dialog manager keeps the tag of the top dialog in the history state.
    // Back clears that but leaves a confirmation open, which keeps the focus.
    const historyState: { dialog?: string } | null = window.history.state;
    const topDialog = historyState?.dialog;

    const focusIsElsewhere =
      document.activeElement !== document.body &&
      !this.shadowRoot?.activeElement;

    if (
      openPopovers[openPopovers.length - 1] !== this ||
      (topDialog !== undefined && topDialog !== this.localName) ||
      focusIsElsewhere
    ) {
      ev.preventDefault();
    }
  };

  private _handlePopoverAfterHide = (ev: Event) => {
    if (this._isFromPopover(ev)) {
      this._handleClosed();
    }
  };

  private _handleAdaptiveDialogClosed = (ev: Event) => {
    if (ev.eventPhase === Event.AT_TARGET) {
      ev.stopPropagation();
      this._handleClosed();
    }
  };

  private _handleClosed() {
    this._tileObserver.disconnect();
    this._narrowMediaQuery?.removeEventListener("change", this._close);
    this._narrowMediaQuery = undefined;

    if (this._openPopoverAnimationFrame !== undefined) {
      cancelAnimationFrame(this._openPopoverAnimationFrame);
      this._openPopoverAnimationFrame = undefined;
    }

    if (openPopovers.includes(this)) {
      openPopovers.splice(openPopovers.indexOf(this), 1);
    }

    scrollLocks.delete(this);

    if (!scrollLocks.size) {
      unlockBodyScroll?.();
      unlockBodyScroll = undefined;
    }

    const params = this._params;

    if (!params) {
      return;
    }

    this._open = false;
    this._popoverOpen = false;
    this._allowPopoverHide = false;
    this._params = undefined;
    this._cardElements = [];
    this._closing?.resolve();
    this._closing = undefined;
    params.onClosed();
    this.dispatchEvent(
      new CustomEvent("dialog-closed", {
        bubbles: true,
        composed: true,
        detail: { dialog: this.localName },
      })
    );
  }

  static styles = css`
    :host {
      --dialog-content-padding: 0 var(--ha-space-4) var(--ha-space-4);
    }

    /* The same as ha-adaptive-popover, apart from the width and height */
    wa-popover {
      --full-width: var(
        --ha-dialog-width-full,
        min(95vw, var(--safe-width, 100vw))
      );
      --width: min(
        var(
          --tile-popup-width,
          var(--ha-view-sections-column-max-width, 500px)
        ),
        var(--full-width)
      );
      --max-width: var(--width);
      --show-duration: var(
        --ha-dialog-show-duration,
        var(--ha-animation-duration-normal, 250ms)
      );
      --hide-duration: var(
        --ha-dialog-hide-duration,
        var(--ha-animation-duration-normal, 250ms)
      );
      --wa-color-surface-raised: var(
        --ha-dialog-surface-background,
        var(--card-background-color, var(--ha-color-surface-default))
      );
      --wa-panel-border-radius: var(
        --ha-dialog-border-radius,
        var(--ha-border-radius-3xl)
      );
    }

    wa-popover::part(dialog) {
      pointer-events: auto;
    }

    wa-popover::part(dialog)::backdrop {
      background: none;
    }

    wa-popover::part(body) {
      padding: 0;
      border-color: transparent;
      box-shadow: var(--dialog-box-shadow, var(--wa-shadow-l));
      min-width: var(--width);
      max-width: var(--width);
      /* Never past the edge of the window, however far down the tile is */
      max-height: min(
        var(
          --ha-dialog-max-height,
          calc(var(--safe-height, 100vh) - var(--ha-space-20, 80px))
        ),
        var(--auto-size-available-height, 100vh)
      );
      overflow: hidden;
      color: var(--primary-text-color);
      backdrop-filter: var(--ha-dialog-surface-backdrop-filter, none);
      user-select: text;
    }

    .popover-surface {
      display: flex;
      flex-direction: column;
      min-height: 0;
      max-height: inherit;
    }

    .body {
      flex: 1;
      min-height: 0;
      overflow: auto;
      overscroll-behavior: contain;
      padding: var(--dialog-content-padding);
    }

    /* The layout of a sections dashboard's grid section */
    .cards {
      --row-gap: var(--ha-section-grid-row-gap, 8px);
      --column-gap: var(--ha-section-grid-column-gap, 8px);
      --row-height: var(--ha-section-grid-row-height, 56px);
      display: grid;
      grid-template-columns: repeat(12, minmax(0, 1fr));
      grid-auto-rows: auto;
      row-gap: var(--row-gap);
      column-gap: var(--column-gap);
      width: 100%;
    }

    .card {
      position: relative;
      grid-row: span var(--row-size, 1);
      grid-column: span min(var(--column-size, 1), 12);
      border-radius: var(--ha-card-border-radius, var(--ha-border-radius-lg));
    }

    .card.fit-rows {
      height: calc(
        (var(--row-size, 1) * (var(--row-height) + var(--row-gap))) - var(
            --row-gap
          )
      );
    }

    .card.full-width {
      grid-column: 1 / -1;
    }

    .card > * {
      display: block;
      height: 100%;
    }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "tile-popup-dialog": TilePopupDialog;
  }
}
