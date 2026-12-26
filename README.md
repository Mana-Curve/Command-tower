# Command Tower

A private website for playing Magic: The Gathering **Commander** with your friends in the browser — in the spirit of Convoke, Manafold and EDHLab, without webcams or voice. Real card images come from Scryfall.

## What it does

- **Tables and invites.** Start a table (1–6 seats, any starting life), send the invite link or the 5-letter code, and everyone sits down. Open tables show up in the lobby, and anyone can join as a spectator.
- **Decks.** Paste a decklist (Moxfield, Archidekt, MTGO, Arena and EDHREC exports all work), import a public Archidekt link (Moxfield usually blocks links from other sites, so export the list there and paste it), or pick **any Commander precon ever printed**. If a list doesn't mark its commander, you pick it from the deck's legends. Decks are saved in your browser, and you can edit, rename or copy them.
- **Mana Curve decks.** In the deck importer (or "From Mana Curve" when picking a deck at a table), sign in with your Mana Curve account and pick any deck you've saved there. Imported decks get an **Update from Mana Curve** button that pulls in the latest version. Your password goes from your browser straight to Mana Curve's sign-in service (Supabase), never to the Command Tower server, and each person only sees their own decks.
- **Import links.** `/decks?list=<decklist>` opens the importer with that list filled in, so another app can offer a "Play in Command Tower" button.
- **A full digital table.**
  - Drag cards anywhere: battlefield, hand, library (top, or bottom with Shift), graveyard, exile and the command zone. Drop a card on an opponent's board to give them control of it.
  - Click to tap. Drag across empty space to select a group, then move or tap the group together.
  - Counters (+1/+1, −1/−1, loyalty, charge and custom ones), face-down cards, transforming double-faced cards, notes on cards, and token copies.
  - Tokens: the ones your deck makes are found automatically, or you can search Scryfall or make your own. You can also bring in any card from outside the game.
  - Library tools: draw X, shuffle, look at the top X (scry and surveil, with reordering), search, mill, exile from the top, reveal the top card, and play with the top card revealed.
  - The command zone tracks commander tax automatically. When your commander dies or is exiled, the site asks whether to move it back to the command zone.
  - Life, poison, commander damage per opposing commander (21 is flagged as lethal), energy, experience and rad, plus monarch and initiative.
  - London mulligans, with the free first mulligan in multiplayer games.
  - **Pointing arrows.** Press A over a card (or pick "Point at…" from its menu), then click any card or player: everyone sees an arrow in your colour and the log records it. During combat, pointing your creatures at a player declares an attack.
  - **Attaching.** "Attach to…" tucks an Aura or Equipment behind a creature; it moves with the creature and drops off when the creature leaves the battlefield.
  - Turns and phases. Your permanents can untap and you can draw automatically when your turn starts. If someone leaves mid-turn, anyone can skip their turn. There are also dice, coin flips and random player picks, which pop up for everyone.
  - **Game over and rematch.** When everyone else has conceded, the winner is announced, and the host can start a rematch with the same decks in one click.
  - Reveal cards from your hand to everyone or to one player, or play with your hand revealed.
  - Hidden information is enforced by the server, so nobody can see your hand or library order.
