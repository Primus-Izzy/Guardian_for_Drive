# Changelog

## 1.1.0 - 2026-12-08

Built on the owner's latest version. Details, with the owner's line numbers, are in [TESTING.md](TESTING.md).

### Fixed

- Scans started from the sidebar failed as soon as one risky file was found (the result contained dates, which `google.script.run` cannot deliver); the server now writes the report and returns a plain summary.
- Fix Permissions never worked on Guardian's own reports (it looked for the header in row 1; the report's header is in row 6).
- Fixes act only on what the confirmation listed: people shared during the confirmation, rows hidden by a filter, the owner and your own access are left alone; link sharing that changed meanwhile is not touched; at most 25 items per confirmation.
- "Change editors to viewers" no longer downgrades you, and fixes that take access away are refused if your own email cannot be read; "Remove external collaborators" no longer calls `removeViewer` on editors; the false warning that turning off link sharing removes named collaborators is gone; an item with nothing to change asks nothing.
- Reports and the history export never clear a sheet Guardian did not write (a sheet is reused only when it carries Guardian's title); file names that look like formulas are written as text.
- Scans never look complete when they are not: folders below the depth limit, the folder a scan stopped in, folders not reached and folders that could not be opened are listed in the summary and as `NOT SCANNED` rows; items whose sharing cannot be read are `NOT CHECKED`, not safe; My Drive is opened with `getRootFolder`.
- "Perform risk analysis" could switch the analysis off and make every audit report zero issues; "Include shared files" did nothing. The first is removed, the second is now "Include files owned by other people" and works.
- Public and externally shared folders are counted in the Public and External figures.
- Scheduled audits: saving or removing a schedule deleted your scheduled audits in every other spreadsheet; one editor's schedule overwrote another's; midnight became 9 AM; the hour was in the script's time zone. Each user now has one schedule per spreadsheet, whose trigger ID is stored and is the only trigger replaced or deleted, at the hour chosen in the spreadsheet's time zone.
- Scheduled summaries used `GmailApp` with a scope it does not accept (they failed); they are sent with `MailApp` to the schedule's owner, and failures are reported (Scheduler "Last run" and email).
- Settings were shared by every editor, written on read and not validated; they are now per user and validated.
- Every scan (sidebar, Quick Drive Scan, Audit Report, schedule) is recorded in the history, under a lock.
- Dates use the spreadsheet's time zone everywhere (report, sheet names, history, email, Scheduler).
- Sidebar: messages about incomplete scans and errors stay on screen, every failure shows the server's reason, the progress, results and errors are scrolled into view, folder IDs are no longer put into inline handlers, the fake progress bar is replaced by real elapsed time, the UTF-8 byte order mark and the ignored `setWidth(400)` are removed.
- The report's Type column shows readable names (Google Docs, PDF, Word, Image, Folder) instead of MIME types.

### Added

- Paste a folder link in the sidebar or the Scheduler to scan or schedule any folder, not just top-level ones.
- Detailed reports that list every file checked (sidebar option and setting), File ID and Fix Status columns in the report, and a Fix Status entry for every change made.
- Audit Report menu item runs a real audit of My Drive with your saved settings (it was an alert).
- The Scheduler shows the time zone, whether email summaries are on, and the last run.
- Unit tests (24) and browser flow tests.

### Changed

- The sidebar's scan options start from your saved Settings; the Fix Permissions prompt accepts 1, 2 or 3.
- Manifest: `script.send_mail` replaces `gmail.send`; time zone `Etc/UTC`. The restricted `drive` scope is kept and documented.
- About and README describe what the add-on actually does.

### Removed

- The public server functions `createAuditSheet`, `fixFilePermissions`, `bulkFixPermissions`, `previewPermissionFix` and `previewBulkPermissionFix` (fixes could be applied without a confirmation from the browser), and `deleteScheduledAuditTriggers`.
- "Perform risk analysis" (sidebar and Settings), the unused settings keys, `include`, `getVersion` and `BATCH_SIZE`.

## 1.0.0

Original release.
