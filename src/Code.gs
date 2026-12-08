/**
 * Guardian for Drive - Google Drive Security Auditing Tool
 * Author: Isreal Oyarinde
 * 
 * A Google Sheets add-on that audits and manages file permissions
 * across Google Drive to identify and fix security risks.
 */

// Global constants
const GUARDIAN_VERSION = '1.1.0';
const MAX_FILES_PER_SCAN = 1000;
// The scan sizes offered in the sidebar and in Settings. Anything else is refused.
const SCAN_SIZES = [100, 500, 1000, 2000];
// Hard cap on folder recursion. Drive trees can be arbitrarily deep (and shortcuts
// can make them effectively cyclic), so the scan never descends past this.
const MAX_FOLDER_DEPTH = 8;
// Apps Script kills executions at 6 minutes. Stop well before that and report the
// scan as truncated rather than dying mid-way with no result.
const SCAN_TIME_BUDGET_MS = 4.5 * 60 * 1000;
// Domains where "everyone outside my domain is external" is meaningless.
const CONSUMER_EMAIL_DOMAINS = [
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com',
  'yahoo.com', 'icloud.com', 'me.com', 'aol.com', 'proton.me', 'protonmail.com'
];
const RISK_LEVELS = {
  HIGH: 'HIGH',
  MEDIUM: 'MEDIUM',
  LOW: 'LOW',
  NONE: 'NONE'
};
// Report rows for items whose sharing could not be read, and for folders a scan never reached.
const NOT_CHECKED = 'NOT CHECKED';
const NOT_SCANNED = 'NOT SCANNED';

// Audit report sheets. The title in A1 marks a sheet Guardian wrote; a sheet without it is never
// cleared or reused, whatever its name.
const AUDIT_TITLE = 'DRIVE SECURITY AUDIT SUMMARY';
const AUDIT_HEADER_ROW = 6;
const AUDIT_HEADERS = [
  'Risk Level', 'File Name', 'Location', 'Type', 'Owner', 'Risk Reasons',
  'Sharing Access', 'Sharing Permission', 'Public', 'External Access', 'External Users',
  'Editors Count', 'Viewers Count', 'Total Shared Users',
  'Created Date', 'Last Updated', 'File URL', 'File ID', 'Fix Status'
];
const HISTORY_SHEET = 'Drive Scan History';
const HISTORY_HEADERS = ['When', 'Folder', 'Files scanned', 'Folders scanned', 'Risky', 'Public', 'Shared outside', 'Complete', 'Report sheet', 'Folder ID'];
// The history sheet written by version 1.0, recognised as Guardian's own.
const LEGACY_HISTORY_HEADERS = ['When', 'Files scanned', 'Folders scanned', 'Risky', 'Public', 'Shared outside', 'Folder ID'];
const HISTORY_LIMIT = 20;

// Fixing permissions: at most this many items per confirmation, so every change can be read.
const FIX_ACTIONS = ['remove_public', 'restrict_to_view', 'remove_external'];
const FIX_LABELS = {
  remove_public: 'turn off link sharing',
  restrict_to_view: 'change editors to viewers',
  remove_external: 'remove collaborators outside your domain'
};
const MAX_FIX_ITEMS = 25;
const MAX_CONFIRMATION_LENGTH = 6000;

// Property keys. Settings and schedules belong to the user (user properties); the scan history
// belongs to the spreadsheet that holds the reports (document properties).
const SETTINGS_KEY = 'guardian_user_settings';
const SCHEDULE_KEY_PREFIX = 'guardian_schedule_';
const LEGACY_SCHEDULE_KEY = 'guardian_schedule_config';
const HISTORY_KEY = 'guardian_scan_history';
const SCHEDULE_HANDLER = 'runScheduledAudit';
const WEEK_DAYS = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];
const DEFAULT_SETTINGS = {
  maxFilesPerScan: 500,
  includeSharedFiles: true,
  includeNoRiskFiles: false,
  emailNotifications: true,
  // Blank means "not configured": external-sharing classification stays off
  // rather than flagging every collaborator. See resolveUserDomain().
  organizationDomain: ''
};

/**
 * Creates the menu when the spreadsheet is opened
 */
function onOpen() {
  try {
    const ui = SpreadsheetApp.getUi();
    ui.createAddonMenu()
      .addItem('Open Security Scanner', 'openSecurityScanner')
      .addItem('Quick Drive Scan', 'quickDriveScan')
      .addSeparator()
      .addItem('Audit Report', 'generateAuditReport')
      .addItem('Fix Permissions', 'openPermissionFixer')
      .addSeparator()
      .addItem('Schedule Audit', 'openScheduler')
      .addItem('Settings', 'openSettings')
      .addSeparator()
      .addItem('About', 'showAbout')
      .addToUi();
  } catch (error) {
    console.error('Error creating menu:', error);
  }
}

/**
 * Opens the main security scanner sidebar (sidebars are always 300 px wide).
 */
function openSecurityScanner() {
  try {
    const html = HtmlService.createHtmlOutputFromFile('Sidebar')
      .setTitle('Guardian - Security Scanner');
    SpreadsheetApp.getUi().showSidebar(html);
  } catch (error) {
    console.error('Error opening security scanner:', error);
    SpreadsheetApp.getUi().alert('Error opening security scanner. Please try again.');
  }
}

/**
 * Performs a quick scan of the first 100 files of the user's Drive and writes the
 * "Quick Scan Results" sheet.
 */
function quickDriveScan() {
  const ui = SpreadsheetApp.getUi();
  try {
    SpreadsheetApp.getActiveSpreadsheet().toast('Checking the sharing of the first 100 files in My Drive...', 'Guardian for Drive', 10);
    const outcome = runScanToSheet_('root', { maxFiles: 100 }, 'Quick Scan Results');
    if (!outcome.success) {
      ui.alert('Quick Scan Failed', outcome.error, ui.ButtonSet.OK);
      return;
    }
    ui.alert('Quick Scan Complete',
      outcome.message + scanCaveatBlock_(outcome) +
      '\n\nQuick scan checks the first 100 files only. Use the Security Scanner for larger scans or a single folder.',
      ui.ButtonSet.OK);
  } catch (error) {
    console.error('Error in quick scan:', error);
    ui.alert('Quick Scan Failed', 'Error performing quick scan: ' + error.message, ui.ButtonSet.OK);
  }
}

/**
 * Audit Report menu item: audits all of My Drive with the user's saved settings and writes the
 * "Drive Security Audit" sheet.
 */
function generateAuditReport() {
  const ui = SpreadsheetApp.getUi();
  try {
    const settings = getUserSettings();
    SpreadsheetApp.getActiveSpreadsheet().toast('Auditing My Drive (up to ' + settings.maxFilesPerScan + ' files). This can take a few minutes...', 'Guardian for Drive', 15);
    const outcome = runScanToSheet_('root', scanOptionsFromSettings_(settings), 'Drive Security Audit');
    if (!outcome.success) {
      ui.alert('Audit Report', 'The audit failed: ' + outcome.error, ui.ButtonSet.OK);
      return;
    }
    ui.alert('Audit Report', outcome.message + scanCaveatBlock_(outcome), ui.ButtonSet.OK);
  } catch (error) {
    console.error('Error generating audit report:', error);
    ui.alert('Audit Report', 'The audit failed: ' + error.message, ui.ButtonSet.OK);
  }
}

/**
 * Sidebar entry point: scans a folder (the selected one, a pasted folder link or ID, or "root"),
 * writes the report sheet and the history entry, and returns a plain summary.
 *
 * @param {string} target - Folder ID, folder link, or 'root'
 * @param {Object} options - { maxFiles, includeShared, includeAll, quick }
 * @return {Object} Plain summary for the sidebar (no Date objects)
 */
function runSecurityScan(target, options) {
  try {
    const settings = options || {};
    const baseName = settings.quick ? 'Quick Security Scan' : 'Security Scan ' + formatStamp_(new Date(), 'yyyy-MM-dd');
    return runScanToSheet_(settings.quick ? 'root' : target, {
      maxFiles: settings.quick ? 100 : settings.maxFiles,
      includeShared: settings.includeShared,
      includeAll: settings.includeAll
    }, baseName);
  } catch (error) {
    console.error('Error running security scan:', error);
    return { success: false, error: error.message };
  }
}

/**
 * Scans, writes the report sheet, records the scan in the history and returns the summary.
 */
function runScanToSheet_(target, options, baseName) {
  const result = scanDriveFolder(target, options);
  if (!result.success) {
    return { success: false, error: result.error };
  }
  const written = writeAuditSheet_(result, baseName);
  saveScanToHistory_(result, written.sheetName);
  return summarizeScan_(result, written);
}

/**
 * Determines the domain to treat as "internal" for external-sharing analysis.
 *
 * Session.getActiveUser().getEmail() returns an empty string in consumer accounts
 * and in several trigger contexts. Previously that produced userDomain === '' and
 * every single collaborator was flagged "external" — pure false alarms. Now the
 * classification is switched off and the reason is reported instead.
 *
 * @return {Object} { domain, available, notice }
 */
function resolveUserDomain() {
  let configured = '';
  try {
    const settings = getUserSettings();
    configured = String((settings && settings.organizationDomain) || '')
      .trim().toLowerCase().replace(/^@/, '');
  } catch (settingsError) {
    configured = '';
  }

  if (configured) {
    return { domain: configured, available: true, notice: '' };
  }

  const email = currentUserEmail_();

  const atIndex = email.indexOf('@');
  if (!email || atIndex === -1) {
    return {
      domain: '',
      available: false,
      notice: 'Your account email is not available to this script (this happens with consumer accounts and inside triggers), ' +
        'so files cannot be classified as internally or externally shared. Set your organisation domain in Guardian Settings to enable that check.'
    };
  }

  const domain = email.substring(atIndex + 1).toLowerCase();
  if (CONSUMER_EMAIL_DOMAINS.indexOf(domain) !== -1) {
    return {
      domain: '',
      available: false,
      notice: 'You are signed in with a personal ' + domain + ' account, which has no organisation domain. ' +
        'Every collaborator would otherwise be reported as "external", so that check is switched off. ' +
        'Set your organisation domain in Guardian Settings to enable it.'
    };
  }

  return { domain: domain, available: true, notice: '' };
}