- **Playmats from your commanders.** Each player's battlefield shows their commander's art (or green felt, if you prefer — it's in Settings).
- **Text chat and game log** in one panel. Hover a card name in the log to see the card.
- **Reconnects.** If you refresh or lose your connection, you get your seat back with everything intact. Close the tab by accident and the lobby offers a **Back to the table** button.
- **Games survive restarts.** Every few seconds each player's browser receives a sealed copy of the table. If the server restarts mid-game (an update, or the free host waking up), the first player back hands it in and the table returns exactly as it was. The copy is encrypted, so nobody can peek at hands or libraries through it.
- **Turn alerts.** A soft chime and the tab title tell you when it's your turn (the chime can be turned off in Settings), and the Chat button shows unread messages.
- **Phones.** On a phone held sideways, opponents shrink to slim strips so your battlefield gets the room; tap a strip to see that player's board. Invite links show a preview with the table's name when you paste them into a chat, and the site can be added to your home screen.

## Put it online (free, about 10 minutes)

You need free accounts on **GitHub** (stores the code) and **Render** (runs the site).

### 1. Put the code on GitHub

1. Sign in at [github.com](https://github.com) and click **New repository**. Name it `command-tower`, leave everything else alone, and click **Create repository**.
2. On the new, empty repository page, click **uploading an existing file**.
3. Unzip `command-tower.zip` on your computer. Open the `command-tower` folder, select **everything inside it**, and drag it onto the GitHub page. Then click **Commit changes**.

### 2. Run it on Render

1. Go to [render.com](https://render.com) and sign up with your GitHub account.
2. Click **New +** → **Blueprint**, choose your `command-tower` repository, and click **Apply**. The included `render.yaml` sets everything up on the free plan.
   - If you'd rather set it up by hand, choose **New +** → **Web Service** instead and pick the repository. Set the build command to `npm install`, the start command to `npm start`, and the instance type to **Free**.
3. Wait a few minutes for the first deploy. Render then gives you an address like `https://command-tower-ab12.onrender.com`. That's your site.

### 3. Play

Open your link, type your name at the top, and click **Start table**. Then click **Copy invite link** and send it to your friends. Everyone picks a deck, and the host clicks **Start game**.

### Good to know about free hosting

- **Sleeping.** A free Render site goes to sleep after 15 minutes with nobody connected. The first visit after that takes about a minute to wake it up. A game in progress keeps it awake.
- **Restarts.** Games live in the server's memory, but players' browsers hold a sealed copy, so a restart (for example, when you push a change) brings each table straight back. The copies are sealed with a key from the `TABLE_SECRET` environment variable, or Render's service id if that isn't set. `/api/health` shows `"restore": "survives restarts"` when this is working.
- **Decks are stored in each player's browser,** so a restart never loses them. Import your decks on the device you'll play on.
- **Paid plan.** For an always-on site with no wake-up wait, Render's paid plan works with no code changes.

## Run it on your own computer

You need [Node.js](https://nodejs.org) 18 or newer.

```
npm install
npm start
```

Then open http://localhost:3000. Friends on the same Wi-Fi can join at `http://<your computer's local IP>:3000`.

- `npm run dev` starts the site with made-up placeholder cards, so it works without internet access.
- `npm test` runs the automated tests for the server, including a real restart in the middle of a game.

## Mana Curve connection

Command Tower reads decks from Mana Curve's Supabase project. The address and publishable key are built in (`server/index.js`). To point at a different project, set the `MANA_CURVE_SUPABASE_URL` and `MANA_CURVE_SUPABASE_KEY` environment variables on Render. The publishable key is meant to be public; Mana Curve's row-level security keeps every account's decks private. In `npm run dev`, a stand-in account is available: `test@manacurve.app` / `password123`.

## Controls

| Action | How |
|---|---|
| Tap or untap | Click a card on your battlefield |
| Move cards | Drag them to any zone. Shift-drop on your library puts cards on the bottom. Alt-drop on the battlefield plays them face down |
| Select several | Drag across empty battlefield, or Shift-click |
| Play a card or cast your commander | Double-click it |
| Card and zone menus | Right-click (tap or long-press on touch screens) |
| Point at a card or player | A, then click the target (Esc cancels) |
| Attach an Aura or Equipment | Right-click it → Attach to…, then click the creature |
| Add or remove a +1/+1 counter | + / − |
| Draw / untap all / shuffle / end turn | D / U / S / E |
| Tap, flip or copy the card under the mouse | T / F / C |
| Send the card under the mouse to graveyard, exile or hand | G / X / H |
| Chat | Enter |

On phones, turn the screen sideways. Tapping a card opens its menu.

## Renaming the site

The name "Command Tower" appears in `public/index.html` (the page title), `public/js/lobby.js` (the header and footer) and `public/js/decks.js` (a footer). Change it there, and swap `public/favicon.svg` for your own icon.

## How it's built

- `server/index.js` — the web server, the card and deck API, and realtime connections (Express and Socket.IO)
- `server/game.js` — tables, seats and the game itself. Every action is checked on the server, and each player gets their own view with hidden cards removed
- `server/decks.js` — decklist parsing, Moxfield and Archidekt links, and precons from MTGJSON
- `server/cards.js` — Scryfall lookups with a polite request queue and a cache
- `server/snapshots.js` — sealing and opening the table snapshots that bring games back after a restart
- `public/` — the website: plain JavaScript modules with no build step

## Credits

Card data and images come from [Scryfall](https://scryfall.com). The Inter and Newsreader fonts are included under the SIL Open Font License (see `public/fonts`). Precon decklists come from [MTGJSON](https://mtgjson.com). Command Tower is unofficial Fan Content permitted under the Wizards of the Coast Fan Content Policy. It is not approved or endorsed by Wizards. Portions of the materials used are property of Wizards of the Coast. ©Wizards of the Coast LLC.
