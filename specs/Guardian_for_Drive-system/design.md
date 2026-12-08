# Guardian for Drive - Technical Design Document

## System Architecture

### High-Level Architecture

Guardian for Drive is built as a Google Apps Script add-on with a multi-tiered architecture:

```
┌─────────────────┐    ┌──────────────────┐    ┌─────────────────┐
│   Google Sheets │    │   Apps Script    │    │  Google Drive   │
│   (Frontend)    │◄──►│   (Backend)      │◄──►│   API Service   │
└─────────────────┘    └──────────────────┘    └─────────────────┘
         │                        │                        │
         ▼                        ▼                        ▼
┌─────────────────┐    ┌──────────────────┐    ┌─────────────────┐
│ Dashboard &     │    │ Business Logic   │    │ Permission      │
│ Reporting UI    │    │ & Data Processing│    │ Management      │
└─────────────────┘    └──────────────────┘    └─────────────────┘
```

### Component Architecture

#### 1. Frontend Components (HTML Service)

##### Main Dashboard Interface
```javascript
// Dashboard controller managing all UI interactions
class DashboardController {
  constructor() {
    this.scanManager = new ScanManager();
    this.reportRenderer = new ReportRenderer();
    this.actionHandler = new ActionHandler();
  }
  
  initializeDashboard() {
    this.loadExistingData();
    this.setupEventListeners();
    this.renderInitialView();
  }
}
```

##### Scan Configuration Sidebar
- Folder selection interface with Google Picker API
- Scan parameter configuration (depth, filters, etc.)
- Progress monitoring with real-time updates
- Pause/resume scan controls

##### Report Viewer Interface
- Tabbed interface for different report types
- Filtering and search capabilities
- Export functionality
- Risk visualization components

#### 2. Backend Components (Apps Script)

##### Core Service Layer
```javascript
class GuardianCore {
  constructor() {
    this.driveService = new DriveService();
    this.permissionAnalyzer = new PermissionAnalyzer();
    this.riskAssessor = new RiskAssessor();
    this.reportGenerator = new ReportGenerator();
  }
}
```

##### Drive Service Layer
```javascript
class DriveService {
  /**
   * Recursively scans drive folders and retrieves file metadata
   */
  async scanFolder(folderId, options = {}) {
    const results = [];
    const pageToken = null;
    
    do {
      const response = await this.batchGetFiles(folderId, pageToken);
      results.push(...response.files);
      pageToken = response.nextPageToken;
    } while (pageToken);
    
    return results;
  }
  
  /**
   * Batch retrieve files to optimize API usage
   */
  async batchGetFiles(folderId, pageToken) {
    return DriveApp.searchFiles({
      query: `'${folderId}' in parents`,
      fields: 'nextPageToken,files(id,name,parents,permissions,owners)',
      pageToken: pageToken
    });
  }
}
```

##### Permission Analysis Engine
```javascript
class PermissionAnalyzer {
  analyzeFilePermissions(file) {
    const analysis = {
      fileId: file.id,
      fileName: file.name,
      owner: file.owners[0].emailAddress,
      permissions: [],
      riskFactors: []
    };
    
    file.permissions.forEach(permission => {
      analysis.permissions.push(this.categorizePermission(permission));
      analysis.riskFactors.push(...this.identifyRisks(permission));
    });
    
    return analysis;
  }
  
  categorizePermission(permission) {
    return {
      type: permission.type, // user, group, domain, anyone
      role: permission.role, // reader, writer, commenter
      emailAddress: permission.emailAddress,
      domain: permission.domain,
      allowFileDiscovery: permission.allowFileDiscovery
    };
  }
}
```

##### Risk Assessment Engine
```javascript
class RiskAssessor {
  calculateRiskScore(analysis) {
    let score = 0;
    const weights = this.getRiskWeights();
    
    analysis.riskFactors.forEach(factor => {
      score += weights[factor.type] * factor.severity;
    });
    
    return {
      score: score,
      level: this.getRiskLevel(score),
      factors: analysis.riskFactors
    };
  }
  
  getRiskWeights() {
    return {
      'public_access': 10,
      'external_domain': 7,
      'excessive_editors': 5,
      'orphaned_file': 8,
      'sensitive_content': 9
    };
  }
}
```

#### 3. Data Management Layer

##### Data Models
```javascript
// File audit record structure
const FileAuditRecord = {
  scanId: String,
  fileId: String,
  fileName: String,
  filePath: String,
  owner: String,
  createdTime: Date,
  modifiedTime: Date,
  permissions: [{
    type: String,
    role: String,
    emailAddress: String,
    domain: String
  }],
  riskScore: Number,
  riskLevel: String,
  riskFactors: [String],
  remediationStatus: String,
  lastUpdated: Date
};

// Scan session metadata
const ScanSession = {
  scanId: String,
  startTime: Date,
  endTime: Date,
  status: String, // running, completed, failed
  folderId: String,
  folderName: String,
  filesProcessed: Number,
  totalFiles: Number,
  parameters: Object
};
```