/**
 * The signed-in user's email address, lower case, or '' when Apps Script does not provide it.
 * Inside a time-driven trigger the effective user is the person who created the trigger.
 */
function currentUserEmail_() {
  let email = '';
  try {
    email = Session.getActiveUser().getEmail() || '';
  } catch (emailError) {
    email = '';
  }
  if (!email) {
    try {
      email = Session.getEffectiveUser().getEmail() || '';
    } catch (effectiveError) {
      email = '';
    }
  }
  return String(email).trim().toLowerCase();
}

/**
 * Scans a Drive folder and returns security analysis. Returns plain data only (dates as ISO
 * strings), so it can also be called through google.script.run.
 *
 * @param {string} folderId - Folder ID, folder link, or 'root' for My Drive
 * @param {Object} options - { maxFiles, includeShared, includeAll }
 */
function scanDriveFolder(folderId, options = {}) {
  try {
    const settings = normalizeScanOptions_(options);
    const rootFolder = openFolder_(folderId);
    const deadline = Date.now() + settings.timeBudgetMs;

    const domainInfo = resolveUserDomain();
    const me = currentUserEmail_();

    const results = {
      success: true,
      files: [],
      filesScanned: 0,
      foldersScanned: 0,
      riskyFiles: 0,
      highRisk: 0,
      mediumRisk: 0,
      lowRisk: 0,
      publicFiles: 0,
      externallyShared: 0,
      notChecked: 0,
      skippedNotOwned: 0,
      scanDate: new Date().toISOString(),
      folderId: rootFolder.getId(),
      folderName: isRootTarget_(folderId) ? 'My Drive' : rootFolder.getName(),
      maxFiles: settings.maxFiles,
      maxDepth: settings.maxDepth,
      includeShared: settings.includeShared,
      includeAll: settings.includeAll,
      truncated: false,
      truncationReason: '',
      pendingFolders: [],
      pendingFolderIds: [],
      domainClassificationAvailable: domainInfo.available,
      domainNotice: domainInfo.notice,
      ownershipNotice: ''
    };

    if (!settings.includeShared && !me) {
      settings.includeShared = true;
      results.includeShared = true;
      results.ownershipNotice = 'Your email address is not available to this script, so Guardian cannot tell which files are yours: files owned by other people were included.';
    }

    scanFolderTree(rootFolder, results, {
      maxFiles: settings.maxFiles,
      maxDepth: settings.maxDepth,
      deadline: deadline,
      includeShared: settings.includeShared,
      includeAll: settings.includeAll,
      me: me
    }, domainInfo.domain);

    return results;

  } catch (error) {
    console.error('Error scanning Drive folder:', error);
    return {
      success: false,
      error: error.message
    };
  }
}

/**
 * Validates scan options. Scan sizes outside SCAN_SIZES are refused; the depth and time budget
 * can only be lowered (tests use that), never raised.
 */
function normalizeScanOptions_(options) {
  const source = options || {};
  const maxFiles = source.maxFiles === undefined || source.maxFiles === null || source.maxFiles === '' ?
    MAX_FILES_PER_SCAN : Number(source.maxFiles);
  if (SCAN_SIZES.indexOf(maxFiles) === -1) {
    throw new Error('Choose a scan size of ' + SCAN_SIZES.join(', ') + ' files.');
  }
  const depth = Number(source.maxDepth);
  const budget = Number(source.timeBudgetMs);
  return {
    maxFiles: maxFiles,
    maxDepth: Number.isInteger(depth) && depth >= 1 ? Math.min(depth, MAX_FOLDER_DEPTH) : MAX_FOLDER_DEPTH,
    timeBudgetMs: isFinite(budget) && source.timeBudgetMs !== undefined && source.timeBudgetMs !== null ?
      Math.max(0, Math.min(budget, SCAN_TIME_BUDGET_MS)) : SCAN_TIME_BUDGET_MS,
    includeShared: source.includeShared !== false,
    includeAll: source.includeAll === true
  };
}

function isRootTarget_(target) {
  const text = String(target == null ? '' : target).trim();
  return text === '' || text === 'root';
}

/**
 * Turns a folder link, a folder ID or 'root' into a folder ID.
 */
function resolveFolderId_(target) {
  const text = String(target == null ? '' : target).trim();
  const fromUrl = text.match(/\/folders\/([-\w]{10,})/) || text.match(/[?&]id=([-\w]{10,})/);
  if (fromUrl) return fromUrl[1];
  if (/^[-\w]{10,}$/.test(text)) return text;
  throw new Error('"' + text + '" is not a Google Drive folder link or ID. In Google Drive, right-click the folder, choose Share > Copy link and paste the link.');
}

/**
 * Opens the folder to scan. 'root' (or nothing) is My Drive.
 */
function openFolder_(target) {
  if (isRootTarget_(target)) return DriveApp.getRootFolder();
  const folderId = resolveFolderId_(target);
  try {
    return DriveApp.getFolderById(folderId);
  } catch (error) {
    throw new Error('Could not open the folder ' + folderId + '. Check the link, and that you can open the folder in Google Drive.');
  }
}

/**
 * Walks the folder tree breadth-first within explicit bounds: a file cap, a folder
 * depth cap and a wall-clock budget. When a bound is hit the scan stops and reports
 * `truncated` plus the folders it never reached (or only partly scanned), so it can be
 * finished by scanning those folders directly rather than silently dying at the
 * 6-minute limit. Folders below the depth cap are reported the same way.
 */
function scanFolderTree(rootFolder, results, limits, userDomain) {
  const scannedIds = new Set();
  const rootId = rootFolder.getId();
  const queue = [{ folder: rootFolder, id: rootId, depth: 0, path: results.folderName || rootFolder.getName() }];
  const beyondDepth = [];
  const unopened = [];
  const unlisted = [];
  const reasons = [];
  let partlyScanned = null;
  scannedIds.add(rootId);

  const stop = function(reason) {
    results.truncated = true;
    if (reasons.indexOf(reason) === -1) reasons.push(reason);
  };

  while (queue.length > 0) {
    if (results.filesScanned >= limits.maxFiles) {
      stop(`Reached the ${limits.maxFiles}-file scan limit.`);
      break;
    }
    if (Date.now() > limits.deadline) {
      stop('Reached the scan time budget before finishing.');
      break;
    }

    const current = queue.shift();

    let files;
    try {
      files = current.folder.getFiles();
    } catch (folderError) {
      console.warn('Error opening folder:', current.id, folderError);
      unopened.push(current);
      continue;
    }

    results.foldersScanned++;

    // Analyze folder permissions
    inspectItem_(current.folder, true, current.path, results, limits, userDomain);

    // Scan files in current folder
    let interrupted = false;
    while (files.hasNext()) {
      if (results.filesScanned >= limits.maxFiles) {
        stop(`Reached the ${limits.maxFiles}-file scan limit.`);
        interrupted = true;
        break;
      }
      if (Date.now() > limits.deadline) {
        stop('Reached the scan time budget before finishing.');
        interrupted = true;
        break;
      }

      const file = files.next();
      const fileId = file.getId();

      if (scannedIds.has(fileId)) {
        continue; // Skip already scanned files (files can live in several folders)
      }

      scannedIds.add(fileId);
      results.filesScanned++;
      inspectItem_(file, false, current.path, results, limits, userDomain);
      // No Utilities.sleep here: DriveApp calls are already synchronous and rate
      // limited by the service; sleeping only spent the 6-minute budget doing nothing.
    }

    if (interrupted) {
      // Its remaining files were never looked at. Its subfolders are still listed below, so each
      // can be scanned on its own.
      partlyScanned = current;
    }

    // Queue subfolders; those past the depth cap are reported, not silently dropped.
    let subfolders = null;
    try {
      subfolders = current.folder.getFolders();
    } catch (subfolderError) {
      console.warn('Error listing subfolders:', current.id, subfolderError);
      unlisted.push(current);
    }
    while (subfolders && subfolders.hasNext()) {
      const subfolder = subfolders.next();
      const subfolderId = subfolder.getId();
      if (scannedIds.has(subfolderId)) continue;
      scannedIds.add(subfolderId);
      const entry = { folder: subfolder, id: subfolderId, depth: current.depth + 1, path: current.path + ' / ' + subfolder.getName() };
      if (entry.depth > limits.maxDepth) {
        beyondDepth.push(entry);
      } else {
        queue.push(entry);
      }
    }

    if (interrupted) break;
  }

  // Anything not fully scanned is listed rather than pretending the scan covered the whole tree.
  const pending = [];
  if (partlyScanned) pending.push(describePendingFolder_(partlyScanned, 'Only partly scanned'));
  queue.forEach(entry => pending.push(describePendingFolder_(entry, 'Not reached')));
  beyondDepth.forEach(entry => pending.push(describePendingFolder_(entry, `Deeper than ${limits.maxDepth} folder levels`)));
  unopened.forEach(entry => pending.push(describePendingFolder_(entry, 'Could not be opened')));
  unlisted.forEach(entry => pending.push(describePendingFolder_(entry, 'Its subfolders could not be listed')));
  if (beyondDepth.length > 0) stop(`Reached the folder depth limit (${limits.maxDepth} levels below the scanned folder).`);
  if (unopened.length > 0) stop(`${unopened.length} folder(s) could not be opened.`);
  if (unlisted.length > 0) stop(`The subfolders of ${unlisted.length} folder(s) could not be listed.`);
  if (pending.length > 0 && reasons.length === 0) stop('Scan stopped with folders still queued.');

  results.truncationReason = reasons.join(' ');
  results.pendingFolders = pending;
  results.pendingFolderIds = pending.map(entry => entry.id);
}

function describePendingFolder_(entry, reason) {
  let url = '';
  try {
    url = entry.folder.getUrl();
  } catch (error) {
    url = '';
  }
  return { id: entry.id, path: entry.path, url: url, reason: reason };
}

/**
 * Analyzes one file or folder and adds it to the results when it carries a risk (or when every
 * scanned file is listed).
 */
