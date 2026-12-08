# Guardian for Drive

Audit the sharing of your Google Drive files from Google Sheets: find public links and outside collaborators, and fix them after seeing exactly what will change.

**Author:** [Isreal Oyarinde](https://github.com/Primus-Izzy) · **Repository:** https://github.com/Primus-Izzy/Guardian_for_Drive · **Website:** https://primus-izzy.github.io/Guardian_for_Drive/

## Features

- **Security scan** of a folder (pick one of your top-level folders or paste any folder link) or of all of My Drive, with a scan size of 100 to 2000 files. Every file and folder is checked for:
  - **High risk**: anyone with the link, or anyone on the web, can open it;
  - **Medium risk**: shared with people outside your organisation's domain, or more than 10 editors;
  - **Low risk**: shared with more than 20 people.
- **Honest results**: a scan stops at the file limit, eight folder levels or about 4.5 minutes, and then says so. Every folder it did not fully scan is listed (with a link) so you can scan it next; items whose sharing could not be read are shown as *Not checked*, never as safe.
- **Report sheet** in your spreadsheet for every scan: a summary (time in the spreadsheet's time zone, counts, whether the scan was complete) and one row per item with its risk, reasons, location, owner, sharing, collaborators, dates, link, ID and a Fix Status column. Optionally list every file checked, not only risky ones. Guardian never clears a sheet it did not write.
- **Fix Permissions** on rows you select in a report: turn off link sharing, change editors to viewers, or remove collaborators outside your domain. Guardian first shows the exact access that would be removed and changes nothing until you answer Yes; it then changes only what it showed you, skips hidden rows, keeps your own access and the owner's, handles up to 25 items at a time and records each change in the Fix Status column. There is no undo.
- **Quick Drive Scan** of the first 100 files of My Drive, and **Audit Report** of My Drive with your saved settings, from the menu.
- **Scheduled audits** (daily, weekly or monthly, at an hour in the spreadsheet's time zone) of a folder of your choice, each writing a dated report and, if you want, emailing you a summary.
- **Scan history**: the last 20 scans of the spreadsheet in the sidebar, and on a sheet.
- **Settings** of your own (they apply wherever you use Guardian): default scan size, include files owned by other people, detailed reports, email summaries, and your organisation domain.

External sharing can only be judged when Guardian knows your organisation's domain. It uses the domain of your Google account, or the one you set in Settings; with a personal account (gmail.com and similar) and no domain set, that check is switched off and every scan says so, rather than calling every collaborator external.

## Install

**Google Workspace Marketplace:** coming soon.

### Try it from source

**(a) Without any tools**

1. Create a new Google Sheets spreadsheet.
2. Open **Extensions > Apps Script**.
3. For each file in [`src/`](src/), create a file with the same name in the Apps Script editor and paste its contents: `Code.gs` (script file) and `Sidebar.html`, `Scheduler.html`, `Settings.html` (HTML files, entered without `.html`).
4. Open **Project Settings**, tick **Show "appsscript.json" manifest file in editor**, then replace the contents of `appsscript.json` with [`src/appsscript.json`](src/appsscript.json).
5. Save, then reload the spreadsheet. The Guardian for Drive menu appears under **Extensions**.

**(b) With clasp**

```bash
npm install
npm run deploy -- login     # sign in to Google once
npm run deploy -- setup     # creates the Apps Script project and .clasp.json
npm run deploy -- push      # uploads src/
```

Then, in the Apps Script editor (`npm run deploy -- open`), choose **Deploy > Test deployments > Install** and open a spreadsheet to try it. Scheduled audits do not run in test deployments; use the copy-and-paste install to try them.

## Usage

1. **Extensions > Guardian for Drive > Open Security Scanner.**
2. Choose a folder in the list (or **My Drive (Root)**), or paste a folder link. Pick the scan size and options, then **Start Security Scan**. **Quick Scan** checks the first 100 files of My Drive.
3. The sidebar shows the counts and any warning (for example that the scan stopped early), and the report sheet opens in the spreadsheet. If folders were not scanned, paste their links from the report and scan them.
4. To fix sharing, select one or more rows of a report and choose **Extensions > Guardian for Drive > Fix Permissions**. Type 1 (turn off link sharing), 2 (change editors to viewers) or 3 (remove collaborators outside your domain), read the list of what will be removed, and answer Yes or No.
5. **Schedule Audit** sets up a regular audit of a folder; **Settings** holds your defaults and organisation domain; **History** in the sidebar writes the scan history to a sheet.

## Permissions

| Scope | Why |
|---|---|
| `https://www.googleapis.com/auth/drive` | Read the sharing settings and collaborators of the files and folders you scan, and change them when you confirm a fix. This is a **restricted** scope: it lets Guardian see and change all your Drive files. Guardian only reads the folders you choose and only changes sharing you confirm, but no narrower Google scope allows auditing files Guardian did not create. |
| `https://www.googleapis.com/auth/spreadsheets.currentonly` | Write the report and history sheets in the spreadsheet where you use the add-on, and read the rows you select for Fix Permissions. It cannot open any other spreadsheet. |
| `https://www.googleapis.com/auth/script.container.ui` | Show the menu, the sidebar and the Settings and Scheduler dialogs inside Google Sheets. |
| `https://www.googleapis.com/auth/script.send_mail` | Email you the summary of a scheduled audit, from your account (Apps Script's mail service). It cannot read your Gmail. |
| `https://www.googleapis.com/auth/script.scriptapp` | Create and remove the time-driven trigger of your scheduled audit. |
| `https://www.googleapis.com/auth/userinfo.email` | Read your email address to work out your organisation's domain, to tell which files you own and to send you the audit summary. |

## Privacy

Guardian runs entirely in your Google account. The reports, the scan history (last 20 scans) and the Fix Status entries are written to your spreadsheet, so anyone you share the spreadsheet with can see the file names, links and collaborators in them. Your settings and your schedule are stored in your own user properties; the history is stored in the spreadsheet's document properties. Sharing is only changed when you confirm a fix. The only email Guardian sends is the scheduled audit summary, to you. Guardian calls no external service, loads no third-party scripts, fonts or trackers and collects no analytics.

## Development

```bash
npm install
npm test          # static checks, runtime smoke tests and unit tests (node:test)
npm run test:ui   # renders the sidebar and dialogs in headless Chromium (needs: npx playwright install chromium)
npm run check     # readable static-check report
```

Layout:

- `src/` - the add-on: `Code.gs` (server), `Sidebar.html`, `Scheduler.html`, `Settings.html`, `appsscript.json`
- `test/` - unit tests (`guardian_for_drive.test.mjs`) plus the generic static and smoke tests
- `test-ui/` - browser tests: the generic click-through (`ui.test.mjs`) and the scripted main flows (`guardian_for_drive-flows.test.mjs`)
- `tools/` - static checker, Apps Script mock runtime, UI harness and clasp deploy helper
- `specs/` - original design notes; they describe a larger system (policies, exemptions, emailing file owners) than this add-on implements

See [TESTING.md](TESTING.md) for the test report and [CHANGELOG.md](CHANGELOG.md) for changes.

## Contributing

Issues and pull requests are welcome on GitHub: https://github.com/Primus-Izzy/Guardian_for_Drive. Please run `npm test` and `npm run test:ui` before opening a pull request.

## License

MIT. See [LICENSE](LICENSE).
