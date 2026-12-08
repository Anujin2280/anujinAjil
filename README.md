# Inkwell Scanlation Studio

Inkwell is a Next.js, React, Tailwind and Konva editor with a FastAPI cleanup engine adapted from Koma Studio. The editor opens to an empty project. Add images to start a chapter, or import several chapter folders at once.

## Run locally

Install Node.js 20 or later and Python 3.10 or later. The model installer downloads and checksum-verifies approximately 275 MiB of ONNX weights. Model inference runs locally on CPU and needs no API key.

```sh
npm ci
python -m venv .venv
.venv/bin/python -m pip install -r backend/requirements.txt
.venv/bin/python -m backend.install_models
.venv/bin/python -m uvicorn backend.main:app --host 127.0.0.1 --port 8011
```

In a second terminal, run `npm run dev` and open `http://localhost:3000`. For production, use `npm run build` followed by `npm start`. Set `SCAN_ENGINE_URL` when the engine runs at a different address, or `INKWELL_MODEL_DIR` to use a different weights directory.

## Host a private workspace

Deploy the included Dockerfile as one web service on a container host with persistent disk support, such as Render. Mount a persistent disk at `/var/data` and run a single instance. The container serves Next.js on the host's assigned `PORT`. FastAPI listens on loopback inside the container. The image downloads and verifies the ONNX models during its build.

1. Run `bash scripts/hash-password.sh` to generate a hash for the initial Inkwell password for `anujinanuk11@gmail.com`. Set `INKWELL_ACCOUNTS_JSON` in the hosting settings to a JSON object containing that address and its hash, for example `{"anujinanuk11@gmail.com":"<generated hash>"}`. An existing configuration can retain its approved accounts alongside the admin address.
2. In the host's environment settings, set `NEXTAUTH_URL` to the exact site origin and `NEXTAUTH_SECRET` to a random value of at least 32 characters. For example, generate one with `openssl rand -hex 32`. See `.env.example` for the full settings.
3. Sign in as `anujinanuk11@gmail.com` and open **Бүртгэл** in the editor's upper-right corner to manage accounts. **Нууц үг солих** changes the admin's own Inkwell password after checking the current password. The admin can add accounts, reset their Inkwell passwords, and revoke access. Account changes are saved in `accounts.json` on the persistent disk. The service reads that file once it exists and uses `INKWELL_ACCOUNTS_JSON` to initialize accounts before the first saved change. Back up the file with the projects. Revoking access or changing a password ends that account's existing sessions.
4. Each approved address signs in with its own Inkwell password. Inkwell opens the most recently saved project or an empty workspace for a new account. Use **Project → My projects** to switch projects or create another, and use **Буцах** to return to the project you were editing. Import an existing `.inkwell.json` through **Project → Open project** to bring older work online. Wait for **Saved online** before switching devices. Use **Гарах** in the editor to sign out. When the admin revokes access, open pages for that account return to sign-in.

The hosted service checks account ownership for each project and image request. The login allowlist also applies to existing sessions. **Saved online** means the project and its images are on the persistent disk. Save a copy from the editor before reloading a project if another device has saved it first. Keep backups of the persistent disk. Local mode still uses browser storage when private mode is off.

## Workflow