function inspectItem_(item, isFolder, location, results, limits, userDomain) {
  try {
    let owner = null;
    if (!limits.includeShared) {
      owner = ownerEmail_(item);
      if (owner && owner.toLowerCase() !== limits.me) {
        results.skippedNotOwned++;
        return;
      }
    }

    const analysis = analyzeFilePermissions(item, userDomain);
    if (!analysis.checked) results.notChecked++;
    if (analysis.isPublic) results.publicFiles++;
    if (analysis.hasExternalAccess) results.externallyShared++;

    const risky = analysis.checked && analysis.riskLevel !== RISK_LEVELS.NONE;
    if (risky) {
      results.riskyFiles++;
      if (analysis.riskLevel === RISK_LEVELS.HIGH) results.highRisk++;
      else if (analysis.riskLevel === RISK_LEVELS.MEDIUM) results.mediumRisk++;
      else results.lowRisk++;
    }
    if (analysis.checked && !risky && !limits.includeAll) return;

    if (owner === null) owner = ownerEmail_(item);
    results.files.push({
      id: item.getId(),
      name: item.getName(),
      type: isFolder ? 'Folder' : friendlyType_(item.getMimeType()),
      location: location,
      url: item.getUrl(),
      owner: owner || 'Unknown',
      created: isoDate_(item.getDateCreated()),
      lastUpdated: isoDate_(item.getLastUpdated()),
      riskLevel: analysis.checked ? analysis.riskLevel : NOT_CHECKED,
      riskReasons: analysis.riskReasons,
      isPublic: analysis.isPublic,
      hasExternalAccess: analysis.hasExternalAccess,
      externalUsers: analysis.externalUsers,
      sharingAccess: analysis.sharingAccess,
      sharingPermission: analysis.sharingPermission,
      editors: analysis.editors,
      viewers: analysis.viewers,
      totalSharedUsers: analysis.totalSharedUsers
    });
  } catch (error) {
    results.notChecked++;
    console.warn('Error analyzing item:', error);
  }
}

function ownerEmail_(item) {
  try {
    const owner = item.getOwner();
    return owner ? String(owner.getEmail() || '') : '';
  } catch (error) {
    return '';
  }
}

function isoDate_(value) {
  return Object.prototype.toString.call(value) === '[object Date]' && !isNaN(value.getTime()) ? value.toISOString() : '';
}

function friendlyType_(mimeType) {
  const names = {
    'application/vnd.google-apps.document': 'Google Docs',
    'application/vnd.google-apps.spreadsheet': 'Google Sheets',
    'application/vnd.google-apps.presentation': 'Google Slides',
    'application/vnd.google-apps.form': 'Google Forms',
    'application/vnd.google-apps.drawing': 'Google Drawings',
    'application/vnd.google-apps.script': 'Apps Script',
    'application/vnd.google-apps.shortcut': 'Shortcut',
    'application/pdf': 'PDF',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'Word',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'Excel',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'PowerPoint',
    'application/zip': 'ZIP'
  };
  const type = String(mimeType || '');
  const families = { image: 'Image', video: 'Video', audio: 'Audio', text: 'Text' };
  return names[type] || families[type.split('/')[0]] || type || 'File';
}

/**
 * Analyzes file permissions and determines risk level
 */
function analyzeFilePermissions(file, userDomain) {
  try {
    const analysis = {
      checked: true,
      riskLevel: RISK_LEVELS.NONE,
      riskReasons: [],
      isPublic: false,
      hasExternalAccess: false,
      externalUsers: [],
      sharingAccess: 'PRIVATE',
      sharingPermission: 'NONE',
      editors: [],
      viewers: [],
      totalSharedUsers: 0
    };

    // Get sharing details
    const sharingAccess = file.getSharingAccess();
    const sharingPermission = file.getSharingPermission();

    analysis.sharingAccess = sharingAccess.toString();
    analysis.sharingPermission = sharingPermission.toString();

    // Check for public sharing
    if (sharingAccess === DriveApp.Access.ANYONE ||
        sharingAccess === DriveApp.Access.ANYONE_WITH_LINK) {
      analysis.isPublic = true;
      analysis.riskLevel = RISK_LEVELS.HIGH;
      analysis.riskReasons.push(publicReason_(sharingAccess, sharingPermission));
    }

    // Get editors and viewers
    try {
      const editors = file.getEditors();
      const viewers = file.getViewers();

      analysis.editors = editors.map(user => user.getEmail());
      analysis.viewers = viewers.map(user => user.getEmail());
      analysis.totalSharedUsers = editors.length + viewers.length;

      // Check for external access. Only meaningful when an internal domain is known;
      // with no domain every collaborator would be flagged external (false alarms).
      if (userDomain) {
        const allUsers = [...analysis.editors, ...analysis.viewers];
        analysis.externalUsers = allUsers.filter(userEmail => isExternalEmail_(userEmail, userDomain));
        if (analysis.externalUsers.length > 0) {
          analysis.hasExternalAccess = true;
          if (analysis.riskLevel === RISK_LEVELS.NONE) {
            analysis.riskLevel = RISK_LEVELS.MEDIUM;
          }
          analysis.riskReasons.push(`Shared with ${analysis.externalUsers.length} external user(s)`);
        }
      } else {
        analysis.externalCheckSkipped = true;
      }

      // Check for too many editors
      if (analysis.editors.length > 10) {
        if (analysis.riskLevel === RISK_LEVELS.NONE) {
          analysis.riskLevel = RISK_LEVELS.MEDIUM;
        }
        analysis.riskReasons.push(`Too many editors (${analysis.editors.length})`);
      }

      // Check for large sharing scope
      if (analysis.totalSharedUsers > 20) {
        if (analysis.riskLevel === RISK_LEVELS.NONE) {
          analysis.riskLevel = RISK_LEVELS.LOW;
        }
        analysis.riskReasons.push(`Shared with many users (${analysis.totalSharedUsers})`);
      }

    } catch (permissionError) {
      // User might not have permission to see sharing details
      console.warn('Cannot access sharing details for file:', file.getName());
    }

    return analysis;

  } catch (error) {
    console.error('Error analyzing file permissions:', error);
    // Never report an item whose sharing could not be read as safe.
    return {
      checked: false,
      riskLevel: RISK_LEVELS.NONE,
      riskReasons: ['Sharing could not be read: ' + error.message],
      isPublic: false,
      hasExternalAccess: false,
      externalUsers: [],
      sharingAccess: 'UNKNOWN',
      sharingPermission: 'UNKNOWN',
      editors: [],
      viewers: [],
      totalSharedUsers: 0
    };
  }
}

function isExternalEmail_(email, domain) {
  const address = String(email || '').toLowerCase();
  return address.indexOf('@') !== -1 && !address.endsWith('@' + domain);
}

function publicReason_(access, permission) {
  const verb = permission === DriveApp.Permission.EDIT ? 'edit' :
    permission === DriveApp.Permission.COMMENT ? 'comment on' : 'view';
  return access === DriveApp.Access.ANYONE ?
    'Public on the web: anyone can find and ' + verb + ' it' :
    'Anyone with the link can ' + verb + ' it';
}

/**
 * Writes an audit report sheet. Reuses a sheet of that name only when Guardian wrote it (its A1
 * holds the report title); otherwise the first free "<name> (2)", "<name> (3)"... is used, so a
 * sheet of the user's own is never cleared.
 *
 * @return {Object} { sheetName, rows, pending }
 */
function writeAuditSheet_(result, baseName) {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  const target = reportSheet_(spreadsheet, baseName, isGuardianAuditSheet_);
  const sheet = target.sheet;

  sheet.clear();
  sheet.setConditionalFormatRules([]);
  sheet.setFrozenRows(0);

  const width = AUDIT_HEADERS.length;
  const dataRows = result.files.map(auditRow_);
  const pendingRows = (result.pendingFolders || []).map(pendingRow_);
  const body = dataRows.concat(pendingRows);

  // Set up headers and data rows
  sheet.getRange(AUDIT_HEADER_ROW, 1, body.length + 1, width).setValues([AUDIT_HEADERS].concat(body));
  const headerRange = sheet.getRange(AUDIT_HEADER_ROW, 1, 1, width);
  headerRange.setFontWeight('bold');
  headerRange.setBackground('#4285f4');
  headerRange.setFontColor('white');

  if (body.length > 0) {
    const createdColumn = AUDIT_HEADERS.indexOf('Created Date') + 1;
    sheet.getRange(AUDIT_HEADER_ROW + 1, createdColumn, body.length, 2).setNumberFormat('yyyy-mm-dd hh:mm');
    // Apply conditional formatting for risk levels
    applyRiskFormatting(sheet, AUDIT_HEADER_ROW + 1, body.length);
  }

  // Auto-resize columns to the data before the summary is added above it.
  sheet.autoResizeColumns(1, width);

  // Add summary at the top
  sheet.getRange(1, 1, AUDIT_HEADER_ROW - 1, width).setValues(auditSummaryRows_(result, dataRows.length, width));
  sheet.getRange(1, 1).setFontWeight('bold').setFontSize(14);
  sheet.getRange(3, 3).setFontColor('#c62828');
  sheet.getRange(3, 5).setFontColor('#ef6c00');
  sheet.getRange(3, 7).setFontColor('#f57f17');
  sheet.getRange(1, 1, 4, 8).setBorder(true, true, true, true, true, true);
  if (result.truncated) sheet.getRange(5, 1).setFontColor('#c62828').setFontWeight('bold');

  // Freeze the summary and the header row
  sheet.setFrozenRows(AUDIT_HEADER_ROW);

  return { sheetName: target.name, rows: dataRows.length, pending: pendingRows.length };
}

function auditRow_(file) {
  return [
    file.riskLevel,
    sheetText_(file.name),
    sheetText_(file.location),
    sheetText_(file.type),
    sheetText_(file.owner),
    sheetText_(file.riskReasons.join('; ')),
    file.sharingAccess,
    file.sharingPermission,
    file.isPublic ? 'YES' : 'NO',
    file.hasExternalAccess ? 'YES' : 'NO',
    sheetText_((file.externalUsers || []).join(', ')),
    file.editors.length,
    file.viewers.length,
    file.totalSharedUsers,
    file.created ? new Date(file.created) : '',
    file.lastUpdated ? new Date(file.lastUpdated) : '',
    sheetText_(file.url),
    sheetText_(file.id),
    ''
  ];
}

