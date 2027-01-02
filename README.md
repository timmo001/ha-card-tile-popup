# Tile Popup Card

A custom Home Assistant card that displays a tile which shows a popup containing cards.

> [!WARNING]
> This card is experimental, breaking changes may occur. No support will be given

[![Demo video of the card: opening a room's lights under its tile, changing them and closing the popup](https://files.timmo.dev/public/demos/ha-card-tile-popup/tile-popup-9a3a55e09d37.webp)](https://files.timmo.dev/public/demos/ha-card-tile-popup/tile-popup-9a3a55e09d37.mp4)

<img width="776" height="1108" alt="image" src="https://github.com/user-attachments/assets/65103d00-4980-4a37-98ff-1a711bc48795" />

<!-- ha-marketplace:exclude-start -->

## Installation

### Marketplace (Recommended)

[![Open your Home Assistant instance and open a repository in the Marketplace.](https://my.home-assistant.io/badges/marketplace_repository.svg)](https://my.home-assistant.io/redirect/marketplace_repository/?owner=timmo001&repository=ha-card-tile-popup&category=plugin)

1. Open the repository in the Marketplace with the button above, or add `https://github.com/timmo001/ha-card-tile-popup` as a custom repository of the type **Dashboard**
2. Select **Install**
3. Reload your browser

The Marketplace adds the dashboard resource for you.

### Manual

1. Download `tile-popup.js` from the [latest release](https://github.com/timmo001/ha-card-tile-popup/releases/latest)
2. Put it in the `www` folder of your configuration
3. Add `/local/tile-popup.js` as a dashboard resource of the type **JavaScript module**

<!-- ha-marketplace:exclude-end -->

## Usage

Add the card to your dashboard using the Lovelace UI editor or YAML:

```yaml
type: custom:tile-popup
label: My popup
icon: mdi:cards
cards:
  - type: markdown
    content: Hello from the popup!
```

The popup has the label as its title. It opens beside the tile, or as a bottom sheet on a small screen. Close it with the close button, Escape, the browser's Back button or a press outside it.

The page still scrolls while the popover is open, and the popover moves with the tile. It closes once the tile has left the screen. Set `lock_scroll: true` to keep the page from scrolling. The bottom sheet always does.