- Add or drop images. Files within each batch are sorted by filename with numeric ordering and processed one at a time. **AI Clean** processes the current page. Cleanup and merge progress are shown in the status bar. Its menu can process pages that have not been checked and turn off automatic cleaning on import for large batches. Original files and lossless edited pages stay as browser blobs during editing. The filmstrip uses smaller previews.
- **Wand** selects nearby dialogue lettering. **Heal** retouches ink along a stroke that reaches a speech bubble. By default both stay inside speech bubbles. Select **Artwork / SFX** with either tool to retouch artwork, logos, or sound effects manually. In this mode, Heal reconstructs the area you paint over and Wand selects nearby lettering. AI Clean still uses dialogue protection. **Brush** paints the selected color anywhere on the image at original resolution. It starts with white paint.
- Use **Add chapter folders** to choose a parent folder and check the chapters to import. Choose another folder to queue chapters from a different location, or drop multiple folders into Inkwell together. The checked folders are imported as one batch. Use the chapter menu above the filmstrip to switch chapters. Drag thumbnails or use the earlier/later buttons to reorder pages within a chapter. **Delete all pages** clears every chapter’s images in one action. **Undo** restores the pages. Deleting all pages asks for confirmation.
- Import and **AI Clean** check consecutive pages for a balloon continuing across the seam. Matching pages are merged before cleanup. Use **Merge cut bubbles** to check and merge pages without cleaning. A merge can use up to three source images. Page stacking uses the original pixel grid and lossless PNG. Use **Undo** to restore separate pages.
- Use **Region** to draw a text box. Drag a box to move it and its lower-right handle to resize it. Use **Rotation** and **Tilt** to transform the selection and **Regions** to activate or deactivate boxes. Stroke width starts at 8 px. Use 0 for no stroke.
- Import UTF-8 TXT with one translation per line, CSV with a `translation`, `translated`, `text` or `sentence` column (or a headerless first column), or JSON with an array of strings or objects with `translation`, `text` or `sentence`. Imports fill active Bubble, Narration, and Other regions in page and region order. One file imports into the current chapter. For several chapters, select all translation files at once and use the corresponding chapter folder name for each file (for example, `Chapter 02.txt` for `Chapter 02`). The engine adds regions top-to-bottom and right-to-left within a row.
- **Preview translation import** shows the proposed region for each line before applying. Select a region to locate it on the image. Drag regions or use the arrow buttons to change reading order within a page. Leave a gap when a region has no translation, or set aside a line with no matching region. Waiting lines can fill gaps in the preview and are stored for new regions. **Apply import** commits the mapping and reading order together and supports Undo.
- **QA** checks active regions for missing translations, overflowing text, and boxes that cross a page edge after rotation or tilt. Filter by chapter or issue and select a result to open it in the editor.
- Use **Review** to edit and mark regions as reviewed across all chapters or filter to one chapter. To generate draft translations, set `INKWELL_TRANSLATION_URL` to the Chat Completions endpoint of an OpenAI-compatible vision model with JSON output, and set `INKWELL_TRANSLATION_MODEL` to its model identifier before starting FastAPI. Set `INKWELL_TRANSLATION_KEY` if the service requires authentication. **Translate empty regions** sends only the selected original lettering crops to that service and fills empty active regions. The target language defaults to Mongolian.
- Import a TTF, OTF, WOFF or WOFF2 font to apply it throughout the project. Use **Apply to all bubbles** to copy typography settings from the current bubble. Translation text can include Монгол кирилл, including Ө, Ү and Ё.
- The current workspace saves automatically in the browser and restores on reload. Completed pages from an ongoing cleanup are saved as they finish. Save and open portable project JSON from **Project**. Saved projects embed images, project fonts and regions. **Export** offers the current page as PNG, the current chapter as ZIP, or all chapters as a ZIP with separate chapter folders. Click **Download file** when it is ready.

The engine runs neural balloon detection and lettering segmentation before cleanup. A local background color restores flat areas. LaMa reconstructs textured areas. Only masked pixels are replaced. Low-confidence or unrecognized bubbles may be skipped. SFX printed inside a balloon depends on the model's classification of the lettering. Cleanup accepts images up to 35 MiB and 40 megapixels. A PNG without text overlays is copied byte for byte. Composited pages use lossless PNG at the original displayed resolution. Browser compositing can normalize color profiles and discard source metadata.

## Third-party components

- [Koma Studio](https://github.com/klaus-2/koma-studio) MIT-licensed contour extraction and bubble mask decoder. [Source notice](backend/koma/LICENSE).
- [Comic Text and Bubble Detector](https://huggingface.co/ogkalu/comic-text-and-bubble-detector) supplies the quantized dialogue and free-text layout model used in Koma's CPU detector.
- [Manga109 balloon segmentation](https://huggingface.co/mednasserallah/manga109-segmentation-bubble-onnx) supplies the YOLO balloon masks. See the model card and its embedded Ultralytics export metadata for the model terms.
- [Comic Text Mask](https://huggingface.co/DeWoke/comic-text-mask-onnx) supplies the lettering segmenter.
- [LaMa FP32](https://huggingface.co/Carve/LaMa-ONNX) supplies the inpainting model.


### Speech bubbles, narration and logos

AI Clean can place a region in each lobe of a linked bubble. Select an existing region and use **Split linked bubbles** to fit the detected lobes, or use **Split with two clicks** to pick their centers. Choose the center that should keep the current translation first. Use **Escape** to cancel and **Undo** to restore the original region. The region controls also allow splitting top to bottom, splitting side by side, or drawing a second region.

With **Clean box**, choose **Narration**, then tightly drag around the narration lettering. Cleanup uses the lettering mask inside the box and creates an active text region at the restored location. Choose **Logo** for a watermark or logo. For extremely faint lettering, **Restore whole box** reconstructs the selected rectangle, including its artwork. Leave it off for glyph-only restoration. Both options require a manually drawn selection. Global AI Clean still works on speech balloons.

Choose **Bubble font** and **Narration font** in Typography before importing translations. Each active region uses its type’s font for imported lines. Use **AI Clean** on the current page or **AI recheck all pages** to look for remaining text inside speech bubbles.


### Phone access

The authenticated Cloud preview can be opened on a phone while the Cloud environment is running. For continuous personal access, run Next.js and the FastAPI engine on an always-on machine, and serve Next.js over private HTTPS, such as Tailscale Serve. Connect the phone and the machine to your own private network using your account. Keep the FastAPI port on loopback. Save a project file to move in-progress work between devices.

On the host, after both app services are running, start the private HTTPS endpoint:

```sh
tailscale serve --bg 3000
tailscale serve status
```

Open the HTTPS URL shown by Serve from Safari or Chrome with Tailscale connected. Keep the host and both app services running for access away from home.