function pendingRow_(folder) {
  const row = AUDIT_HEADERS.map(() => '');
  row[AUDIT_HEADERS.indexOf('Risk Level')] = NOT_SCANNED;
  row[AUDIT_HEADERS.indexOf('File Name')] = sheetText_(folder.path.split(' / ').pop());
  row[AUDIT_HEADERS.indexOf('Location')] = sheetText_(folder.path);
  row[AUDIT_HEADERS.indexOf('Type')] = 'Folder';
  row[AUDIT_HEADERS.indexOf('Risk Reasons')] = sheetText_(folder.reason + ': scan this folder to finish the audit.');
  row[AUDIT_HEADERS.indexOf('File URL')] = sheetText_(folder.url);
  return row;
}

function auditSummaryRows_(result, listed, width) {
  const rows = [];
  for (let i = 0; i < AUDIT_HEADER_ROW - 1; i++) rows.push(AUDIT_HEADERS.map(() => ''));
  const timeZone = spreadsheetTimeZone_();
  rows[0][0] = AUDIT_TITLE;
  rows[1][0] = `Scan Date: ${formatStamp_(result.scanDate, 'yyyy-MM-dd HH:mm')} (${timeZone})`;
  rows[1][4] = sheetText_('Folder: ' + result.folderName);
  rows[2][0] = `Files Checked: ${result.filesScanned} in ${result.foldersScanned} folder(s)`;
  rows[2][2] = `High Risk: ${result.highRisk}`;
  rows[2][4] = `Medium Risk: ${result.mediumRisk}`;
  rows[2][6] = `Low Risk: ${result.lowRisk}`;
  rows[3][0] = `Public: ${result.publicFiles}`;
  rows[3][2] = `External Sharing: ${result.externallyShared}`;
  rows[3][4] = `Listed below: ${listed}`;
  rows[3][6] = `Not Checked: ${result.notChecked}`;
  const notes = result.truncated ?
    ['INCOMPLETE: ' + result.truncationReason + ' ' + result.pendingFolders.length +
      ' folder(s) were not scanned; they are listed at the bottom as ' + NOT_SCANNED + '. Scan each of them to finish the audit.'] :
    ['Complete: every file and folder in "' + result.folderName + '" was checked.'];
  if (result.domainNotice) notes.push(result.domainNotice);
  if (result.ownershipNotice) notes.push(result.ownershipNotice);
  if (result.skippedNotOwned) notes.push(result.skippedNotOwned + ' file(s) owned by other people were left out.');
  notes.push('To fix sharing, select rows and choose Extensions > Guardian for Drive > Fix Permissions.');
  rows[4][0] = sheetText_(notes.join(' '));
  return rows.map(row => row.slice(0, width));
}

/**
 * Applies conditional formatting based on risk levels
 */
function applyRiskFormatting(sheet, firstRow, numRows) {
  try {
    const riskColumn = 1; // Risk Level column

    // High risk - Red
    const highRiskRange = sheet.getRange(firstRow, riskColumn, numRows, 1);
    const highRiskRule = SpreadsheetApp.newConditionalFormatRule()
      .whenTextEqualTo(RISK_LEVELS.HIGH)
      .setBackground('#ffebee')
      .setFontColor('#c62828')
      .setRanges([highRiskRange])
      .build();

    // Medium risk - Orange
    const mediumRiskRule = SpreadsheetApp.newConditionalFormatRule()
      .whenTextEqualTo(RISK_LEVELS.MEDIUM)
      .setBackground('#fff3e0')
      .setFontColor('#ef6c00')
      .setRanges([highRiskRange])
      .build();

    // Low risk - Yellow
    const lowRiskRule = SpreadsheetApp.newConditionalFormatRule()
      .whenTextEqualTo(RISK_LEVELS.LOW)
      .setBackground('#fffde7')
      .setFontColor('#f57f17')
      .setRanges([highRiskRange])
      .build();

    // Not checked / not scanned - Grey
    const unknownRules = [NOT_CHECKED, NOT_SCANNED].map(label => SpreadsheetApp.newConditionalFormatRule()
      .whenTextEqualTo(label)
      .setBackground('#f1f3f4')
      .setFontColor('#5f6368')
      .setRanges([highRiskRange])
      .build());

    const rules = sheet.getConditionalFormatRules();
    rules.push(highRiskRule, mediumRiskRule, lowRiskRule, ...unknownRules);
    sheet.setConditionalFormatRules(rules);

  } catch (error) {
    console.warn('Error applying risk formatting:', error);
  }
}

/**
 * Finds Guardian's own sheet called baseName, or the first free variant "baseName (2)", ...
 * A sheet that isOwn() does not recognise is never returned, so it is never cleared.
 */
function reportSheet_(spreadsheet, baseName, isOwn) {
  for (let attempt = 1; attempt <= 50; attempt++) {
    const name = attempt === 1 ? baseName : baseName + ' (' + attempt + ')';
    const existing = spreadsheet.getSheetByName(name);
    if (!existing) return { sheet: spreadsheet.insertSheet(name), name: name };
    if (isOwn(existing)) return { sheet: existing, name: name };
  }
  throw new Error('There are too many sheets named like "' + baseName + '". Rename or delete some of them and try again.');
}

function isGuardianAuditSheet_(sheet) {
  return sheet.getLastRow() > 0 && String(sheet.getRange(1, 1).getValue()).trim() === AUDIT_TITLE;
}

function isHistorySheet_(sheet) {
  if (sheet.getLastRow() < 1 || sheet.getLastColumn() < LEGACY_HISTORY_HEADERS.length) return false;
  const width = Math.max(HISTORY_HEADERS.length, LEGACY_HISTORY_HEADERS.length);
  const first = sheet.getRange(1, 1, 1, Math.min(width, sheet.getLastColumn())).getValues()[0].map(value => String(value).trim());
  const matches = headers => headers.every((header, index) => first[index] === header);
  return matches(HISTORY_HEADERS) || matches(LEGACY_HISTORY_HEADERS);
}

/**
 * Text from Drive (file names, owners, links) can begin with =, +, - or @. Written as is, Sheets
 * would run it as a formula (a file shared with you could be named =IMPORTXML(...)), so such text
 * is stored with a leading apostrophe, which keeps it literal and is not part of the value.
 */
function sheetText_(value) {
  const text = String(value == null ? '' : value);
  return /^\s*[=+\-@]/.test(text) ? "'" + text : text;
}

function spreadsheetTimeZone_() {
  try {
    const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
    return (spreadsheet && spreadsheet.getSpreadsheetTimeZone()) || 'Etc/UTC';
  } catch (error) {
    return 'Etc/UTC';
  }
}

/** Formats a Date or an ISO string in the spreadsheet's time zone ('' for an invalid date). */
function formatStamp_(value, pattern) {
  const date = Object.prototype.toString.call(value) === '[object Date]' ? value : new Date(value);
  if (isNaN(date.getTime())) return '';
  return Utilities.formatDate(date, spreadsheetTimeZone_(), pattern || 'yyyy-MM-dd HH:mm');
}

/**
 * The summary the sidebar, the menu items and the scheduled audit show. Plain data only.
 */
function summarizeScan_(result, written) {
  const summary = {
    success: true,
    sheetName: written.sheetName,
    folderName: result.folderName,
    folderId: result.folderId,
    filesScanned: result.filesScanned,
    foldersScanned: result.foldersScanned,
    listed: written.rows,
    riskyFiles: result.riskyFiles,
    highRisk: result.highRisk,
    mediumRisk: result.mediumRisk,
    lowRisk: result.lowRisk,
    publicFiles: result.publicFiles,
    externallyShared: result.externallyShared,
    notChecked: result.notChecked,
    skippedNotOwned: result.skippedNotOwned,
    truncated: result.truncated,
    truncationReason: result.truncationReason,
    pendingCount: result.pendingFolders.length,
    maxDepth: result.maxDepth,
    domainClassificationAvailable: result.domainClassificationAvailable,
    domainNotice: result.domainNotice,
    scanDate: result.scanDate
  };
  summary.caveats = scanCaveats_(result);
  summary.message = `Checked ${result.filesScanned} file(s) in ${result.foldersScanned} folder(s) of "${result.folderName}": ` +
    `${result.riskyFiles} item(s) with a sharing risk (${result.highRisk} high, ${result.mediumRisk} medium, ${result.lowRisk} low). ` +
    `Report: the "${written.sheetName}" sheet.`;
  return summary;
}

/**
 * Never let a partial scan or a disabled check pass as a clean bill of health.
 */
function scanCaveats_(result) {
  const notes = [];
  if (result.truncated) {
    let message = 'This scan did NOT cover everything: ' + (result.truncationReason || 'it stopped early.') +
      ' Scanned ' + result.filesScanned + ' file(s) across ' + result.foldersScanned +
      ' folder(s), folder depth limit ' + result.maxDepth + '.';
    if (result.pendingFolders.length) {
      message += ' ' + result.pendingFolders.length + ' folder(s) were not scanned: they are listed at the bottom of the report as ' +
        NOT_SCANNED + '. Scan each one (paste its link in the Security Scanner), or choose a larger scan size, to finish the audit.';
    }
    notes.push(message);
  }
  if (result.notChecked) {
    notes.push('The sharing of ' + result.notChecked + ' item(s) could not be read; they are listed as ' + NOT_CHECKED + '.');
  }
  if (result.skippedNotOwned) {
    notes.push(result.skippedNotOwned + ' file(s) owned by other people were left out ("Include files owned by other people" is off).');
  }
  if (result.ownershipNotice) notes.push(result.ownershipNotice);
  if (result.domainClassificationAvailable === false && result.domainNotice) {
    notes.push(result.domainNotice);
  }
  return notes;
}

function scanCaveatBlock_(summary) {
  return summary.caveats && summary.caveats.length ? '\n\n' + summary.caveats.join('\n\n') : '';
}

/**
 * Works out exactly what a fix would revoke, without changing anything.
 * Every destructive path goes through this first so the user can be shown the
 * precise list of access that is about to be removed; the fix then changes only
 * what this plan lists.
 *
 * @param {Object} target - { id, name, isFolder, row } from the selected audit row
 * @param {string} fixAction - One of remove_public, restrict_to_view, remove_external
 * @param {Object} domainInfo - resolveUserDomain() result (for remove_external)
 * @return {Object} { success, fileName, action, plan, revocations[], kept[], warnings[], hasChanges }
 */