##### Storage Strategy
```javascript
class DataStorage {
  constructor() {
    this.auditSheet = 'Guardian_Audit_Log';
    this.configSheet = 'Guardian_Config';
    this.dashboardSheet = 'Guardian_Dashboard';
  }
  
  saveAuditResults(scanResults) {
    const sheet = this.getOrCreateSheet(this.auditSheet);
    const data = scanResults.map(result => [
      result.scanId,
      result.fileId,
      result.fileName,
      result.filePath,
      result.owner,
      result.riskScore,
      result.riskLevel,
      JSON.stringify(result.permissions),
      new Date()
    ]);
    
    sheet.getRange(sheet.getLastRow() + 1, 1, data.length, data[0].length).setValues(data);
  }
}
```

#### 4. Remediation Engine

##### Automated Fix Actions
```javascript
class RemediationEngine {
  async removePublicAccess(fileId) {
    const file = DriveApp.getFileById(fileId);
    const permissions = file.getAccess();
    
    if (permissions === DriveApp.Access.ANYONE || 
        permissions === DriveApp.Access.ANYONE_WITH_LINK) {
      file.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.VIEW);
      
      return {
        success: true,
        action: 'removed_public_access',
        timestamp: new Date()
      };
    }
    
    return { success: false, reason: 'File not publicly accessible' };
  }
  
  async changeEditorToViewer(fileId, userEmail) {
    const file = DriveApp.getFileById(fileId);
    
    try {
      file.removeEditor(userEmail);
      file.addViewer(userEmail);
      
      return {
        success: true,
        action: 'downgraded_permissions',
        userEmail: userEmail,
        timestamp: new Date()
      };
    } catch (error) {
      return { 
        success: false, 
        reason: error.message,
        userEmail: userEmail 
      };
    }
  }
}
```

#### 5. Reporting and Analytics

##### Report Generation Engine
```javascript
class ReportGenerator {
  generateExecutiveSummary(auditData) {
    const summary = {
      totalFiles: auditData.length,
      highRiskFiles: auditData.filter(f => f.riskLevel === 'High').length,
      publicFiles: auditData.filter(f => this.hasPublicAccess(f)).length,
      externalShares: auditData.filter(f => this.hasExternalAccess(f)).length,
      recommendations: this.generateRecommendations(auditData)
    };
    
    return this.renderExecutiveReport(summary);
  }
  
  generateComplianceReport(auditData, standard) {
    switch (standard) {
      case 'SOC2':
        return this.generateSOC2Report(auditData);
      case 'GDPR':
        return this.generateGDPRReport(auditData);
      case 'HIPAA':
        return this.generateHIPAAReport(auditData);
      default:
        return this.generateGenericComplianceReport(auditData);
    }
  }
}
```

## Security Architecture

### Authentication and Authorization
- OAuth 2.0 integration with Google Workspace
- Scoped permissions for minimal required access
- Role-based access control within the application
- Session management and timeout controls

### Data Protection
```javascript
class SecurityManager {
  encryptSensitiveData(data) {
    // Use Google's built-in encryption for stored data
    const encrypted = Utilities.computeHmacSha256Signature(
      JSON.stringify(data),
      this.getEncryptionKey()
    );
    return Utilities.base64Encode(encrypted);
  }
  
  validateUserAccess(userEmail, requiredRole) {
    const userRoles = this.getUserRoles(userEmail);
    return userRoles.includes(requiredRole);
  }
}
```

### Audit Trail
- Comprehensive logging of all system actions
- User activity tracking and monitoring
- Change history preservation
- Security event alerting

## Performance Architecture

### Optimization Strategies

#### 1. API Rate Limiting Management
```javascript
class APIManager {
  constructor() {
    this.quotaTracker = new QuotaTracker();
    this.batchProcessor = new BatchProcessor();
  }
  
  async executeBatchOperation(operations) {
    const batches = this.batchProcessor.createBatches(operations, 100);
    const results = [];
    
    for (const batch of batches) {
      if (!this.quotaTracker.canExecute(batch.length)) {
        await this.waitForQuotaReset();
      }
      
      const batchResults = await this.processBatch(batch);
      results.push(...batchResults);
      
      this.quotaTracker.updateUsage(batch.length);
    }
    
    return results;
  }
}
```

