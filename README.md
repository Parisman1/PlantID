# Plant ID

A small web app for your phone: point the camera at a plant and it tells you what it is, using the free [Pl@ntNet](https://plantnet.org) identification API.

- **Live mode**: point the camera at a plant, hold still for a moment, and its name appears over the camera view. No shutter needed
- Photo mode: take or pick photos when you want more control
- Tag each photo as leaf, flower, fruit or bark (or leave it on Auto)
- Add up to 5 photos of the same plant to sharpen the match
- Best match with confidence, lookalikes, Pl@ntNet reference photos, and links to GBIF, Wikipedia and Plants of the World
- A log of your finds, kept on your phone
- Installs to your home screen and opens like an app

No build step, no server, no dependencies: it's plain HTML, CSS and JavaScript. Your API key is never in this code. You paste it into the app once and it stays on your phone.

## Setup

### 1. Host it on GitHub Pages

In this repository go to **Settings → Pages**, set **Source** to **Deploy from a branch**, pick **main** and **/ (root)**, and save. After a minute the app is live at:

```
https://<your-username>.github.io/<repo-name>/
```

GitHub Pages is free for public repositories. A private repository needs a paid GitHub plan for Pages.

### 2. Get a Pl@ntNet API key

1. Create a free account at [my.plantnet.org](https://my.plantnet.org) and open your API key settings.
2. Tick **Expose my API key**. Without this, Pl@ntNet rejects every request that comes from a website.
3. Under **Authorized domains**, add your Pages address with `https://` and no path or trailing slash, for example `https://your-username.github.io`. The app's Settings screen shows the exact value to copy.
4. Save, and copy your API key.

The authorized-domain setting is what keeps your key safe to use in a browser: Pl@ntNet only accepts it from the sites you list.

### 3. Open it on your phone

Open the Pages address, paste your key into the Settings screen that appears, and allow camera access when asked.

To install it: on iPhone, tap **Share → Add to Home Screen** in Safari. On Android, tap **Install** in the app's header or **Add to Home screen** in Chrome's menu.

## Live mode

Live is on by default (the **Live** button next to the shutter). While it's on, the app looks at the viewfinder five times a second and asks Pl@ntNet only when:

- the phone has been held steady for about a second,
- the view has enough detail and light (blank walls, sky and dark pockets are skipped),
- the view is clearly different from the last one it identified, and
- at least 3.5 seconds have passed since the last request.

Each request counts against your daily Pl@ntNet allowance, so Live also pauses itself after 12 automatic requests with no tap on the screen, until you tap to resume. The shutter button asks straight away. Confident matches (40% or more) are saved to your finds, but not the same plant twice within 10 minutes.

Turn Live off to use photo mode: the shutter takes a picture, and you can add up to 5 photos of different parts of the same plant (leaf, flower, fruit, bark) for a better match.

All these limits are in the `LIVE` settings at the top of `app.js`. They are first guesses, so adjust them if Live feels too eager or too slow on your phone.

## How it works

| File | What it does |
| --- | --- |
| `index.html` | The page: viewfinder, controls, results, finds, settings |
| `styles.css` | Styles, light and dark |
| `app.js` | Camera, Live mode, calls to Pl@ntNet, results, the finds log (IndexedDB), settings (localStorage) |
| `sw.js` | Service worker: keeps the app itself available offline. Identifying always needs a connection |
| `manifest.webmanifest`, `icons/` | Home-screen name and icons |

Each identification is one `POST` to `https://my-api.plantnet.org/v2/identify/all` with the photos and their plant-part tags. The daily count of identifications left, which Pl@ntNet reports with every answer, is shown in the header and resets at midnight UTC.

To try it on your computer, run `python3 -m http.server 8000` in this folder, open `http://localhost:8000`, and add `http://localhost:8000` to your key's authorized domains.

## Notes

- Identifications can be wrong. Never eat a wild plant based on an app.
- Pl@ntNet's terms apply to your use of its API. Check them at my.plantnet.org if you ever plan to share the app beyond personal use.