function previewPermissionFix_(target, fixAction, domainInfo) {
  const preview = {
    success: true,
    row: target.row,
    itemId: target.id,
    rowName: target.name,
    isFolder: target.isFolder === true,
    fileName: target.name || target.id,
    action: fixAction,
    plan: { access: '', downgrade: [], removeEditors: [], removeViewers: [] },
    revocations: [],
    kept: [],
    warnings: [],
    hasChanges: false
  };

  try {
    const opened = openDriveItem_(target.id, target.isFolder);
    const item = opened.item;
    preview.isFolder = opened.isFolder;
    preview.fileName = item.getName();
    if (target.name && target.name !== preview.fileName) {
      preview.warnings.push(`The selected row says "${target.name}", but this ID belongs to "${preview.fileName}".`);
    }

    const owner = ownerEmail_(item).toLowerCase();
    const me = currentUserEmail_();
    if (!me && fixAction !== 'remove_public') {
      // Without your own address the plan cannot leave you out, so it could take away your access.
      throw new Error('your Google account email could not be read, so Guardian cannot make sure you keep your own access');
    }
    const editors = item.getEditors().map(user => user.getEmail()).filter(email => email.toLowerCase() !== owner);
    const viewers = item.getViewers().map(user => user.getEmail());

    switch (fixAction) {
      case 'remove_public': {
        const access = item.getSharingAccess();
        if (access === DriveApp.Access.PRIVATE) {
          preview.kept.push('Nothing to change: link sharing is already off.');
          break;
        }
        preview.plan.access = access.toString();
        preview.revocations.push('Link sharing will be turned off (current access: ' + access.toString() + ').');
        if (editors.length || viewers.length) {
          preview.kept.push('People added by name keep their access: ' + editors.concat(viewers).join(', '));
        }
        if (preview.isFolder) preview.warnings.push('Files inside this folder that have their own link sharing keep it.');
        break;
      }

      case 'restrict_to_view': {
        const downgrade = editors.filter(email => email.toLowerCase() !== me);
        preview.plan.downgrade = downgrade;
        if (downgrade.length) {
          preview.revocations.push('Edit access removed (kept as viewer): ' + downgrade.join(', '));
        } else {
          preview.kept.push('Nothing to change: this item has no editors besides the owner and you.');
        }
        if (downgrade.length !== editors.length) preview.kept.push('You keep your own edit access.');
        if (preview.isFolder && downgrade.length) preview.warnings.push('This is a folder: it also changes their access to everything inside it.');
        if (downgrade.length) preview.warnings.push('Google may email them that the item is now shared with them as a viewer.');
        break;
      }

      case 'remove_external': {
        if (!domainInfo || !domainInfo.available) {
          throw new Error('Cannot remove external users: ' + (domainInfo ? domainInfo.notice : 'no organisation domain is known.'));
        }
        const external = email => isExternalEmail_(email, domainInfo.domain) && email.toLowerCase() !== me;
        preview.plan.removeEditors = editors.filter(external);
        preview.plan.removeViewers = viewers.filter(external);
        const removed = preview.plan.removeEditors.concat(preview.plan.removeViewers);
        if (removed.length) {
          preview.revocations.push('All access removed: ' + removed.join(', '));
        } else {
          preview.kept.push('Nothing to change: no collaborators outside @' + domainInfo.domain + '.');
        }
        if (editors.concat(viewers).some(email => email.toLowerCase() === me && isExternalEmail_(email, domainInfo.domain))) {
          preview.kept.push('You are outside @' + domainInfo.domain + ' but keep your own access.');
        }
        if (preview.isFolder && removed.length) preview.warnings.push('This is a folder: it also removes their access to everything inside it that is not shared with them directly.');
        break;
      }

      default:
        throw new Error('Unknown fix action: ' + fixAction);
    }

    preview.hasChanges = preview.revocations.length > 0;
  } catch (error) {
    console.error('Error previewing permission fix:', error);
    preview.success = false;
    preview.error = error.message;
  }
  return preview;
}

/**
 * Opens a file, or a folder when the row says so (or when no file has that ID).
 */
function openDriveItem_(itemId, isFolder) {
  if (isFolder) return { item: DriveApp.getFolderById(itemId), isFolder: true };
  try {
    return { item: DriveApp.getFileById(itemId), isFolder: false };
  } catch (fileError) {
    try {
      return { item: DriveApp.getFolderById(itemId), isFolder: true };
    } catch (folderError) {
      throw new Error('No file or folder with ID ' + itemId + ' could be opened (it may have been deleted, or you no longer have access).');
    }
  }
}

/**
 * Renders a preview list as the text of a confirmation dialog.
 */
function formatFixConfirmation_(previews) {
  const lines = [];
  previews.forEach(preview => {
    const label = '- ' + preview.fileName + (preview.isFolder ? ' (folder)' : '');
    if (!preview.success) {
      lines.push(label + ': not changed, ' + preview.error);
      return;
    }
    lines.push(label);
    preview.revocations.forEach(item => lines.push('    ' + item));
    preview.kept.forEach(item => lines.push('    ' + item));
    preview.warnings.forEach(item => lines.push('    NOTE: ' + item));
  });
  return lines.join('\n');
}

/**
 * Shows the exact revocation list and requires the user to approve it.
 * @return {boolean} True only if the user explicitly chose YES.
 */
function confirmRevocations_(action, body) {
  const ui = SpreadsheetApp.getUi();

  const response = ui.alert(
    'Confirm permission changes',
    'Fix: ' + FIX_LABELS[action] + '.\n' +
    'The following access will be REVOKED. This cannot be undone.\n\n' + body +
    '\n\nApply these changes?',
    ui.ButtonSet.YES_NO
  );

  return response === ui.Button.YES;
}

/**
 * Applies one approved plan. Only the access listed in the plan is removed, and only if it is
 * still there: anything shared after the preview was shown is left alone.
 *
 * @param {Object} preview - A previewPermissionFix_() result the user approved
 * @return {Object} { row, fileName, success, done[], skipped[], failed[], message }
 */
function applyPermissionFix_(preview) {
  const outcome = { row: preview.row, fileName: preview.fileName, action: preview.action, success: false, done: [], skipped: [], failed: [], message: '' };

  try {
    const item = openDriveItem_(preview.itemId, preview.isFolder).item;

    switch (preview.action) {
      case 'remove_public': {
        const access = item.getSharingAccess();
        if (access === DriveApp.Access.PRIVATE) {
          outcome.skipped.push('link sharing was already off');
        } else if (access.toString() !== preview.plan.access) {
          // The confirmation named another kind of access: leave it for a new, informed decision.
          outcome.skipped.push('link sharing changed to ' + access.toString() + ' after the confirmation, so it was left alone; run Fix Permissions again');
        } else {
          item.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE);
          outcome.done.push('link sharing turned off (was ' + preview.plan.access + ')');
        }
        break;
      }

      case 'restrict_to_view': {
        // Change the approved editors to viewers. removeEditor also removes viewer access,
        // so the viewer access is added back straight after.
        const current = lowerCaseSet_(item.getEditors());
        preview.plan.downgrade.forEach(email => {
          if (!current[email.toLowerCase()]) {
            outcome.skipped.push(email + ' (no longer an editor)');
            return;
          }
          item.removeEditor(email);
          try {
            item.addViewer(email);
            outcome.done.push(email + ' changed to viewer');
          } catch (addError) {
            outcome.failed.push(email + ' lost edit access but could not be added back as a viewer (' + addError.message + '); share the item with them again if they need it');
          }
        });
        break;
      }

      case 'remove_external': {
        const editors = lowerCaseSet_(item.getEditors());
        const viewers = lowerCaseSet_(item.getViewers());
        preview.plan.removeEditors.forEach(email => {
          if (!editors[email.toLowerCase()]) {
            outcome.skipped.push(email + ' (no longer an editor)');
            return;
          }
          item.removeEditor(email);
          outcome.done.push(email + ' removed (was editor)');
        });
        preview.plan.removeViewers.forEach(email => {
          if (!viewers[email.toLowerCase()]) {
            outcome.skipped.push(email + ' (no longer a viewer)');
            return;
          }
          item.removeViewer(email);
          outcome.done.push(email + ' removed (was viewer)');
        });
        break;
      }

      default:
        throw new Error('Unknown fix action: ' + preview.action);
    }

    outcome.success = outcome.failed.length === 0;
  } catch (error) {
    console.error('Error fixing file permissions:', error);
    outcome.failed.push(error.message);
  }

  const parts = [];
  if (outcome.done.length) parts.push(outcome.done.join('; '));
  if (outcome.skipped.length) parts.push('unchanged: ' + outcome.skipped.join('; '));
  if (outcome.failed.length) parts.push('FAILED: ' + outcome.failed.join('; '));
  outcome.message = parts.join('. ') || 'nothing to change';
  return outcome;
}

function lowerCaseSet_(users) {
  const set = {};
  users.forEach(user => {
    set[String(user.getEmail()).toLowerCase()] = true;
  });
  return set;
}

/**
 * Gets user settings for Guardian. Settings belong to the user (they apply in every spreadsheet
 * where the user runs Guardian, and to the user's scheduled audits); reading them never writes.
 */
function getUserSettings() {
  try {
    const settingsStr = PropertiesService.getUserProperties().getProperty(SETTINGS_KEY);
    return normalizeSettings_(settingsStr ? JSON.parse(settingsStr) : {});
  } catch (error) {
    console.error('Error getting user settings:', error);
    return normalizeSettings_({});
  }
}

function normalizeSettings_(stored) {
  const source = stored || {};
  return {
    maxFilesPerScan: SCAN_SIZES.indexOf(Number(source.maxFilesPerScan)) !== -1 ? Number(source.maxFilesPerScan) : DEFAULT_SETTINGS.maxFilesPerScan,
    includeSharedFiles: source.includeSharedFiles !== false,
    includeNoRiskFiles: source.includeNoRiskFiles === true,
    emailNotifications: source.emailNotifications !== false,
    organizationDomain: typeof source.organizationDomain === 'string' ? source.organizationDomain : ''
  };
}

/**
 * Updates user settings. Only known settings are accepted, and each is validated.
 */
