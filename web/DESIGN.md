# Interface rules

Plain HTML, CSS and JavaScript. Tokens live in `src/style.css`. Light only.

## Colour

| Token | Value | Use |
| --- | --- | --- |
| `--accent` | `#2746D8` | Buttons and links |
| `--pale` | `#D9E5FF` | Envelope, notices, large tiles |
| `--page` | `#F4F7FC` | Page background |
| `--ink` | `#16213E` | Text |
| black | `#000000` | The current page in the navigation |
| `--muted` | `#54607A` | Secondary text |
| `--good` | `#0B7A4B` | Paid. Only on white or the page colour: it fails contrast on `--pale` |
| `--bad` | `#C4281C` | Refused |

Green and red mean paid and refused; the docs also use them, with words and marks, for what a role can and cannot do.

## Type

- Gabarito: headings.
- Atkinson Hyperlegible Next: text.
- Atkinson Hyperlegible Mono: receipts, codes and addresses.

Fonts are served from this site, as the pages allow no other origin's files.

## Shape

- Spacing in steps of 4px. Corners 8px (fields), 12px (receipt cards and envelopes), 24px (boxes), 32px (large panels). Buttons are pills.
- Company, tax adviser and worker open the same way: what the page is for on the left, its object on a pale panel on the right. Three numbered tiles
  follow only where the work is three steps in order. Someone who has been there before gets a short heading and their things.
- The envelope is the product: the allowance shows through its window, the receipt stays sealed inside.

## Rules

- Motion tells the product's story: the hero seals its receipt and "How it works" advances as you scroll, and both rewind on the way up, the
  views black out and unlock, the refusals stamp. In the demo one line sweeps the receipt as its proof starts, and the
  adviser page takes its black bars off once. Nothing loops. None with reduced motion, and without JavaScript or
  animation the page shows the finished picture.
- Examples use invented shops and no real receipt code.
- No claim that `../docs/design.md` does not support.
