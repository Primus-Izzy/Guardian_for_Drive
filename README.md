# Guardian for Drive

**Author:** [Isreal Oyarinde](https://github.com/Primus-Izzy)

## 1. Summary

This Google Sheets add-on provides a powerful tool for auditing and managing file permissions across a user's Google Drive. It helps identify and fix common security risks, such as publicly shared files, over-shared folders, and orphaned documents. The add-on will provide a clear and actionable report within a Google Sheet, allowing users to quickly assess and remediate permission issues. This tool is designed to be privacy-first, running entirely within the user's Google account using Apps Script.

## 2. Core Features

*   **Permission Scan:** Scan a selected Google Drive folder (or the entire Drive) and list all files and their sharing permissions. The walk is breadth-first and explicitly bounded: a file cap, a folder-depth cap of 8, and a wall-clock budget under the Apps Script 6-minute limit. If any bound is reached, the scan reports itself as **truncated**, names the reason, and lists the folders it never reached so you can finish the audit by scanning them directly. A partial scan is never presented as a complete one.
*   **Risk Scoring:** Automatically identify and flag potential risks:
    *   Files shared publicly ("Anyone with the link can view/edit").
    *   Files shared with external users (outside the user's domain) — see the note below.
    *   Files with too many editors.
*   **Interactive Dashboard:** Display the audit results in a Google Sheet with clear and actionable information.
*   **Guarded Remediation:** Fix common permission issues (remove public links, downgrade editors to viewers, remove external users). Select the rows you want in an audit sheet and choose **Guardian for Drive → Fix Permissions**. Every one of these changes is destructive and has **no undo**, so Guardian first computes the exact list of access it would revoke and shows it in a confirmation dialog; nothing is changed until you approve that list. A batch shows one dialog covering every file in it.
*   **Email Notifications:** Option to email file owners to request justification for broad sharing permissions.

### External-sharing classification requires a domain

Guardian can only call a collaborator "external" if it knows which domain is internal. `Session.getActiveUser().getEmail()` returns an empty string in consumer accounts and in several trigger contexts, and a personal `gmail.com` address has no organisation domain at all.

In either case Guardian **switches the external-sharing check off and says so in the scan result** rather than flagging every single collaborator as external. To enable the check, set your organisation domain in **Guardian Settings → Scan Settings → Organisation Domain**. Public-link and editor-count risks are still detected regardless.

## 3. Technical Stack

*   **Backend:** Google Apps Script, utilizing the Drive Advanced Service (`Drive` API).
*   **Frontend:** The primary interface will be the Google Sheet itself. A sidebar built with HTML Service will be used for initiating scans and configuring settings.
*   **Data Storage:** The audit report will be stored in the user's Google Sheet. Add-on settings will be stored using the `PropertiesService`.

## 4. Implementation Roadmap

### Phase 1: Scanner and Report (MVP)
*   Create a sidebar UI to allow the user to select a folder to scan.
*   Use the `Drive` Advanced Service to recursively list files and their permissions.
*   Write the results to a new sheet in the active spreadsheet. The report should include file name, path, owner, and a list of editors and viewers.
*   Implement basic risk scoring to flag publicly shared files.

### Phase 2: Bulk Fixes
*   Add functionality to the report sheet to allow for bulk remediation. This could be done by adding a "Fix" button next to each identified risk.
*   Implement Apps Script functions to modify file permissions using the `Drive` API (e.g., `file.setSharing()`, `file.removeEditor()`).

### Phase 3: Scheduled Audits
*   Allow users to schedule automatic, recurring audits (e.g., weekly, monthly).
*   Use time-based triggers in Apps Script to run the audit in the background.
*   Send an email summary of the audit results to the user.

### Phase 4: Policies and Exemptions
*   Allow users to define custom policies for sharing (e.g., "No files in this folder should be shared publicly").
*   Implement an exemption mechanism to allow users to mark certain files or shares as acceptable, so they don't show up in future audit reports.

## 5. Market and Competition

*   **Target Audience:** Google Workspace administrators, security-conscious teams, and individuals with a large number of files in Google Drive.
*   **Key Competitors:** While there are some third-party tools that offer similar functionality, there is a gap in the market for a simple, free, and privacy-focused add-on that works directly within Google Sheets.
*   **Competitive Advantage:**
    *   **Free and Privacy-First:** No external servers or data sharing.
    *   **Integrated Workflow:** Users can audit and remediate permissions without leaving Google Sheets.
    *   **Actionable Insights:** The tool provides clear and actionable recommendations.

## 6. Go-To-Market Strategy

*   **Positioning:** "Your free, personal security guard for Google Drive."
*   **Distribution:** Publish on the Google Workspace Marketplace.
*   **Content:** Write blog posts and create videos on topics like "How to find all your publicly shared files in Google Drive" and "The importance of regular permission audits."

## 7. Technical Feasibility and Quotas

*   The application is technically feasible using the `Drive` Advanced Service in Google Apps Script.
*   **Quotas to consider:**
    *   **Drive API usage:** The number of Drive API calls is limited. The script should be designed to be efficient and to handle potential rate limiting by using `Utilities.sleep()`.
    *   **Script runtime:** For very large Drive accounts, the script might time out. The user should be able to scan specific folders to limit the scope of the audit.
    *   **Email quota:** If using email notifications, the Gmail daily sending limit should be considered.