function updateUserSettings(newSettings) {
  try {
    const input = newSettings || {};
    const updatedSettings = getUserSettings();

    if (input.maxFilesPerScan !== undefined) {
      const maxFiles = Number(input.maxFilesPerScan);
      if (SCAN_SIZES.indexOf(maxFiles) === -1) {
        throw new Error('Choose a scan size of ' + SCAN_SIZES.join(', ') + ' files.');
      }
      updatedSettings.maxFilesPerScan = maxFiles;
    }
    ['includeSharedFiles', 'includeNoRiskFiles', 'emailNotifications'].forEach(key => {
      if (input[key] !== undefined) updatedSettings[key] = input[key] === true;
    });
    if (input.organizationDomain !== undefined) {
      updatedSettings.organizationDomain = normalizeDomain_(input.organizationDomain);
    }

    PropertiesService.getUserProperties().setProperty(SETTINGS_KEY, JSON.stringify(updatedSettings));

    return { success: true, settings: updatedSettings };
  } catch (error) {
    console.error('Error updating user settings:', error);
    return { success: false, error: error.message };
  }
}

function normalizeDomain_(value) {
  const domain = String(value == null ? '' : value).trim().toLowerCase().replace(/^@/, '');
  if (!domain) return '';
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(domain)) {
    throw new Error('"' + String(value).trim() + '" is not a domain. Enter only the part after the @, for example example.com.');
  }
  if (CONSUMER_EMAIL_DOMAINS.indexOf(domain) !== -1) {
    throw new Error(domain + ' is a personal email provider, not an organisation domain: every ' + domain +
      ' address would count as internal. Leave the field blank instead.');
  }
  return domain;
}

function scanOptionsFromSettings_(settings) {
  return {
    maxFiles: settings.maxFilesPerScan,
    includeShared: settings.includeSharedFiles,
    includeAll: settings.includeNoRiskFiles
  };
}

/**
 * Gets the scan history of this spreadsheet (most recent first), with times formatted in the
 * spreadsheet's time zone.
 */
function getScanHistory() {
  try {
    return readHistory_().map(entry => ({
      when: formatStamp_(entry.timestamp, 'yyyy-MM-dd HH:mm'),
      timestamp: String(entry.timestamp || ''),
      folderName: String(entry.folderName || ''),
      filesScanned: Number(entry.filesScanned || 0),
      foldersScanned: Number(entry.foldersScanned || 0),
      riskyFiles: Number(entry.riskyFiles || 0),
      publicFiles: Number(entry.publicFiles || 0),
      externallyShared: Number(entry.externallyShared || 0),
      truncated: entry.truncated === true,
      complete: entry.truncated === false,
      sheetName: String(entry.sheetName || ''),
      folderId: String(entry.folderId || '')
    }));
  } catch (error) {
    console.error('Error getting scan history:', error);
    throw new Error('The scan history could not be read: ' + error.message);
  }
}

function readHistory_() {
  const historyStr = PropertiesService.getDocumentProperties().getProperty(HISTORY_KEY);
  const history = historyStr ? JSON.parse(historyStr) : [];
  return Array.isArray(history) ? history : [];
}

/**
 * Saves scan results to history (the last 20 scans of this spreadsheet).
 */
function saveScanToHistory_(scanResult, sheetName) {
  const lock = LockService.getDocumentLock();
  const locked = lock ? lock.tryLock(10000) : false;
  try {
    const properties = PropertiesService.getDocumentProperties();
    let history = readHistory_();

    const historyEntry = {
      timestamp: scanResult.scanDate,
      folderName: scanResult.folderName,
      filesScanned: scanResult.filesScanned,
      foldersScanned: scanResult.foldersScanned,
      riskyFiles: scanResult.riskyFiles,
      publicFiles: scanResult.publicFiles,
      externallyShared: scanResult.externallyShared,
      truncated: scanResult.truncated === true,
      sheetName: sheetName,
      folderId: scanResult.folderId
    };

    // Add to beginning of history
    history.unshift(historyEntry);

    // Keep only last 20 entries
    if (history.length > HISTORY_LIMIT) {
      history = history.slice(0, HISTORY_LIMIT);
    }

    properties.setProperty(HISTORY_KEY, JSON.stringify(history));
  } catch (error) {
    console.error('Error saving scan history:', error);
  } finally {
    if (locked) lock.releaseLock();
  }
}

/**
 * Gets list of Drive folders for selection: My Drive and up to 200 of its top-level folders,
 * sorted by name. Any other folder can be scanned by pasting its link.
 */
function getDriveFolders() {
  const rootFolder = DriveApp.getRootFolder();
  const folders = [];

  // Get top-level folders
  const subfolders = rootFolder.getFolders();
  while (subfolders.hasNext() && folders.length < 500) {
    const folder = subfolders.next();
    folders.push({
      id: folder.getId(),
      name: folder.getName(),
      path: '/' + folder.getName()
    });
  }
  folders.sort((a, b) => a.name.localeCompare(b.name));

  // Add root folder first
  return [{ id: rootFolder.getId(), name: 'My Drive (Root)', path: '/' }].concat(folders.slice(0, 200));
}

/**
 * The schedule of the current user for this spreadsheet lives in the user's properties under a
 * key that names the spreadsheet; it holds the unique ID of the one trigger it owns.
 */
function scheduleKey_() {
  return SCHEDULE_KEY_PREFIX + SpreadsheetApp.getActiveSpreadsheet().getId();
}

function readSchedule_() {
  try {
    const raw = PropertiesService.getUserProperties().getProperty(scheduleKey_());
    return raw ? JSON.parse(raw) : null;
  } catch (error) {
    console.error('Error reading schedule:', error);
    return null;
  }
}

function writeSchedule_(schedule) {
  const properties = PropertiesService.getUserProperties();
  if (schedule) {
    properties.setProperty(scheduleKey_(), JSON.stringify(schedule));
  } else {
    properties.deleteProperty(scheduleKey_());
  }
}

/**
 * ScriptApp.getProjectTriggers() returns this user's triggers for the add-on in every
 * spreadsheet, so triggers are only ever found, replaced or deleted by their saved unique ID.
 */
function findTriggerById_(triggerId) {
  if (!triggerId) return null;
  const matches = ScriptApp.getProjectTriggers().filter(trigger => trigger.getUniqueId() === triggerId);
  return matches.length ? matches[0] : null;
}

function deleteTriggerById_(triggerId) {
  const trigger = findTriggerById_(triggerId);
  if (trigger) ScriptApp.deleteTrigger(trigger);
  return !!trigger;
}

/**
 * Version 1.0 kept one schedule per spreadsheet in document properties. When that schedule's
 * trigger belongs to the current user (it fired, or it is among the user's triggers), it becomes
 * the user's schedule for this spreadsheet.
 */
function adoptLegacySchedule_(firedTriggerId) {
  try {
    const documentProperties = PropertiesService.getDocumentProperties();
    const raw = documentProperties.getProperty(LEGACY_SCHEDULE_KEY);
    if (!raw) return;
    const legacy = JSON.parse(raw);
    if (!legacy || !legacy.triggerId || readSchedule_()) return;
    const mine = firedTriggerId ? legacy.triggerId === firedTriggerId : !!findTriggerById_(legacy.triggerId);
    if (!mine) return;
    writeSchedule_({
      triggerId: legacy.triggerId,
      frequency: legacy.frequency,
      hour: Number.isInteger(legacy.hour) ? legacy.hour : 9,
      weekDay: legacy.weekDay || 'MONDAY',
      monthDay: legacy.monthDay || 1,
      folderId: legacy.folderId || 'root',
      folderName: legacy.folderName || 'My Drive',
      created: legacy.created || new Date().toISOString(),
      lastRun: null
    });
    documentProperties.deleteProperty(LEGACY_SCHEDULE_KEY);
  } catch (error) {
    console.warn('Could not adopt the version 1.0 schedule:', error);
  }
}

/**
 * Creates (or replaces) the current user's scheduled audit for this spreadsheet. The trigger
 * runs at the chosen hour in the spreadsheet's time zone.
 */
function createScheduledAudit(config) {
  try {
    const timing = normalizeScheduleTiming_(config || {});
    const folderTarget = (config && config.folderId) || 'root';
    const folder = openFolder_(folderTarget);
    const timeZone = spreadsheetTimeZone_();

    // Replace only this user's trigger for this spreadsheet (by its saved ID).
    adoptLegacySchedule_('');
    const previous = readSchedule_();
    if (previous) deleteTriggerById_(previous.triggerId);

    let builder = ScriptApp.newTrigger(SCHEDULE_HANDLER).timeBased();
    switch (timing.frequency) {
      case 'daily':
        builder = builder.everyDays(1).atHour(timing.hour);
        break;
      case 'weekly':
        builder = builder.everyWeeks(1).onWeekDay(ScriptApp.WeekDay[timing.weekDay]).atHour(timing.hour);
        break;
      default:
        builder = builder.onMonthDay(timing.monthDay).atHour(timing.hour);
        break;
    }

    let trigger;
    try {
      trigger = builder.inTimezone(timeZone).create();
    } catch (triggerError) {
      writeSchedule_(null);
      // Google allows one time-driven trigger per add-on, person and spreadsheet. The one this
      // schedule owned was deleted above, so another (from version 1.0) must still exist: it is
      // not removed here because it cannot be told apart from your triggers in other
      // spreadsheets, but it deletes itself the next time it runs.
      const tooMany = /too many/i.test(String(triggerError.message));
      throw new Error('Google did not allow the schedule: ' + triggerError.message +
        (tooMany ? ' An older Guardian schedule of yours for this spreadsheet is still registered; it removes itself the next time it runs. Try again after that.' : '') +
        (previous ? ' Your previous schedule was removed.' : ''));
    }

    const schedule = {
      triggerId: trigger.getUniqueId(),
      frequency: timing.frequency,
      hour: timing.hour,
      weekDay: timing.weekDay || null,
      monthDay: timing.monthDay || null,
      folderId: folder.getId(),
      folderName: isRootTarget_(folderTarget) ? 'My Drive' : folder.getName(),
      created: new Date().toISOString(),
      lastRun: null
    };
    writeSchedule_(schedule);

    return {
      success: true,
      triggerId: schedule.triggerId,
      schedule: describeSchedule_(schedule, timeZone),
      message: 'Scheduled audit saved: ' + scheduleText_(schedule, timeZone) + '.'
    };

  } catch (error) {
    console.error('Error creating scheduled audit:', error);
    return {
      success: false,
      error: error.message
    };
  }
}