#### 2. Caching Strategy
```javascript
class CacheManager {
  constructor() {
    this.scriptCache = CacheService.getScriptCache();
    this.userCache = CacheService.getUserCache();
  }
  
  cacheFileMetadata(fileId, metadata) {
    const key = `file_${fileId}`;
    this.scriptCache.put(key, JSON.stringify(metadata), 3600); // 1 hour TTL
  }
  
  getCachedFileMetadata(fileId) {
    const key = `file_${fileId}`;
    const cached = this.scriptCache.get(key);
    return cached ? JSON.parse(cached) : null;
  }
}
```

#### 3. Progressive Scanning
```javascript
class ProgressiveScanManager {
  async startProgressiveScan(folderId, options) {
    const scanSession = this.createScanSession(folderId);
    
    // Use time-driven triggers for large scans
    const trigger = ScriptApp.newTrigger('continueProgressiveScan')
      .timeBased()
      .everyMinutes(1)
      .create();
      
    scanSession.triggerId = trigger.getUniqueId();
    this.saveScanSession(scanSession);
    
    return scanSession.scanId;
  }
  
  continueProgressiveScan() {
    const activeSessions = this.getActiveScanSessions();
    
    activeSessions.forEach(async session => {
      const progress = await this.processScanBatch(session);
      
      if (progress.completed) {
        this.completeScan(session);
        ScriptApp.deleteTrigger(session.triggerId);
      }
    });
  }
}
```

## Integration Architecture

### Google Workspace Integration
- Seamless integration with Google Sheets interface
- Google Drive API for file and permission management
- Gmail API for notification delivery
- Google Picker API for folder selection

### Third-Party Integration Points
```javascript
class IntegrationManager {
  // Webhook support for external systems
  registerWebhook(url, events) {
    const webhook = {
      id: Utilities.getUuid(),
      url: url,
      events: events,
      created: new Date(),
      active: true
    };
    
    this.saveWebhookConfig(webhook);
    return webhook;
  }
  
  // SIEM integration
  sendToSIEM(securityEvent) {
    const siemConfig = this.getSIEMConfiguration();
    
    if (siemConfig.enabled) {
      const payload = {
        timestamp: new Date().toISOString(),
        source: 'Guardian_for_Drive',
        event: securityEvent,
        severity: this.calculateEventSeverity(securityEvent)
      };
      
      UrlFetchApp.fetch(siemConfig.endpoint, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${siemConfig.apiKey}`,
          'Content-Type': 'application/json'
        },
        payload: JSON.stringify(payload)
      });
    }
  }
}
```

## Deployment Architecture

### Apps Script Project Structure
```
├── Code.gs (Main entry points)
├── Services/
│   ├── DriveService.gs
│   ├── PermissionAnalyzer.gs
│   ├── RiskAssessor.gs
│   └── RemediationEngine.gs
├── UI/
│   ├── Dashboard.html
│   ├── Sidebar.html
│   └── Dialogs.html
├── Utils/
│   ├── Logger.gs
│   ├── Cache.gs
│   └── Config.gs
└── Triggers/
    ├── OnEdit.gs
    └── TimeBased.gs
```

### Configuration Management
```javascript
class ConfigManager {
  getDefaultConfig() {
    return {
      scanning: {
        maxDepth: 10,
        batchSize: 100,
        timeoutMinutes: 30
      },
      riskAssessment: {
        publicAccessWeight: 10,
        externalDomainWeight: 7,
        excessiveEditorsThreshold: 5
      },
      notifications: {
        enabled: true,
        emailTemplate: 'default',
        escalationHours: 24
      },
      compliance: {
        standards: ['SOC2', 'GDPR'],
        auditRetentionDays: 365,
        encryptionRequired: true
      }
    };
  }
}
```

## Monitoring and Observability

### Logging Framework
```javascript
class Logger {
  static log(level, message, metadata = {}) {
    const logEntry = {
      timestamp: new Date().toISOString(),
      level: level,
      message: message,
      metadata: metadata,
      user: Session.getActiveUser().getEmail(),
      sessionId: this.getSessionId()
    };
    
    console.log(JSON.stringify(logEntry));
    
    // Store in dedicated log sheet for persistent storage
    this.persistLog(logEntry);
  }
  
  static error(message, error) {
    this.log('ERROR', message, { error: error.toString(), stack: error.stack });
  }
}
```

### Performance Monitoring
```javascript
class PerformanceMonitor {
  startTimer(operation) {
    this.timers = this.timers || {};
    this.timers[operation] = new Date();
  }
  
  endTimer(operation) {
    if (this.timers && this.timers[operation]) {
      const duration = new Date() - this.timers[operation];
      Logger.log('PERFORMANCE', `${operation} completed`, { duration: duration });
      delete this.timers[operation];
      return duration;
    }
  }
}
```

This technical design provides a comprehensive foundation for building Guardian for Drive as a robust, scalable, and secure Google Sheets add-on focused on Google Drive permission management and security auditing.