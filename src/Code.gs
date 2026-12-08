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
    ui.createMenu('Guardian for Drive')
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
 * Scans a Drive folder and returns security analysis
 */
function scanDriveFolder(folderId, options = {}) {
  try {
    const maxFiles = options.maxFiles || MAX_FILES_PER_SCAN;
    const includeShared = options.includeShared !== false;
    const riskAnalysis = options.riskAnalysis !== false;
    
    const results = {
      success: true,
      files: [],
      filesScanned: 0,
      foldersScanned: 0,
      riskyFiles: 0,
      publicFiles: 0,
      externallyShared: 0,
      scanDate: new Date().toISOString(),
      folderId: folderId
    };
    
    // Get user's domain for external sharing analysis
    const userEmail = Session.getActiveUser().getEmail();
    const userDomain = userEmail.substring(userEmail.indexOf('@') + 1);
    
    const scannedIds = new Set();
    scanFolderRecursive(folderId, results, maxFiles, userDomain, scannedIds, riskAnalysis);
    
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
 * Recursively scans folders and analyzes file permissions
 */
function scanFolderRecursive(folderId, results, maxFiles, userDomain, scannedIds, riskAnalysis) {
  if (results.filesScanned >= maxFiles) {
    return;
  }
  
  try {
    // Get folder info
    const folder = DriveApp.getFolderById(folderId);
    results.foldersScanned++;
    
    // Analyze folder permissions
    if (riskAnalysis) {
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
    }
    
    // Scan files in current folder
    const files = folder.getFiles();
    while (files.hasNext() && results.filesScanned < maxFiles) {
      const file = files.next();
      const fileId = file.getId();
      
      if (scannedIds.has(fileId)) {
        continue; // Skip already scanned files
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
      
      // Add delay to avoid rate limiting
      if (results.filesScanned % BATCH_SIZE === 0) {
        Utilities.sleep(100);
      }
    }
    
    // Scan subfolders
    const subfolders = folder.getFolders();
    while (subfolders.hasNext() && results.filesScanned < maxFiles) {
      const subfolder = subfolders.next();
      const subfolderId = subfolder.getId();
      
      if (!scannedIds.has(subfolderId)) {
        scannedIds.add(subfolderId);
        scanFolderRecursive(subfolderId, results, maxFiles, userDomain, scannedIds, riskAnalysis);
      }
    }
    
  } catch (error) {
    console.warn('Error scanning folder:', folderId, error);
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
      
      // Check for external access
      const allUsers = [...analysis.editors, ...analysis.viewers];
      for (const userEmail of allUsers) {
        if (userEmail.includes('@') && !userEmail.endsWith('@' + userDomain)) {
          analysis.hasExternalAccess = true;
          if (analysis.riskLevel === RISK_LEVELS.NONE) {
            analysis.riskLevel = RISK_LEVELS.MEDIUM;
          }
          analysis.riskReasons.push('Shared with external users');
          break;
        }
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
        'Fix Permissions'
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
 * Fixes permissions for a specific file
 */
function fixFilePermissions(fileId, fixAction) {
  try {
    const file = DriveApp.getFileById(fileId);
    
    switch (fixAction) {
      case 'remove_public':
        file.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE);
        return { success: true, message: 'Removed public access' };
        
      case 'restrict_to_view':
        // Change all editors to viewers (except owner)
        const editors = file.getEditors();
        editors.forEach(editor => {
          file.removeEditor(editor);
          file.addViewer(editor);
        });
        return { success: true, message: 'Changed editors to viewers' };
        
      case 'remove_external':
        // Remove all external users
        const userEmail = Session.getActiveUser().getEmail();
        const userDomain = userEmail.substring(userEmail.indexOf('@') + 1);
        
        const allEditors = file.getEditors();
        const allViewers = file.getViewers();
        
        [...allEditors, ...allViewers].forEach(user => {
          const email = user.getEmail();
          if (email.includes('@') && !email.endsWith('@' + userDomain)) {
            file.removeEditor(user);
            file.removeViewer(user);
          }
        });
        
        return { success: true, message: 'Removed external users' };
        
      default:
        throw new Error('Unknown fix action: ' + fixAction);
    }
    
  } catch (error) {
    console.error('Error fixing file permissions:', error);
    return { success: false, error: error.message };
  }
}

/**
 * Bulk fixes permissions for multiple files
 */
function bulkFixPermissions(fixes) {
  try {
    const results = [];
    
    for (const fix of fixes) {
      try {
        const result = fixFilePermissions(fix.fileId, fix.action);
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
      
      // Add delay to avoid rate limiting
      Utilities.sleep(50);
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
        customRules: []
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
      customRules: []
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

function openPermissionFixer() {
  SpreadsheetApp.getUi().alert(
    'Fix Permissions',
    'Permission fixes are available directly from the audit report sheets. Look for the "Actions" column in your audit results.',
    SpreadsheetApp.getUi().ButtonSet.OK
  );
}

function openScheduler() {
  try {
    const html = HtmlService.createHtmlOutputFromFile('Scheduler')
      .setTitle('Guardian - Schedule Audits')
      .setWidth(500)
      .setHeight(400);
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