function normalizeScheduleTiming_(config) {
  const frequency = String(config.frequency || '');
  if (['daily', 'weekly', 'monthly'].indexOf(frequency) === -1) {
    throw new Error('Invalid frequency: ' + frequency + '. Choose daily, weekly or monthly.');
  }
  const hour = Number(config.hour);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
    throw new Error('Choose the hour of the day (0 to 23).');
  }
  const timing = { frequency: frequency, hour: hour };
  if (frequency === 'weekly') {
    const weekDay = String(config.weekDay || '').toUpperCase();
    if (WEEK_DAYS.indexOf(weekDay) === -1) throw new Error('Choose the day of the week.');
    timing.weekDay = weekDay;
  }
  if (frequency === 'monthly') {
    const monthDay = Number(config.monthDay);
    if (!Number.isInteger(monthDay) || monthDay < 1 || monthDay > 28) throw new Error('Choose a day of the month from 1 to 28.');
    timing.monthDay = monthDay;
  }
  return timing;
}

function scheduleText_(schedule, timeZone) {
  const hour = String(schedule.hour).padStart(2, '0') + ':00';
  let text;
  if (schedule.frequency === 'daily') {
    text = 'every day around ' + hour;
  } else if (schedule.frequency === 'weekly') {
    const day = String(schedule.weekDay || 'MONDAY');
    text = 'every ' + day.charAt(0) + day.slice(1).toLowerCase() + ' around ' + hour;
  } else {
    text = 'on day ' + schedule.monthDay + ' of every month around ' + hour;
  }
  return text + ' (' + timeZone + '), auditing ' + (schedule.folderName || 'My Drive');
}

function describeSchedule_(schedule, timeZone) {
  const lastRun = schedule.lastRun || null;
  return {
    frequency: schedule.frequency,
    hour: schedule.hour,
    weekDay: schedule.weekDay || 'MONDAY',
    monthDay: schedule.monthDay || 1,
    folderId: schedule.folderId,
    folderName: schedule.folderName || 'My Drive',
    description: scheduleText_(schedule, timeZone),
    createdText: formatStamp_(schedule.created, 'yyyy-MM-dd HH:mm'),
    lastRun: lastRun ? {
      at: formatStamp_(lastRun.at, 'yyyy-MM-dd HH:mm'),
      ok: lastRun.ok === true,
      message: String(lastRun.message || '')
    } : null,
    triggerActive: !!findTriggerById_(schedule.triggerId)
  };
}

/**
 * Gets the current user's scheduled audit for this spreadsheet (for the Scheduler dialog).
 * Reports whether the underlying trigger actually still exists so the UI never shows a
 * schedule that will not run.
 *
 * @return {Object} { schedule: null | {...}, timeZone, emailNotifications }
 */
function getScheduleConfig() {
  adoptLegacySchedule_('');
  const timeZone = spreadsheetTimeZone_();
  const schedule = readSchedule_();
  return {
    schedule: schedule ? describeSchedule_(schedule, timeZone) : null,
    timeZone: timeZone,
    emailNotifications: getUserSettings().emailNotifications
  };
}

/**
 * Removes the current user's scheduled audit for this spreadsheet: deletes its trigger (and no
 * other) and clears the stored schedule.
 */
function removeScheduledAudit() {
  try {
    adoptLegacySchedule_('');
    const schedule = readSchedule_();
    if (schedule) deleteTriggerById_(schedule.triggerId);
    writeSchedule_(null);
    return { success: true, message: schedule ? 'Scheduled audit removed.' : 'There was no scheduled audit to remove.' };
  } catch (error) {
    console.error('Error removing scheduled audit:', error);
    return { success: false, error: error.message };
  }
}

/**
 * Runs scheduled audit (trigger function). It runs as the user who saved the schedule, audits
 * that user's Drive, writes a dated report sheet and emails a summary when that is switched on.
 */
function runScheduledAudit(e) {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  if (!spreadsheet) {
    console.error('Guardian scheduled audit: the spreadsheet of this schedule is not available.');
    return;
  }

  const firedTriggerId = e && e.triggerUid ? String(e.triggerUid) : '';
  adoptLegacySchedule_(firedTriggerId);
  const schedule = readSchedule_();
  if (!schedule || (firedTriggerId && schedule.triggerId !== firedTriggerId)) {
    // A trigger that no schedule of this user owns: remove exactly that trigger.
    if (firedTriggerId) deleteTriggerById_(firedTriggerId);
    console.warn('No schedule configuration found');
    return;
  }

  const settings = getUserSettings();
  let outcome;
  try {
    outcome = runScanToSheet_(schedule.folderId || 'root', scanOptionsFromSettings_(settings),
      'Scheduled Audit ' + formatStamp_(new Date(), 'yyyy-MM-dd'));
  } catch (error) {
    console.error('Error in scheduled audit:', error);
    outcome = { success: false, error: error.message };
  }

  schedule.lastRun = {
    at: new Date().toISOString(),
    ok: outcome.success === true,
    message: String(outcome.success ? outcome.message : outcome.error).slice(0, 500)
  };
  writeSchedule_(schedule);

  // Send email notification if enabled
  if (settings.emailNotifications) {
    sendAuditNotification_(outcome, spreadsheet);
  }
}

/**
 * Emails the result of a scheduled audit to the user who owns the schedule (MailApp: the add-on
 * can send mail as the user but cannot read any).
 */
function sendAuditNotification_(outcome, spreadsheet) {
  try {
    const userEmail = Session.getEffectiveUser().getEmail();
    if (!userEmail) {
      console.warn('Guardian: no email address to send the audit summary to.');
      return false;
    }
    if (MailApp.getRemainingDailyQuota() < 1) {
      console.warn('Guardian: the daily email quota is used up; the audit summary was not sent.');
      return false;
    }

    const oneLine = text => String(text).replace(/[\r\n]+/g, ' ');
    const lines = ['Guardian for Drive Security Audit Results', ''];
    let subject;
    if (outcome.success) {
      subject = `Guardian Drive Security Audit - ${outcome.riskyFiles} Issues Found in "${oneLine(outcome.folderName)}"`;
      lines.push(
        `Scan Date: ${formatStamp_(outcome.scanDate, 'yyyy-MM-dd HH:mm')} (${spreadsheetTimeZone_()})`,
        `Folder: ${outcome.folderName}`,
        `Files Scanned: ${outcome.filesScanned}`,
        `Folders Scanned: ${outcome.foldersScanned}`,
        '',
        `Security Issues Found: ${outcome.riskyFiles} (${outcome.highRisk} high, ${outcome.mediumRisk} medium, ${outcome.lowRisk} low)`,
        `- Public: ${outcome.publicFiles}`,
        `- Externally Shared: ${outcome.externallyShared}`,
        '',
        `Report sheet: "${outcome.sheetName}"`
      );
      if (outcome.caveats.length) lines.push('', ...outcome.caveats);
    } else {
      subject = 'Guardian Drive Security Audit - the scheduled audit failed';
      lines.push('The scheduled audit could not run: ' + outcome.error);
    }
    lines.push(
      '',
      `Spreadsheet: ${spreadsheet.getName()}`,
      spreadsheet.getUrl(),
      '',
      'Please review the audit results in your Google Sheet and take appropriate action to secure your files.',
      '',
      'This is an automated message from Guardian for Drive. Change or remove the schedule in Extensions > Guardian for Drive > Schedule Audit, or turn these emails off in Settings.'
    );

    MailApp.sendEmail({ to: userEmail, subject: oneLine(subject).slice(0, 200), body: lines.join('\n') });
    return true;
  } catch (error) {
    console.error('Error sending audit notification:', error);
    return false;
  }
}

/**
 * Shows about dialog
 */
function showAbout() {
  const ui = SpreadsheetApp.getUi();
  ui.alert(
    'About Guardian for Drive',
    `Guardian for Drive v${GUARDIAN_VERSION}\n\n` +
    'Google Drive Security Auditing Tool\n' +
    'Created by Isreal Oyarinde\n\n' +
    'Features:\n' +
    '• Scans a Drive folder (or My Drive) and checks how each file is shared\n' +
    '• Flags public links, external collaborators and wide sharing\n' +
    '• Says when a scan stopped early and lists the folders it did not reach\n' +
    '• Fixes sharing only after showing exactly what will be revoked\n' +
    '• Scheduled automated audits with an email summary\n' +
    '• Privacy-first approach - no external servers\n' +
    '• Detailed audit reports in Google Sheets',
    ui.ButtonSet.OK
  );
}

/**
 * Applies a permission fix to the rows currently selected in an audit sheet.
 *
 * Previously this menu item only displayed a message pointing at an "Actions"
 * column that did nothing, so no fix was ever reachable. It now runs the real
 * fix path, which always previews and confirms the exact revocations first.
 * Hidden (filtered) rows are skipped, at most MAX_FIX_ITEMS items are fixed per
 * confirmation, and only the access shown in the confirmation is removed.
 */
function openPermissionFixer() {
  const ui = SpreadsheetApp.getUi();

  try {
    const sheet = SpreadsheetApp.getActiveSheet();
    const layout = readAuditLayout_(sheet);

    if (!layout) {
      ui.alert('Fix Permissions',
        'This is not a Guardian audit sheet. Run a scan first, then select rows in the audit report.',
        ui.ButtonSet.OK);
      return;
    }

    const selection = selectedAuditItems_(sheet, layout);

    if (selection.tooMany) {
      ui.alert('Fix Permissions',
        `More than ${MAX_FIX_ITEMS} files are selected. Fix at most ${MAX_FIX_ITEMS} at a time, so you can check every change before it is made.`,
        ui.ButtonSet.OK);
      return;
    }
    if (selection.items.length === 0) {
      ui.alert('Fix Permissions',
        'Select one or more file rows of the audit report first.' +
        (selection.hiddenSkipped ? ` ${selection.hiddenSkipped} hidden row(s) in the selection were skipped.` : ''),
        ui.ButtonSet.OK);
      return;
    }

    const action = askFixAction_(ui, selection);
    if (!action) return;

    const domainInfo = action === 'remove_external' ? resolveUserDomain() : null;
    if (domainInfo && !domainInfo.available) {
      ui.alert('Fix Permissions', 'Cannot remove external users: ' + domainInfo.notice, ui.ButtonSet.OK);
      return;
    }

    const previews = selection.items.map(target => previewPermissionFix_(target, action, domainInfo));
    const approved = previews.filter(preview => preview.success && preview.hasChanges);
    const body = formatFixConfirmation_(previews);

    if (approved.length === 0) {
      ui.alert('Fix Permissions', 'Nothing was changed: there is nothing to ' + FIX_LABELS[action] + ' in the selected rows.\n\n' + body, ui.ButtonSet.OK);
      return;
    }
    if (body.length > MAX_CONFIRMATION_LENGTH) {
      ui.alert('Fix Permissions',
        'This would change too much at once to show in one confirmation. Select fewer rows and try again. Nothing was changed.',
        ui.ButtonSet.OK);
      return;
    }

    // Final, explicit approval of the complete revocation list.
    if (!confirmRevocations_(action, body)) {
      ui.alert('Fix Permissions', 'Cancelled. Nothing was changed.', ui.ButtonSet.OK);
      return;
    }

    const results = approved.map(applyPermissionFix_);
    recordFixStatus_(sheet, layout, results);

    const succeeded = results.filter(entry => entry.success).length;
    const failed = results.filter(entry => !entry.success);

    ui.alert('Fix Permissions',
      `${succeeded} of ${results.length} item(s) updated.\n\n` +
      results.map(entry => `- ${entry.fileName}: ${entry.message}`).join('\n') +
      (failed.length ? '\n\nSome changes failed; see above.' : '') +
      '\n\nThe Fix Status column records what was changed. There is no undo: restore access in Google Drive if needed.',
      ui.ButtonSet.OK);

  } catch (error) {
    console.error('Error in permission fixer:', error);
    ui.alert('Fix Permissions', 'Error: ' + error.message, ui.ButtonSet.OK);
  }
}

