/**
 * Google Drive service for multi-tenant folder isolation, selfie uploads,
 * leave attachments, and exported reports.
 */
const DriveSvc = {
  /**
   * Get or create the root SaaS folder in Google Drive.
   */
  getRootFolder() {
    const props = PropertiesService.getScriptProperties();
    const existingId = props.getProperty(CONFIG.PROP_KEYS.ROOT_FOLDER_ID);
    if (existingId) {
      try {
        return DriveApp.getFolderById(existingId);
      } catch (e) {
        // Folder was deleted or inaccessible; recreate below.
      }
    }
    const iter = DriveApp.getFoldersByName(CONFIG.ROOT_DRIVE_FOLDER_NAME);
    const folder = iter.hasNext()
      ? iter.next()
      : DriveApp.createFolder(CONFIG.ROOT_DRIVE_FOLDER_NAME);
    props.setProperty(CONFIG.PROP_KEYS.ROOT_FOLDER_ID, folder.getId());
    return folder;
  },

  /**
   * Create isolated folder hierarchy for a new tenant.
   */
  createTenantFolder(tenantId, companyName) {
    const root = DriveSvc.getRootFolder();
    const folderName = `${companyName} - ${tenantId}`;
    const tenantFolder = root.createFolder(folderName);
    tenantFolder.createFolder('Selfies');
    tenantFolder.createFolder('Attachments');
    tenantFolder.createFolder('Exports');
    return tenantFolder;
  },

  /**
   * Get or create a direct child subfolder by name.
   */
  getOrCreateSubfolder(parentFolder, name) {
    const iter = parentFolder.getFoldersByName(name);
    if (iter.hasNext()) {
      return iter.next();
    }
    return parentFolder.createFolder(name);
  },

  /**
   * Move a Spreadsheet file into a target Drive folder.
   */
  moveFileToFolder(fileId, targetFolder) {
    const file = DriveApp.getFileById(fileId);
    file.moveTo(targetFolder);
    return file;
  },

  /**
   * Save a base64-encoded selfie image into Tenant/Selfies/YYYY-MM.
   * Returns viewable Google Drive URL.
   */
  saveSelfie(tenantFolderId, employeeCode, type, base64Data) {
    if (!base64Data) return '';
    const tenantFolder = DriveApp.getFolderById(tenantFolderId);
    const selfiesFolder = DriveSvc.getOrCreateSubfolder(tenantFolder, 'Selfies');
    const yearMonth = Utils.formatDate(new Date()).substring(0, 7);
    const monthFolder = DriveSvc.getOrCreateSubfolder(selfiesFolder, yearMonth);

    const parsed = DriveSvc._parseBase64(base64Data, 'image/jpeg');
    const ext = parsed.mimeType.indexOf('png') !== -1 ? 'png' : 'jpg';
    const stamp = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyyMMdd_HHmmss');
    const fileName = `${employeeCode}_${type}_${stamp}.${ext}`;
    const bytes = Utilities.base64Decode(parsed.data);
    const blob = Utilities.newBlob(bytes, parsed.mimeType, fileName);
    const file = monthFolder.createFile(blob);

    try {
      file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    } catch (e) {
      // Workspace domain policies may restrict ANYONE_WITH_LINK; fallback to standard Drive link.
    }
    return `https://drive.google.com/uc?export=view&id=${file.getId()}`;
  },

  /**
   * Save a leave proof attachment (image/pdf) into Tenant/Attachments/YYYY-MM.
   */
  saveAttachment(tenantFolderId, employeeCode, originalName, base64Data) {
    if (!base64Data) return '';
    const tenantFolder = DriveApp.getFolderById(tenantFolderId);
    const attachFolder = DriveSvc.getOrCreateSubfolder(tenantFolder, 'Attachments');
    const yearMonth = Utils.formatDate(new Date()).substring(0, 7);
    const monthFolder = DriveSvc.getOrCreateSubfolder(attachFolder, yearMonth);

    const parsed = DriveSvc._parseBase64(base64Data, 'application/octet-stream');
    const safeName = String(originalName || 'lampiran')
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .substring(0, 60);
    const stamp = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyyMMdd_HHmmss');
    const fileName = `${employeeCode}_${stamp}_${safeName}`;
    const bytes = Utilities.base64Decode(parsed.data);
    const blob = Utilities.newBlob(bytes, parsed.mimeType, fileName);
    const file = monthFolder.createFile(blob);

    try {
      file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    } catch (e) {
      // Ignore if restricted by Workspace policy.
    }
    return file.getUrl();
  },

  /**
   * Save generated PDF or CSV report into Tenant/Exports folder.
   */
  saveExportBlob(tenantFolderId, blob) {
    const tenantFolder = DriveApp.getFolderById(tenantFolderId);
    const exportsFolder = DriveSvc.getOrCreateSubfolder(tenantFolder, 'Exports');
    const file = exportsFolder.createFile(blob);
    try {
      file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    } catch (e) {
      // Ignore policy restriction.
    }
    return {
      fileId: file.getId(),
      fileName: file.getName(),
      url: file.getUrl(),
      downloadUrl: `https://drive.google.com/uc?export=download&id=${file.getId()}`,
    };
  },

  /**
   * Parse data URL ("data:image/jpeg;base64,...") or raw base64 string.
   */
  _parseBase64(input, defaultMime) {
    const str = String(input || '').trim();
    const match = str.match(/^data:([^;]+);base64,(.+)$/);
    if (match) {
      return { mimeType: match[1], data: match[2] };
    }
    return { mimeType: defaultMime, data: str };
  },
};
