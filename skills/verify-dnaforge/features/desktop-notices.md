# Desktop notices across relaunch

Use a disposable profile. Keep the same profile and workspace for both launches
in each case, and record the app version and process ID on each launch. Capture
the first notice, the click, and the result after starting a new process.

## Release updates

1. Launch a released version with a new profile. The app should open without an
   update announcement.
2. Upgrade to a release with published release notes and open the same profile.
   Confirm the announcement names the new version. Click its close button and
   quit the app.
3. Reopen the same version. Confirm the workspace opens without repeating the
   announcement. Repeat when upgrading to the next release with published notes.
4. For a profile from before the SQLite migration, repeat with its original
   `.last-seen-version` file. After the first upgraded launch, the
   `last_seen_release_version` setting in the profile's SQLite database should
   contain the running version.

## Usage analytics

Use a build with a configured telemetry destination. A loopback destination is
sufficient for a development run. Exercise the opt-in prompt in a European time
zone, using a separate fresh profile for each gesture.

1. Close the prompt using **×**. Quit and reopen. Confirm the prompt stays
   dismissed and analytics remains off.
2. Repeat with **Share**. Confirm sharing stays enabled after reopening and
   neither analytics notice appears. Repeat with **Don't share** and confirm
   sharing stays disabled.
3. Leave the prompt untouched in a fresh profile, quit, and reopen. Confirm the
   prompt returns and sharing remains off.
4. In an opt-out region, click the informational notice's **×** or its **Click
   to dismiss** surface. Reopen and confirm it stays dismissed.
5. Reuse a profile with that acknowledgment and a current default sharing grant
   in an opt-in region. Confirm the **Share** / **Don't share** prompt appears
   and analytics remains off until **Share** is chosen. A prior notice
   acknowledgment must not act as an explicit sharing choice.

Read `analytics_banner_seen` and `analytics_consent` in the isolated profile's
SQLite database. The former records acknowledgment. The latter records the
consent decision. Closing the opt-in prompt must leave analytics disabled.

## Mac download opens

Use a disposable profile with a current explicit **Share** choice. Compile the
desktop with `DNAFORGE_DISTRIBUTION=official`. The source app sends these
receipts only to an explicitly configured IPv4 loopback receiver. The community
distribution skips them.

1. Close the disposable app. Run
   `node apps/desktop/scripts/check-mac-download-open.mjs /absolute/path/to/profile`.
   For a translated Intel Electron runtime, pass its absolute `Electron.app`
   path as a second argument.
2. Launch the compiled app on that profile with the printed `DIAGNOSTICS_URL`
   in its environment. Deliver the printed cold-open URL through macOS
   LaunchServices. Target the task's Electron bundle explicitly with
   `open -g -n -a "$bundle" -u "$url"`, supplying the normal source-launch
   environment and app entry, plus `--user-data-dir=$profile` in `--args`.
   Use the background launcher policy. With `WAYPOINT_TEST=1`, use
   `--waypoint-test=1` to skip default protocol registration. The `--e2e`
   renderer mode actively revokes consent on startup.
3. The receiver checks the two fields against the link and profile, delivers
   malformed and repeated links through LaunchServices, then verifies the
   already-running process reported the same pair exactly once more.
4. Also exercise a second explicitly consented profile with the same link,
   a receiver outage across restart, and revocation with a pending receipt.
   Record architecture, whether the binary ran under translation, the app source,
   and the receiver used. Installer and signed-release qualification require
   their own runs.

## Invitation to talk

Use an isolated official development build with `WAYPOINT_WEB_BASE_URL` set
to an HTTP receiver on 127.0.0.1 with an explicit port. Use a local mailbox
or a receiver that accepts a synthetic six-digit code. Keep usage sharing
off and use a new profile for each branch.

1. Open a local document manually twice. Confirm there is no invitation or
   contact request. Advance the renderer clock by one calendar day, then open
   another document manually. Check that the invitation appears without taking
   focus. Choose **No thanks**, keep working and relaunch. It must stay hidden.
2. Repeat with a fresh profile and select **I'm interested**. Verify the blank
   email field and unchecked permission box. Enter a synthetic address. Check
   that **Send code** requires permission. Inspect the local request for the
   exact installation ID and work summary. No document details should leave.
3. Reject one code. The form must stay open and allow a retry. Accept the next
   code and check that the confirmation appears and survives as a suppressed
   invitation on relaunch. Check analytics and replay for the absence of the
   email and code.
4. Repeat with a synthetic signed-in account. Check the prefilled email, blank
   checkbox and authenticated requests. Switching accounts must remove the
   old form. Check that a community build never offers the invitation.
