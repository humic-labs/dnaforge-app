# Chat about a coordinate file

Start the desktop preview with its development fixtures mounted. Open a local coordinate file, choose **Ask Agent** in its protein viewer, and press Enter with an empty question. The inline conversation should contain the structure attachment. Opening the conversation should leave the source folder untouched.

Run the check on an isolated preview with the Files panel open. It uses the bundled 1L63 coordinate file and leaves the conversation open for inspection.

```sh
node apps/desktop/scripts/structure-chat-journey.mjs --out "$HOME/DNAForge-proof/structure-chat"
```
