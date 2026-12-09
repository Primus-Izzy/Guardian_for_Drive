# Publishing Guardian for Drive on the Google Workspace Marketplace

This guide takes Guardian for Drive from this repository to a public listing on the
[Google Workspace Marketplace](https://workspace.google.com/marketplace). Steps 1 to 3 are done once
per Google account; the rest once per add-on. Google's reference:
[Publish an add-on](https://developers.google.com/workspace/add-ons/how-tos/publish-add-on-overview),
[Configure the Marketplace SDK](https://developers.google.com/workspace/marketplace/enable-configure-sdk),
[Create a store listing](https://developers.google.com/workspace/marketplace/create-listing).

**OAuth verification needed:** yes, restricted-scope verification: besides the demo video, Google requires an independent third-party security assessment (paid, renewed every 12 months) because of `https://www.googleapis.com/auth/drive`.
Check the classification Google shows for each scope on the consent screen's Data Access page; it is authoritative.

## 1. Prepare your computer (once)

1. Install [Node.js](https://nodejs.org) 22 or later and [Git](https://git-scm.com).
2. Turn on the Apps Script API for your Google account: <https://script.google.com/home/usersettings>.
3. In this folder: `npm install`, then `npm run deploy -- login` (opens a browser to sign in).

## 2. Website and domain (once for all add-ons)

The listing needs a homepage, privacy policy, terms of service and support URL. They are already
written for Guardian for Drive and served by GitHub Pages:

| Page | URL |
|---|---|
| Homepage | https://primus-izzy.github.io/Guardian_for_Drive/ |
| Privacy policy | https://primus-izzy.github.io/Guardian_for_Drive/privacy.html |
| Terms of service | https://primus-izzy.github.io/Guardian_for_Drive/terms.html |
| Support | https://github.com/Primus-Izzy/Guardian_for_Drive/issues |

They are published from the `Primus-Izzy.github.io` repository (Settings > Pages > Deploy from
branch `main`, folder `/`). For the OAuth consent screen, Google must see that you own the domain:
in [Google Search Console](https://search.google.com/search-console) add the URL-prefix property
`https://primus-izzy.github.io/`, choose *HTML file* verification, and put the downloaded file in `publish/site-extra/` of
the GSheet-Addons repository (the website is rebuilt from that repository each time it is published,
so a file committed straight to `Primus-Izzy.github.io` would be removed). Once the website has been
published again with the file, press Verify. One verification covers all add-ons.

## 3. Create the Apps Script project

```bash
npm run deploy -- setup
npm run deploy -- push
```

`setup` creates a standalone Apps Script project called "Guardian for Drive" and writes `.clasp.json`
(keep it; it is ignored by git). To try the add-on before publishing: `npm run deploy -- open`, then
in the Apps Script editor **Deploy > Test deployments > Install**, open any spreadsheet and use
**Extensions > Guardian for Drive**.

## 4. Google Cloud project

1. In the [Google Cloud console](https://console.cloud.google.com/projectcreate) create a project
   named `guardian-for-drive`. Note its **project number** (Dashboard).
   Publishing needs this *standard* project; the default one Apps Script creates cannot be used.
2. In the Apps Script editor: **Project Settings > Google Cloud Platform (GCP) Project > Change
   project**, paste the project number, and confirm.

## 5. OAuth consent screen (Google Auth Platform)

In the Cloud console open **Google Auth Platform** (formerly *OAuth consent screen*):

- **Branding**: App name `Guardian for Drive` (50 characters max, must not contain "Google"); user support
  email; app logo `docs/assets/logo-120.png`; app homepage, privacy policy and terms links from the
  table above; authorized domain `primus-izzy.github.io`; developer contact email.
- **Audience**: User type **External**, then **Publish app** so the status is *In production* (an app
  left in *Testing* or set to *Internal* is a common rejection reason).
- **Data access**: add exactly these scopes (the same list as `src/appsscript.json`):

| Scope | What users see | Justification to paste |
|---|---|---|
| `https://www.googleapis.com/auth/spreadsheets.currentonly` | View and manage the spreadsheet you use the add-on in | Writes the report and scan history sheets in the spreadsheet where the add-on is used, and reads the report rows the user selects for Fix Permissions. It cannot access any other spreadsheet. |
| `https://www.googleapis.com/auth/drive` | See, edit, create, and delete all of your Google Drive files | Reads the sharing settings, owner and collaborators of the files and folders in the folder the user chooses to scan, lists the user's folders for the folder picker, and, only after the user confirms the exact list in Fix Permissions, turns off link sharing or removes collaborators on the items the user selected. The add-on audits files it did not create, which drive.file cannot reach, and drive.readonly cannot change sharing. |
| `https://www.googleapis.com/auth/script.send_mail` | Send email as you | Emails the user the summary of a scheduled audit, from the user's own account, through Apps Script's mail service. The add-on cannot read any mail. |
| `https://www.googleapis.com/auth/script.scriptapp` | Allow the add-on to run when you are not present (triggers) | Creates and removes the single time-driven trigger of the user's scheduled audit for this spreadsheet. |
| `https://www.googleapis.com/auth/script.container.ui` | Display and run third-party web content in prompts and sidebars inside Google applications | Shows the Guardian for Drive menu, the sidebar and the Settings and Scheduler dialogs inside Google Sheets. |
| `https://www.googleapis.com/auth/userinfo.email` | See your primary Google Account email address | Reads the user's email address to work out the organisation domain (to tell outside collaborators from colleagues), to tell which files the user owns and to send the scheduled audit summary to the user. |

- **Verification**: submit the app for verification. Record a short screen video (unlisted YouTube
  link) that shows installing Guardian for Drive, the consent screen with the scopes above, and each feature
  that uses them; Google then contacts you about the security assessment for the restricted scope(s).
  You can configure the Marketplace listing while verification is pending, but cannot publish until
  it is approved.

## 6. Google Workspace Marketplace SDK

1. **APIs & Services > Library**: enable **Google Workspace Marketplace SDK**.
2. Create a version to publish:
   ```bash
   npm run deploy -- release "Guardian for Drive 1.1.0"
   ```
   It prints the **Script ID** and **version number**.
3. Marketplace SDK > **App Configuration**:
   - App visibility: **Public**. This choice is permanent.
   - Installation settings: Individual + Admin install.
   - App integration: **Google Workspace add-on > Editor add-on > Sheets add-on**: enter the Script
     ID and the version number.
   - OAuth scopes: the same scopes as in step 5.
   - Developer information: name, website `https://primus-izzy.github.io/Guardian_for_Drive/`, email.
4. Marketplace SDK > **Store Listing**:

| Field | Value |
|---|---|
| App name | Guardian for Drive |
| Short description (200 characters max) | Scan a Drive folder for public links and outside collaborators, get a report sheet, and remove risky sharing after confirming exactly what will change. Scheduled audits included. |
| Detailed description | the `description` text in `marketplace.json` (copy below) |
| Category | Administration & management |
| Application icon 128x128 | `docs/assets/icon-128.png` |
| Application icon 32x32 | `docs/assets/icon-32.png` |
| Card banner 220x140 | `docs/assets/banner-220x140.png` |
| Screenshots (1280x800) | `docs/assets/screenshot-1.png`; add real screenshots from your own spreadsheets too |
| Terms of service URL | https://primus-izzy.github.io/Guardian_for_Drive/terms.html |
| Privacy policy URL | https://primus-izzy.github.io/Guardian_for_Drive/privacy.html |
| Support URL | https://github.com/Primus-Izzy/Guardian_for_Drive/issues |

Detailed description to paste:

```text
Guardian for Drive checks who can open your Google Drive files, from a Google Sheets spreadsheet. Choose one of your folders, paste a folder link or pick all of My Drive, and Guardian checks every file and folder in it for links that anyone can open, collaborators outside your organisation, files with many editors and files shared very widely.

Every scan writes a report sheet: a summary with the counts and whether the scan was complete, then one row per risky item with its risk level, the reasons, its location, owner, sharing settings, collaborators, dates and link. A scan stops at the size you choose (100 to 2000 files), at eight folder levels or after about 4.5 minutes, and then says so: every folder it did not finish is listed with its link so you can scan it next, and items whose sharing cannot be read are marked Not checked, never safe.

To fix sharing, select rows in a report and choose Fix Permissions: turn off link sharing, change editors to viewers, or remove collaborators outside your domain. Guardian first lists exactly which access would be removed and changes nothing until you answer Yes. It then changes only what it listed, keeps your own access and the owner's, handles up to 25 items at a time and records each change in the report. There is no undo, so the confirmation is the safeguard.

Scheduled audits run daily, weekly or monthly at an hour in the spreadsheet's time zone, write a dated report and can email you a summary. The last 20 scans are kept in the scan history.

To read and change the sharing of files it did not create, Guardian needs Google's full Drive permission. It only reads the folders you scan and only changes sharing you confirm. It works only in the spreadsheet you open it in, never clears a sheet it did not write, calls no outside service and collects no analytics.

Features:
- Scan a folder (from your folders or a pasted link) or all of My Drive, 100 to 2000 files at a time
- Flags links anyone can open, collaborators outside your organisation, many editors and very wide sharing
- A report sheet for every scan: risk, reasons, location, owner, sharing, collaborators, dates and link
- Honest results: folders not fully scanned are listed with links, unreadable items are marked Not checked
- Fix Permissions on selected rows: turn off link sharing, change editors to viewers or remove outside collaborators
- Every fix is previewed and needs a Yes; only the listed access is removed and your own and the owner's access are kept
- Up to 25 items per confirmation, with a Fix Status column recording each change
- Scheduled daily, weekly or monthly audits in the spreadsheet's time zone, with an optional email summary
- Scan history of the last 20 scans in the sidebar and on a sheet
- Personal settings: default scan size, files owned by others, detailed reports and your organisation domain
- Never clears a sheet it did not create; file names that look like formulas are stored as text

How to use:
1. Open a spreadsheet and choose Extensions > Guardian for Drive > Open Security Scanner.
2. Pick a folder in the list (or My Drive), or paste a folder link, choose the scan size and click Start Security Scan. Quick Scan checks the first 100 files of My Drive.
3. Read the counts and any warning in the sidebar and the report sheet that opens. If folders are listed as NOT SCANNED, paste their links and scan them next.
4. To fix sharing, select report rows and choose Extensions > Guardian for Drive > Fix Permissions, type 1, 2 or 3, read the list of access that will be removed and answer Yes or No.
5. Optionally use Schedule Audit for a regular audit with an email summary, and Settings for your defaults and organisation domain.

Guardian for Drive is free and open source: https://github.com/Primus-Izzy/Guardian_for_Drive
```

5. Press **Publish**. Google reviews the listing (and the OAuth verification if needed) and emails
   you the result.

## 7. Releasing updates

```bash
npm test && npm run test:ui
npm run deploy -- release "What changed"
```

Then change the version number on the Marketplace SDK **App Configuration** page and save. Do not
create a new *deployment* for updates; editor add-ons are published by version number.