/**
 * Finds the header row of a Guardian audit sheet (row 6 in reports written by Guardian).
 */
function readAuditLayout_(sheet) {
  const lastColumn = sheet.getLastColumn();
  const lastRow = sheet.getLastRow();
  if (lastColumn === 0 || lastRow < 2) return null;

  const top = sheet.getRange(1, 1, Math.min(10, lastRow), lastColumn).getValues();
  for (let index = 0; index < top.length; index++) {
    const headers = top[index].map(value => String(value).trim());
    const hasId = headers.indexOf('File ID') !== -1 || headers.indexOf('File URL') !== -1;
    if (headers.indexOf('Risk Level') !== -1 && headers.indexOf('File Name') !== -1 && hasId) {
      return {
        headerRow: index + 1,
        width: lastColumn,
        idColumn: headers.indexOf('File ID'),
        urlColumn: headers.indexOf('File URL'),
        nameColumn: headers.indexOf('File Name'),
        typeColumn: headers.indexOf('Type'),
        statusColumn: headers.indexOf('Fix Status')
      };
    }
  }
  return null;
}

/**
 * The items in the selected rows: visible rows below the header that name a file or folder.
 */
function selectedAuditItems_(sheet, layout) {
  const rangeList = SpreadsheetApp.getActiveRangeList();
  const ranges = rangeList ? rangeList.getRanges() : [sheet.getActiveRange()];
  const lastRow = sheet.getLastRow();
  const seenRows = {};
  const items = [];
  let hiddenSkipped = 0;
  let tooMany = false;

  for (const range of ranges) {
    if (!range || range.getSheet().getSheetId() !== sheet.getSheetId()) continue;
    const startRow = Math.max(range.getRow(), layout.headerRow + 1);
    const endRow = Math.min(range.getLastRow(), lastRow);
    if (endRow < startRow) continue;

    const rows = sheet.getRange(startRow, 1, endRow - startRow + 1, layout.width).getValues();
    for (let index = 0; index < rows.length && !tooMany; index++) {
      const rowNumber = startRow + index;
      if (seenRows[rowNumber]) continue;
      seenRows[rowNumber] = true;

      const row = rows[index];
      const itemId = itemIdFromRow_(row, layout);
      if (!itemId) continue;
      if (sheet.isRowHiddenByFilter(rowNumber) || sheet.isRowHiddenByUser(rowNumber)) {
        hiddenSkipped++;
        continue;
      }
      if (items.length >= MAX_FIX_ITEMS) {
        tooMany = true;
        break;
      }
      items.push({
        row: rowNumber,
        id: itemId,
        name: String(row[layout.nameColumn] || ''),
        isFolder: layout.typeColumn !== -1 && /^folder$/i.test(String(row[layout.typeColumn] || '').trim())
      });
    }
    if (tooMany) break;
  }

  return { items: items, hiddenSkipped: hiddenSkipped, tooMany: tooMany };
}

function itemIdFromRow_(row, layout) {
  if (layout.idColumn !== -1) {
    const itemId = String(row[layout.idColumn] || '').trim();
    return /^[-\w]{10,}$/.test(itemId) ? itemId : '';
  }
  // Reports written by version 1.0 have no File ID column: take the ID from the link.
  const url = String(row[layout.urlColumn] || '');
  const match = url.match(/[-\w]{25,}/);
  return match ? match[0] : '';
}

function askFixAction_(ui, selection) {
  const actionPrompt = ui.prompt(
    'Fix Permissions',
    `${selection.items.length} item(s) selected` +
    (selection.hiddenSkipped ? ` (${selection.hiddenSkipped} hidden row(s) skipped)` : '') + '.\n\n' +
    'Type the number (or name) of the fix to apply:\n' +
    '  1  remove_public      - turn off link sharing (people added by name keep access)\n' +
    '  2  restrict_to_view   - change editors to viewers (the owner and you keep edit access)\n' +
    '  3  remove_external    - remove collaborators outside your domain\n\n' +
    'You will see exactly what would be revoked before anything changes.',
    ui.ButtonSet.OK_CANCEL
  );

  if (actionPrompt.getSelectedButton() !== ui.Button.OK) return null;

  const answer = actionPrompt.getResponseText().trim().toLowerCase();
  const byNumber = { '1': 'remove_public', '2': 'restrict_to_view', '3': 'remove_external' };
  const action = byNumber[answer] || (FIX_ACTIONS.indexOf(answer) !== -1 ? answer : '');
  if (!action) {
    ui.alert('Fix Permissions', 'Unknown fix: "' + answer + '". Nothing was changed.', ui.ButtonSet.OK);
    return null;
  }
  return action;
}

/**
 * Writes what was changed into the Fix Status column of each fixed row.
 */
function recordFixStatus_(sheet, layout, results) {
  if (layout.statusColumn === -1) return;
  const stamp = formatStamp_(new Date(), 'yyyy-MM-dd HH:mm');
  results.forEach(result => {
    sheet.getRange(result.row, layout.statusColumn + 1)
      .setValue(sheetText_(stamp + ' ' + result.action + ': ' + result.message));
  });
}

function openScheduler() {
  try {
    const html = HtmlService.createHtmlOutputFromFile('Scheduler')
      .setTitle('Guardian - Schedule Audits')
      .setWidth(500)
      .setHeight(600);
    SpreadsheetApp.getUi().showModalDialog(html, 'Schedule Automated Audits');
  } catch (error) {
    console.error('Error opening scheduler:', error);
    SpreadsheetApp.getUi().alert('Error opening scheduler. Please try again.');
  }
}

function openSettings() {
  try {
    const html = HtmlService.createHtmlOutputFromFile('Settings')
      .setTitle('Guardian Settings')
      .setWidth(600)
      .setHeight(560);
    SpreadsheetApp.getUi().showModalDialog(html, 'Guardian Settings');
  } catch (error) {
    console.error('Error opening settings:', error);
    SpreadsheetApp.getUi().alert('Error opening settings. Please try again.');
  }
}

/**
 * Runs once, the moment the add-on is installed.
 *
 * Without this the menu only appears the next time the file is opened, so a
 * new user installs the add-on, looks at an unchanged spreadsheet, and
 * reasonably concludes it is broken. onOpen builds the same menu, so this
 * simply runs it now.
 */
function onInstall(e) {
  onOpen(e);
}

/**
 * Writes the stored scan history to a sheet.
 *
 * The sidebar shows the most recent few and its "view full history" control
 * used to announce the feature as unavailable. The history was already being
 * kept: saveScanToHistory has been recording the last 20 scans in document
 * properties all along. This puts them somewhere the user can sort, filter and
 * keep, which is the whole point of keeping them.
 *
 * The 20-entry cap is stated in the sheet rather than left as a surprise,
 * because a history that silently forgets is worse than one that says so.
 * A sheet of that name that Guardian did not write is left alone.
 */
function exportScanHistory() {
  try {
    const history = readHistory_();
    const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
    const target = reportSheet_(spreadsheet, HISTORY_SHEET, isHistorySheet_);
    const sheet = target.sheet;
    sheet.clear();

    const width = HISTORY_HEADERS.length;
    const blank = () => HISTORY_HEADERS.map(() => '');
    const rows = [HISTORY_HEADERS.slice()];

    history.forEach(entry => {
      const when = new Date(entry.timestamp);
      rows.push([
        isNaN(when.getTime()) ? '' : when,
        sheetText_(entry.folderName || ''),
        Number(entry.filesScanned || 0),
        Number(entry.foldersScanned || 0),
        Number(entry.riskyFiles || 0),
        Number(entry.publicFiles || 0),
        Number(entry.externallyShared || 0),
        entry.truncated === true ? 'No' : entry.truncated === false ? 'Yes' : '',
        sheetText_(entry.sheetName || ''),
        sheetText_(entry.folderId || '')
      ]);
    });

    if (history.length === 0) {
      const empty = blank();
      empty[0] = 'No scan has been run yet.';
      rows.push(empty);
    }

    rows.push(blank());
    const note = blank();
    note[0] = 'Only the last ' + HISTORY_LIMIT + ' scans are kept, so older runs are not listed here.';
    rows.push(note);

    sheet.getRange(1, 1, rows.length, width).setValues(rows);
    sheet.getRange(1, 1, 1, width).setFontWeight('bold');
    if (history.length > 0) sheet.getRange(2, 1, history.length, 1).setNumberFormat('yyyy-mm-dd hh:mm');
    sheet.setFrozenRows(1);
    sheet.autoResizeColumns(1, width);
    spreadsheet.setActiveSheet(sheet);

    return {
      success: true,
      sheetName: target.name,
      scans: history.length,
      message: history.length
        ? history.length + ' scan(s) written to the "' + target.name + '" sheet.'
        : 'No scan has been run yet, so the history sheet is empty.'
    };

  } catch (error) {
    return { success: false, error: error.message || error.toString() };
  }
}
