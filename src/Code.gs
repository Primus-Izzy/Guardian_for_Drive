/**
 * Guardian for Drive - Google Drive Security Auditing Tool
 * Author: Isreal Oyarinde
 * 
 * A Google Sheets add-on that audits and manages file permissions
 * across Google Drive to identify and fix security risks.
 */

// Global constants
const GUARDIAN_VERSION = '1.0.0';
const MAX_FILES_PER_SCAN = 1000;
const BATCH_SIZE = 50;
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
 * Opens the main security scanner sidebar
 */
function openSecurityScanner() {
  try {
    const html = HtmlService.createHtmlOutputFromFile('Sidebar')
      .setTitle('Guardian - Security Scanner')
      .setWidth(400);
    SpreadsheetApp.getUi().showSidebar(html);
  } catch (error) {
    console.error('Error opening security scanner:', error);
    SpreadsheetApp.getUi().alert('Error opening security scanner. Please try again.');
  }
}

/**
 * Performs a quick scan of the user's Drive
 */
function quickDriveScan() {
  try {
    SpreadsheetApp.getUi().alert(
      'Quick Drive Scan',
      'Quick scan will analyze the first 100 files in your Drive. Use the Security Scanner for more comprehensive scanning options.',
      SpreadsheetApp.getUi().ButtonSet.OK
    );
    
    const result = scanDriveFolder('root', { 
      maxFiles: 100,
      includeShared: true,
      riskAnalysis: true 
    });
    
    if (result.success) {
      createAuditSheet(result.files, 'Quick Scan Results');
      SpreadsheetApp.getUi().alert(
        'Quick Scan Complete',
        `Scanned ${result.filesScanned} files. Found ${result.riskyFiles} files with potential security issues. Check the "Quick Scan Results" sheet for details.`,
        SpreadsheetApp.getUi().ButtonSet.OK
      );
    } else {
      SpreadsheetApp.getUi().alert('Error', result.error, SpreadsheetApp.getUi().ButtonSet.OK);
    }
  } catch (error) {
    console.error('Error in quick scan:', error);
    SpreadsheetApp.getUi().alert('Error performing quick scan. Please try again.');
  }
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

  let email = '';
  try {
    email = Session.getActiveUser().getEmail() || '';
  } catch (emailError) {
    email = '';
  }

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
 * Scans a Drive folder and returns security analysis
 */
function scanDriveFolder(folderId, options = {}) {
  try {
    const maxFiles = options.maxFiles || MAX_FILES_PER_SCAN;
    const maxDepth = Math.min(options.maxDepth || MAX_FOLDER_DEPTH, MAX_FOLDER_DEPTH);
    const riskAnalysis = options.riskAnalysis !== false;
    const deadline = Date.now() + (options.timeBudgetMs || SCAN_TIME_BUDGET_MS);

    const domainInfo = resolveUserDomain();

    const results = {
      success: true,
      files: [],
      filesScanned: 0,
      foldersScanned: 0,
      riskyFiles: 0,
      publicFiles: 0,
      externallyShared: 0,
      scanDate: new Date().toISOString(),
      folderId: folderId,
      maxFiles: maxFiles,
      maxDepth: maxDepth,
      truncated: false,
      truncationReason: '',
      pendingFolderIds: [],
      domainClassificationAvailable: domainInfo.available,
      domainNotice: domainInfo.notice
    };

    scanFolderTree(folderId, results, { maxFiles, maxDepth, deadline }, domainInfo.domain, riskAnalysis);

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
 * Walks the folder tree breadth-first within explicit bounds: a file cap, a folder
 * depth cap and a wall-clock budget. When a bound is hit the scan stops and reports
 * `truncated` plus the folders it never reached, so it can be resumed by scanning
 * those folder IDs directly rather than silently dying at the 6-minute limit.
 */
function scanFolderTree(rootFolderId, results, limits, userDomain, riskAnalysis) {
  const scannedIds = new Set();
  const queue = [{ id: rootFolderId, depth: 0 }];
  scannedIds.add(rootFolderId);

  const stop = function(reason) {
    results.truncated = true;
    results.truncationReason = reason;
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

    let folder;
    try {
      folder = DriveApp.getFolderById(current.id);
    } catch (folderError) {
      console.warn('Error opening folder:', current.id, folderError);
      continue;
    }

    results.foldersScanned++;

    // Analyze folder permissions
    if (riskAnalysis) {
      try {
        const folderAnalysis = analyzeFilePermissions(folder, userDomain);
        if (folderAnalysis.riskLevel !== RISK_LEVELS.NONE) {
          results.files.push({
            id: folder.getId(),
            name: folder.getName(),
            type: 'folder',
            url: folder.getUrl(),
            owner: folder.getOwner() ? folder.getOwner().getEmail() : 'Unknown',
            created: folder.getDateCreated(),
            lastUpdated: folder.getLastUpdated(),
            ...folderAnalysis
          });
          results.riskyFiles++;
        }
      } catch (analysisError) {
        console.warn('Error analyzing folder:', current.id, analysisError);
      }
    }

    // Scan files in current folder
    const files = folder.getFiles();
    while (files.hasNext()) {
      if (results.filesScanned >= limits.maxFiles) {
        stop(`Reached the ${limits.maxFiles}-file scan limit.`);
        break;
      }
      if (Date.now() > limits.deadline) {
        stop('Reached the scan time budget before finishing.');
        break;
      }

      const file = files.next();
      const fileId = file.getId();

      if (scannedIds.has(fileId)) {
        continue; // Skip already scanned files (files can live in several folders)
      }

      scannedIds.add(fileId);
      results.filesScanned++;

      try {
        const fileAnalysis = analyzeFilePermissions(file, userDomain);

        if (riskAnalysis && fileAnalysis.riskLevel !== RISK_LEVELS.NONE) {
          results.files.push({
            id: fileId,
            name: file.getName(),
            type: file.getMimeType(),
            url: file.getUrl(),
            owner: file.getOwner() ? file.getOwner().getEmail() : 'Unknown',
            size: file.getSize(),
            created: file.getDateCreated(),
            lastUpdated: file.getLastUpdated(),
            ...fileAnalysis
          });
          results.riskyFiles++;
        }

        // Count statistics
        if (fileAnalysis.isPublic) {
          results.publicFiles++;
        }
        if (fileAnalysis.hasExternalAccess) {
          results.externallyShared++;
        }

      } catch (fileError) {
        console.warn('Error analyzing file:', file.getName(), fileError);
      }
      // No Utilities.sleep here: DriveApp calls are already synchronous and rate
      // limited by the service; sleeping only spent the 6-minute budget doing nothing.
    }

    if (results.truncated) break;

    // Queue subfolders, respecting the depth cap
    if (current.depth + 1 > limits.maxDepth) {
      continue;
    }

    const subfolders = folder.getFolders();
    while (subfolders.hasNext()) {
      const subfolderId = subfolders.next().getId();
      if (!scannedIds.has(subfolderId)) {
        scannedIds.add(subfolderId);
        queue.push({ id: subfolderId, depth: current.depth + 1 });
      }
    }
  }

  // Anything still queued was never scanned. Report it rather than pretending the
  // scan covered the whole tree.
  results.pendingFolderIds = queue.map(entry => entry.id);
  if (results.pendingFolderIds.length > 0 && !results.truncated) {
    results.truncated = true;
    results.truncationReason = 'Scan stopped with folders still queued.';
  }
}

/**
 * Analyzes file permissions and determines risk level
 */
function analyzeFilePermissions(file, userDomain) {
  try {
    const analysis = {
      riskLevel: RISK_LEVELS.NONE,
      riskReasons: [],
      isPublic: false,
      hasExternalAccess: false,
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
      analysis.riskReasons.push('File is publicly accessible');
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
        for (const userEmail of allUsers) {
          if (userEmail.includes('@') && !userEmail.toLowerCase().endsWith('@' + userDomain)) {
            analysis.hasExternalAccess = true;
            if (analysis.riskLevel === RISK_LEVELS.NONE) {
              analysis.riskLevel = RISK_LEVELS.MEDIUM;
            }
            analysis.riskReasons.push('Shared with external users');
            break;
          }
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
    return {
      riskLevel: RISK_LEVELS.NONE,
      riskReasons: ['Analysis error: ' + error.message],
      isPublic: false,
      hasExternalAccess: false,
      sharingAccess: 'UNKNOWN',
      sharingPermission: 'UNKNOWN',
      editors: [],
      viewers: [],
      totalSharedUsers: 0
    };
  }
}

/**
 * Creates an audit report sheet with scan results
 */
function createAuditSheet(files, sheetName = 'Drive Security Audit') {
  try {
    const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
    
    // Delete existing sheet if it exists
    try {
      const existingSheet = spreadsheet.getSheetByName(sheetName);
      if (existingSheet) {
        spreadsheet.deleteSheet(existingSheet);
      }
    } catch (e) {
      // Sheet doesn't exist, continue
    }
    
    // Create new sheet
    const sheet = spreadsheet.insertSheet(sheetName);
    
    // Set up headers
    const headers = [
      'Risk Level', 'File Name', 'Type', 'Owner', 'Risk Reasons',
      'Sharing Access', 'Sharing Permission', 'Public', 'External Access',
      'Editors Count', 'Viewers Count', 'Total Shared Users',
      'Created Date', 'Last Updated', 'File URL', 'Actions'
    ];
    
    // Apply header formatting
    const headerRange = sheet.getRange(1, 1, 1, headers.length);
    headerRange.setValues([headers]);
    headerRange.setFontWeight('bold');
    headerRange.setBackground('#4285f4');
    headerRange.setFontColor('white');
    
    // Add data rows
    if (files.length > 0) {
      const data = files.map(file => [
        file.riskLevel,
        file.name,
        file.type,
        file.owner,
        file.riskReasons.join('; '),
        file.sharingAccess,
        file.sharingPermission,
        file.isPublic ? 'YES' : 'NO',
        file.hasExternalAccess ? 'YES' : 'NO',
        file.editors.length,
        file.viewers.length,
        file.totalSharedUsers,
        file.created.toLocaleDateString(),
        file.lastUpdated.toLocaleDateString(),
        file.url,
        // Guidance, not a button: select the row and use Guardian > Fix Permissions.
        'Select row, then Guardian > Fix Permissions'
      ]);
      
      const dataRange = sheet.getRange(2, 1, data.length, headers.length);
      dataRange.setValues(data);
      
      // Apply conditional formatting for risk levels
      applyRiskFormatting(sheet, data.length + 1);
    }
    
    // Auto-resize columns
    sheet.autoResizeColumns(1, headers.length);
    
    // Freeze header row
    sheet.setFrozenRows(1);
    
    // Add summary at the top
    addAuditSummary(sheet, files);
    
    return sheet;
    
  } catch (error) {
    console.error('Error creating audit sheet:', error);
    throw new Error('Failed to create audit sheet: ' + error.message);
  }
}

/**
 * Applies conditional formatting based on risk levels
 */
function applyRiskFormatting(sheet, numRows) {
  try {
    const riskColumn = 1; // Risk Level column
    
    // High risk - Red
    const highRiskRange = sheet.getRange(2, riskColumn, numRows - 1, 1);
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
    
    const rules = sheet.getConditionalFormatRules();
    rules.push(highRiskRule, mediumRiskRule, lowRiskRule);
    sheet.setConditionalFormatRules(rules);
    
  } catch (error) {
    console.warn('Error applying risk formatting:', error);
  }
}

/**
 * Adds audit summary at the top of the sheet
 */
function addAuditSummary(sheet, files) {
  try {
    // Insert summary rows at the top
    sheet.insertRowsBefore(1, 5);
    
    // Summary data
    const totalFiles = files.length;
    const highRisk = files.filter(f => f.riskLevel === RISK_LEVELS.HIGH).length;
    const mediumRisk = files.filter(f => f.riskLevel === RISK_LEVELS.MEDIUM).length;
    const lowRisk = files.filter(f => f.riskLevel === RISK_LEVELS.LOW).length;
    const publicFiles = files.filter(f => f.isPublic).length;
    const externalFiles = files.filter(f => f.hasExternalAccess).length;
    
    // Set summary content
    sheet.getRange(1, 1).setValue('DRIVE SECURITY AUDIT SUMMARY').setFontWeight('bold').setFontSize(14);
    sheet.getRange(2, 1).setValue(`Scan Date: ${new Date().toLocaleString()}`);
    sheet.getRange(3, 1).setValue(`Files Analyzed: ${totalFiles}`);
    sheet.getRange(3, 3).setValue(`High Risk: ${highRisk}`).setFontColor('#c62828');
    sheet.getRange(3, 5).setValue(`Medium Risk: ${mediumRisk}`).setFontColor('#ef6c00');
    sheet.getRange(3, 7).setValue(`Low Risk: ${lowRisk}`).setFontColor('#f57f17');
    sheet.getRange(4, 1).setValue(`Public Files: ${publicFiles}`);
    sheet.getRange(4, 3).setValue(`External Sharing: ${externalFiles}`);
    
    // Add border around summary
    sheet.getRange(1, 1, 4, 8).setBorder(true, true, true, true, true, true);
    
  } catch (error) {
    console.warn('Error adding audit summary:', error);
  }
}

/**
 * Works out exactly what a fix would revoke, without changing anything.
 * Every destructive path goes through this first so the user can be shown the
 * precise list of access that is about to be removed.
 *
 * @param {string} fileId - Drive file ID
 * @param {string} fixAction - One of remove_public, restrict_to_view, remove_external
 * @return {Object} { success, fileName, action, revocations[], warning }
 */
function previewPermissionFix(fileId, fixAction) {
  try {
    const file = DriveApp.getFileById(fileId);
    const preview = {
      success: true,
      fileId: fileId,
      fileName: file.getName(),
      action: fixAction,
      revocations: [],
      warning: ''
    };

    switch (fixAction) {
      case 'remove_public': {
        preview.revocations.push('Link sharing will be turned off (current access: ' + file.getSharingAccess().toString() + ').');
        const editors = file.getEditors().map(user => user.getEmail());
        const viewers = file.getViewers().map(user => user.getEmail());
        if (editors.length || viewers.length) {
          preview.warning = 'Setting this file to private also removes every individually shared collaborator: ' +
            editors.concat(viewers).join(', ');
        }
        return preview;
      }

      case 'restrict_to_view': {
        file.getEditors().forEach(user => {
          preview.revocations.push('Edit access removed (kept as viewer): ' + user.getEmail());
        });
        if (preview.revocations.length === 0) {
          preview.revocations.push('Nothing to change: this file has no editors besides the owner.');
        }
        return preview;
      }

      case 'remove_external': {
        const domainInfo = resolveUserDomain();
        if (!domainInfo.available) {
          return {
            success: false,
            fileId: fileId,
            fileName: preview.fileName,
            action: fixAction,
            revocations: [],
            error: 'Cannot remove external users: ' + domainInfo.notice
          };
        }

        const external = file.getEditors().concat(file.getViewers())
          .map(user => user.getEmail())
          .filter(email => email.includes('@') && !email.toLowerCase().endsWith('@' + domainInfo.domain));

        external.forEach(email => {
          preview.revocations.push('All access removed: ' + email);
        });
        if (external.length === 0) {
          preview.revocations.push('Nothing to change: no collaborators outside @' + domainInfo.domain + '.');
        }
        return preview;
      }

      default:
        return { success: false, error: 'Unknown fix action: ' + fixAction };
    }

  } catch (error) {
    console.error('Error previewing permission fix:', error);
    return { success: false, error: error.message };
  }
}

/**
 * Builds a preview for a batch of fixes.
 * @param {Array} fixes - [{ fileId, fileName, action }]
 * @return {Object} { success, previews[], totalRevocations }
 */
function previewBulkPermissionFix(fixes) {
  try {
    const previews = (fixes || []).map(fix => previewPermissionFix(fix.fileId, fix.action));
    const totalRevocations = previews.reduce(
      (sum, preview) => sum + ((preview.revocations || []).length), 0);

    return { success: true, previews: previews, totalRevocations: totalRevocations };
  } catch (error) {
    console.error('Error previewing bulk fix:', error);
    return { success: false, error: error.message };
  }
}

/**
 * Renders a preview list as the text of a confirmation dialog.
 */
function formatFixConfirmation(previews) {
  const lines = [];
  previews.forEach(preview => {
    if (!preview.success) {
      lines.push('- ' + (preview.fileName || preview.fileId || 'Unknown file') + ': ' + preview.error);
      return;
    }
    lines.push('- ' + preview.fileName + ' [' + preview.action + ']');
    (preview.revocations || []).forEach(item => lines.push('    ' + item));
    if (preview.warning) lines.push('    WARNING: ' + preview.warning);
  });
  return lines.join('\n');
}

/**
 * Fixes permissions for a specific file.
 *
 * Destructive and not undoable, so it will not run until the caller has passed
 * confirmed:true AND the user has approved the exact revocation list in a dialog.
 *
 * @param {string} fileId - Drive file ID
 * @param {string} fixAction - The fix to apply
 * @param {Object} options - { confirmed: boolean, skipDialog: boolean }
 * @return {Object} Result object
 */
function fixFilePermissions(fileId, fixAction, options) {
  const settings = options || {};

  try {
    if (!settings.confirmed) {
      return {
        success: false,
        requiresConfirmation: true,
        preview: previewPermissionFix(fileId, fixAction),
        error: 'This change removes access and cannot be undone. Confirm it first.'
      };
    }

    if (!settings.skipDialog) {
      const preview = previewPermissionFix(fileId, fixAction);
      if (!preview.success) {
        return { success: false, error: preview.error };
      }
      if (!confirmRevocations([preview])) {
        return { success: false, cancelled: true, message: 'Cancelled. Nothing was changed.' };
      }
    }

    const file = DriveApp.getFileById(fileId);

    switch (fixAction) {
      case 'remove_public':
        file.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE);
        return { success: true, message: 'Removed public access' };

      case 'restrict_to_view': {
        // Change all editors to viewers (except owner)
        const editors = file.getEditors();
        editors.forEach(editor => {
          file.removeEditor(editor);
          file.addViewer(editor);
        });
        return { success: true, message: `Changed ${editors.length} editor(s) to viewers` };
      }

      case 'remove_external': {
        const domainInfo = resolveUserDomain();
        if (!domainInfo.available) {
          return { success: false, error: 'Cannot remove external users: ' + domainInfo.notice };
        }

        const users = file.getEditors().concat(file.getViewers());
        let removed = 0;

        users.forEach(user => {
          const email = user.getEmail();
          if (email.includes('@') && !email.toLowerCase().endsWith('@' + domainInfo.domain)) {
            file.removeEditor(user);
            file.removeViewer(user);
            removed++;
          }
        });

        return { success: true, message: `Removed ${removed} external user(s)` };
      }

      default:
        throw new Error('Unknown fix action: ' + fixAction);
    }

  } catch (error) {
    console.error('Error fixing file permissions:', error);
    return { success: false, error: error.message };
  }
}

/**
 * Shows the exact revocation list and requires the user to approve it.
 * @return {boolean} True only if the user explicitly chose YES.
 */
function confirmRevocations(previews) {
  const ui = SpreadsheetApp.getUi();
  const body = formatFixConfirmation(previews);

  const response = ui.alert(
    'Confirm permission changes',
    'The following access will be REVOKED. This cannot be undone.\n\n' + body +
    '\n\nApply these changes?',
    ui.ButtonSet.YES_NO
  );

  return response === ui.Button.YES;
}

/**
 * Bulk fixes permissions for multiple files.
 * Shows one dialog listing every revocation across every file before touching anything.
 *
 * @param {Array} fixes - [{ fileId, fileName, action }]
 * @param {Object} options - { confirmed: boolean }
 * @return {Object} Result object
 */
function bulkFixPermissions(fixes, options) {
  const settings = options || {};

  try {
    if (!fixes || fixes.length === 0) {
      return { success: false, error: 'No files selected.' };
    }

    const previewResult = previewBulkPermissionFix(fixes);
    if (!previewResult.success) {
      return { success: false, error: previewResult.error };
    }

    if (!settings.confirmed) {
      return {
        success: false,
        requiresConfirmation: true,
        previews: previewResult.previews,
        totalRevocations: previewResult.totalRevocations,
        error: 'These changes remove access and cannot be undone. Review and confirm first.'
      };
    }

    // Final, explicit approval of the complete revocation list.
    if (!confirmRevocations(previewResult.previews)) {
      return { success: false, cancelled: true, message: 'Cancelled. Nothing was changed.' };
    }

    const results = [];

    for (const fix of fixes) {
      try {
        // Confirmation already given for the whole batch; do not re-prompt per file.
        const result = fixFilePermissions(fix.fileId, fix.action, { confirmed: true, skipDialog: true });
        results.push({
          fileId: fix.fileId,
          fileName: fix.fileName || 'Unknown',
          action: fix.action,
          success: result.success,
          message: result.message || result.error
        });
      } catch (error) {
        results.push({
          fileId: fix.fileId,
          fileName: fix.fileName || 'Unknown',
          action: fix.action,
          success: false,
          message: error.message
        });
      }
      // No Utilities.sleep: it only burned execution time without helping quota.
    }

    return {
      success: true,
      results: results
    };

  } catch (error) {
    console.error('Error in bulk fix:', error);
    return {
      success: false,
      error: error.message
    };
  }
}

/**
 * Gets user settings for Guardian
 */
function getUserSettings() {
  try {
    const properties = PropertiesService.getDocumentProperties();
    const settingsStr = properties.getProperty('guardian_user_settings');
    
    if (!settingsStr) {
      // Return default settings
      const defaultSettings = {
        maxFilesPerScan: 500,
        includeSharedFiles: true,
        riskAnalysisEnabled: true,
        emailNotifications: true,
        autoSchedule: false,
        scheduleFrequency: 'weekly',
        excludedFolders: [],
        customRules: [],
        // Blank means "not configured": external-sharing classification stays off
        // rather than flagging every collaborator. See resolveUserDomain().
        organizationDomain: ''
      };
      
      // Save default settings
      properties.setProperty('guardian_user_settings', JSON.stringify(defaultSettings));
      return defaultSettings;
    }
    
    return JSON.parse(settingsStr);
  } catch (error) {
    console.error('Error getting user settings:', error);
    return {
      maxFilesPerScan: 500,
      includeSharedFiles: true,
      riskAnalysisEnabled: true,
      emailNotifications: true,
      autoSchedule: false,
      scheduleFrequency: 'weekly',
      excludedFolders: [],
      customRules: [],
      organizationDomain: ''
    };
  }
}

/**
 * Updates user settings
 */
function updateUserSettings(newSettings) {
  try {
    const properties = PropertiesService.getDocumentProperties();
    const currentSettings = getUserSettings();
    
    // Merge settings
    const updatedSettings = { ...currentSettings, ...newSettings };
    
    properties.setProperty('guardian_user_settings', JSON.stringify(updatedSettings));
    
    return { success: true, settings: updatedSettings };
  } catch (error) {
    console.error('Error updating user settings:', error);
    return { success: false, error: error.message };
  }
}

/**
 * Gets scan history
 */
function getScanHistory() {
  try {
    const properties = PropertiesService.getDocumentProperties();
    const historyStr = properties.getProperty('guardian_scan_history');
    
    if (!historyStr) {
      return [];
    }
    
    return JSON.parse(historyStr);
  } catch (error) {
    console.error('Error getting scan history:', error);
    return [];
  }
}

/**
 * Saves scan results to history
 */
function saveScanToHistory(scanResult) {
  try {
    const properties = PropertiesService.getDocumentProperties();
    let history = getScanHistory();
    
    const historyEntry = {
      timestamp: scanResult.scanDate,
      filesScanned: scanResult.filesScanned,
      foldersScanned: scanResult.foldersScanned,
      riskyFiles: scanResult.riskyFiles,
      publicFiles: scanResult.publicFiles,
      externallyShared: scanResult.externallyShared,
      folderId: scanResult.folderId
    };
    
    // Add to beginning of history
    history.unshift(historyEntry);
    
    // Keep only last 20 entries
    if (history.length > 20) {
      history = history.slice(0, 20);
    }
    
    properties.setProperty('guardian_scan_history', JSON.stringify(history));
  } catch (error) {
    console.error('Error saving scan history:', error);
  }
}

/**
 * Gets list of Drive folders for selection
 */
function getDriveFolders() {
  try {
    const folders = [];
    const rootFolder = DriveApp.getRootFolder();
    
    // Add root folder
    folders.push({
      id: rootFolder.getId(),
      name: 'My Drive (Root)',
      path: '/'
    });
    
    // Get top-level folders
    const subfolders = rootFolder.getFolders();
    while (subfolders.hasNext()) {
      const folder = subfolders.next();
      folders.push({
        id: folder.getId(),
        name: folder.getName(),
        path: '/' + folder.getName()
      });
    }
    
    return folders;
  } catch (error) {
    console.error('Error getting Drive folders:', error);
    return [];
  }
}

/**
 * Creates a scheduled audit trigger
 */
function createScheduledAudit(config) {
  try {
    // Delete existing triggers
    deleteScheduledAuditTriggers();
    
    let trigger;
    
    switch (config.frequency) {
      case 'daily':
        trigger = ScriptApp.newTrigger('runScheduledAudit')
          .timeBased()
          .everyDays(1)
          .atHour(config.hour || 9)
          .create();
        break;
        
      case 'weekly':
        trigger = ScriptApp.newTrigger('runScheduledAudit')
          .timeBased()
          .everyWeeks(1)
          .onWeekDay(ScriptApp.WeekDay[config.weekDay || 'MONDAY'])
          .atHour(config.hour || 9)
          .create();
        break;
        
      case 'monthly':
        trigger = ScriptApp.newTrigger('runScheduledAudit')
          .timeBased()
          .onMonthDay(config.monthDay || 1)
          .atHour(config.hour || 9)
          .create();
        break;
        
      default:
        throw new Error('Invalid frequency: ' + config.frequency);
    }
    
    // Save schedule configuration
    const properties = PropertiesService.getDocumentProperties();
    properties.setProperty('guardian_schedule_config', JSON.stringify({
      ...config,
      triggerId: trigger.getUniqueId(),
      created: new Date().toISOString()
    }));
    
    return {
      success: true,
      triggerId: trigger.getUniqueId()
    };
    
  } catch (error) {
    console.error('Error creating scheduled audit:', error);
    return {
      success: false,
      error: error.message
    };
  }
}

/**
 * Gets the current scheduled audit configuration (for the Scheduler dialog).
 * Returns null when no schedule is configured. Reports whether the
 * underlying trigger actually still exists so the UI never shows a
 * schedule that will not run.
 */
function getScheduleConfig() {
  try {
    const properties = PropertiesService.getDocumentProperties();
    const configStr = properties.getProperty('guardian_schedule_config');

    if (!configStr) {
      return null;
    }

    const config = JSON.parse(configStr);

    const triggerActive = ScriptApp.getProjectTriggers()
      .some(trigger => trigger.getHandlerFunction() === 'runScheduledAudit');

    return {
      ...config,
      triggerActive: triggerActive
    };
  } catch (error) {
    console.error('Error getting schedule config:', error);
    return null;
  }
}

/**
 * Removes the scheduled audit: deletes triggers and clears the stored config.
 */
function removeScheduledAudit() {
  try {
    deleteScheduledAuditTriggers();
    PropertiesService.getDocumentProperties().deleteProperty('guardian_schedule_config');
    return { success: true };
  } catch (error) {
    console.error('Error removing scheduled audit:', error);
    return { success: false, error: error.message };
  }
}

/**
 * Runs scheduled audit (trigger function)
 */
function runScheduledAudit() {
  try {
    const properties = PropertiesService.getDocumentProperties();
    const configStr = properties.getProperty('guardian_schedule_config');
    
    if (!configStr) {
      console.warn('No schedule configuration found');
      return;
    }
    
    const config = JSON.parse(configStr);
    const settings = getUserSettings();
    
    // Perform scan
    const result = scanDriveFolder(config.folderId || 'root', {
      maxFiles: settings.maxFilesPerScan,
      includeShared: settings.includeSharedFiles,
      riskAnalysis: settings.riskAnalysisEnabled
    });
    
    if (result.success) {
      // Create audit sheet
      createAuditSheet(result.files, `Scheduled Audit ${new Date().toLocaleDateString()}`);
      
      // Save to history
      saveScanToHistory(result);
      
      // Send email notification if enabled
      if (settings.emailNotifications) {
        sendAuditNotification(result);
      }
    }
    
  } catch (error) {
    console.error('Error in scheduled audit:', error);
  }
}

/**
 * Deletes scheduled audit triggers
 */
function deleteScheduledAuditTriggers() {
  try {
    const triggers = ScriptApp.getProjectTriggers();
    triggers.forEach(trigger => {
      if (trigger.getHandlerFunction() === 'runScheduledAudit') {
        ScriptApp.deleteTrigger(trigger);
      }
    });
  } catch (error) {
    console.warn('Error deleting triggers:', error);
  }
}

/**
 * Sends email notification about audit results
 */
function sendAuditNotification(scanResult) {
  try {
    const userEmail = Session.getActiveUser().getEmail();
    const subject = `Guardian Drive Security Audit - ${scanResult.riskyFiles} Issues Found`;
    
    const body = `
Guardian for Drive Security Audit Results

Scan Date: ${new Date(scanResult.scanDate).toLocaleString()}
Files Scanned: ${scanResult.filesScanned}
Folders Scanned: ${scanResult.foldersScanned}

Security Issues Found: ${scanResult.riskyFiles}
- Public Files: ${scanResult.publicFiles}
- Externally Shared Files: ${scanResult.externallyShared}

Please review the audit results in your Google Sheet and take appropriate action to secure your files.

This is an automated message from Guardian for Drive.
    `.trim();
    
    GmailApp.sendEmail(userEmail, subject, body);
    
  } catch (error) {
    console.error('Error sending audit notification:', error);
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
    '• Comprehensive Drive permission scanning\n' +
    '• Risk assessment and categorization\n' +
    '• One-click permission fixes\n' +
    '• Scheduled automated audits\n' +
    '• Privacy-first approach - no external servers\n' +
    '• Detailed audit reports in Google Sheets',
    ui.ButtonSet.OK
  );
}

/**
 * Menu functions for various operations
 */
function generateAuditReport() {
  SpreadsheetApp.getUi().alert(
    'Generate Audit Report',
    'Use the Security Scanner sidebar for comprehensive audit options, or run Quick Drive Scan for a fast overview.',
    SpreadsheetApp.getUi().ButtonSet.OK
  );
}

/**
 * Applies a permission fix to the rows currently selected in an audit sheet.
 *
 * Previously this menu item only displayed a message pointing at an "Actions"
 * column that did nothing, so no fix was ever reachable. It now runs the real
 * fix path, which always previews and confirms the exact revocations first.
 */
function openPermissionFixer() {
  const ui = SpreadsheetApp.getUi();

  try {
    const sheet = SpreadsheetApp.getActiveSheet();
    const lastColumn = sheet.getLastColumn();

    if (sheet.getLastRow() < 2 || lastColumn === 0) {
      ui.alert('Fix Permissions', 'Open a Guardian audit sheet and select the rows you want to fix.', ui.ButtonSet.OK);
      return;
    }

    const headers = sheet.getRange(1, 1, 1, lastColumn).getValues()[0].map(String);
    const urlIndex = headers.indexOf('File URL');
    const nameIndex = headers.indexOf('File Name');

    if (urlIndex === -1 || nameIndex === -1) {
      ui.alert('Fix Permissions',
        'This is not a Guardian audit sheet. Run a scan first, then select rows in the audit report.',
        ui.ButtonSet.OK);
      return;
    }

    const selection = sheet.getActiveRange();
    const startRow = Math.max(selection.getRow(), 2);
    const endRow = selection.getRow() + selection.getNumRows() - 1;

    if (endRow < startRow) {
      ui.alert('Fix Permissions', 'Select one or more data rows in the audit report first.', ui.ButtonSet.OK);
      return;
    }

    const rows = sheet.getRange(startRow, 1, endRow - startRow + 1, lastColumn).getValues();
    const fixes = [];

    rows.forEach(row => {
      const url = String(row[urlIndex] || '');
      const match = url.match(/[-\w]{25,}/);
      if (match) {
        fixes.push({ fileId: match[0], fileName: String(row[nameIndex] || 'Unknown') });
      }
    });

    if (fixes.length === 0) {
      ui.alert('Fix Permissions', 'No file could be identified in the selected rows.', ui.ButtonSet.OK);
      return;
    }

    const actionPrompt = ui.prompt(
      'Fix Permissions',
      `${fixes.length} file(s) selected.\n\nType the fix to apply:\n` +
      '  remove_public      - turn off link sharing\n' +
      '  restrict_to_view   - downgrade editors to viewers\n' +
      '  remove_external    - remove collaborators outside your domain\n\n' +
      'You will see exactly what would be revoked before anything changes.',
      ui.ButtonSet.OK_CANCEL
    );

    if (actionPrompt.getSelectedButton() !== ui.Button.OK) return;

    const action = actionPrompt.getResponseText().trim();
    if (['remove_public', 'restrict_to_view', 'remove_external'].indexOf(action) === -1) {
      ui.alert('Fix Permissions', 'Unknown fix: ' + action, ui.ButtonSet.OK);
      return;
    }

    fixes.forEach(fix => { fix.action = action; });

    // bulkFixPermissions previews every revocation and requires approval.
    const result = bulkFixPermissions(fixes, { confirmed: true });

    if (result.cancelled) {
      ui.alert('Fix Permissions', result.message, ui.ButtonSet.OK);
      return;
    }
    if (!result.success) {
      ui.alert('Fix Permissions', 'Failed: ' + result.error, ui.ButtonSet.OK);
      return;
    }

    const succeeded = result.results.filter(entry => entry.success).length;
    const failed = result.results.filter(entry => !entry.success);

    ui.alert('Fix Permissions',
      `${succeeded} of ${result.results.length} file(s) updated.` +
      (failed.length ? '\n\nFailed:\n' + failed.map(entry => `- ${entry.fileName}: ${entry.message}`).join('\n') : ''),
      ui.ButtonSet.OK);

  } catch (error) {
    console.error('Error in permission fixer:', error);
    ui.alert('Fix Permissions', 'Error: ' + error.message, ui.ButtonSet.OK);
  }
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
      .setHeight(500);
    SpreadsheetApp.getUi().showModalDialog(html, 'Guardian Settings');
  } catch (error) {
    console.error('Error opening settings:', error);
    SpreadsheetApp.getUi().alert('Error opening settings. Please try again.');
  }
}

/**
 * Include external HTML files
 */
function include(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

/**
 * Gets version information
 */
function getVersion() {
  return {
    version: GUARDIAN_VERSION,
    name: 'Guardian for Drive',
    author: 'Isreal Oyarinde'
  };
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
 */
function exportScanHistory() {
  try {
    var history = getScanHistory() || [];
    var spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
    var name = 'Drive Scan History';
    var sheet = spreadsheet.getSheetByName(name);
    if (sheet) { sheet.clear(); } else { sheet = spreadsheet.insertSheet(name); }

    var rows = [['When', 'Files scanned', 'Folders scanned', 'Risky', 'Public', 'Shared outside', 'Folder ID']];

    history.forEach(function (entry) {
      rows.push([
        entry.timestamp ? String(entry.timestamp) : '',
        Number(entry.filesScanned || 0),
        Number(entry.foldersScanned || 0),
        Number(entry.riskyFiles || 0),
        Number(entry.publicFiles || 0),
        Number(entry.externallyShared || 0),
        String(entry.folderId || '')
      ]);
    });

    if (history.length === 0) {
      rows.push(['No scan has been run yet.', '', '', '', '', '', '']);
    }

    rows.push(['', '', '', '', '', '', '']);
    rows.push(['Only the last 20 scans are kept, so older runs are not listed here.', '', '', '', '', '', '']);

    sheet.getRange(1, 1, rows.length, 7).setValues(rows);
    sheet.getRange(1, 1, 1, 7).setFontWeight('bold');
    sheet.setFrozenRows(1);
    sheet.autoResizeColumns(1, 7);
    SpreadsheetApp.setActiveSheet(sheet);

    return {
      success: true,
      sheetName: name,
      scans: history.length,
      message: history.length
        ? history.length + ' scan(s) written to the "' + name + '" sheet.'
        : 'No scan has been run yet, so the history sheet is empty.'
    };

  } catch (error) {
    return { success: false, error: error.message || error.toString() };
  }
}
