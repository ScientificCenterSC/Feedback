/**
 * ============================================================================
 * Course Feedback System — Google Apps Script Backend (Code.gs)
 * ============================================================================
 * - Serves the anonymous Arabic RTL trainee feedback Web App (doGet).
 * - Automatically finds or creates the "Course Feedback System" Google Drive
 *   folder and "Feedback Responses" Google Sheet.
 * - Stores anonymous responses (10 columns — NO trainee PII).
 * - Protects concurrent writes with LockService and prevents accidental
 *   duplicate submissions via CacheService.
 * - Preserves Arabic text and multiline line breaks accurately.
 * - Keeps the Google Sheet strictly private to authorized administrators.
 * ============================================================================
 */

var CONFIG = {
  FOLDER_NAME: "Course Feedback System",
  SPREADSHEET_NAME: "Course Feedback System",
  SHEET_NAME: "Feedback Responses",
  TIMEZONE: "Africa/Cairo",

  // Pre-linked Google Drive Folder & Spreadsheet (auto-created if empty or inaccessible)
  DEFAULT_FOLDER_ID: "1mzZEa1AM9usPf3xahE5fDWEAq_GYYUOf",
  DEFAULT_SPREADSHEET_ID: "1sC6oea-tgaQJkI48sEDZONsV1lkqM2d2ZIOan0g_9DY",

  MAX_TEXT_LENGTH: 3000,
  MAX_COURSE_NAME_LENGTH: 300,
  LOCK_TIMEOUT_MS: 15000,
  DUPLICATE_CACHE_SECONDS: 300,

  ALLOWED_DURATIONS: [
    "أقل من شهر",
    "من شهر لشهرين",
    "أكتر من شهرين"
  ],

  // Edit this list to customize courses shown in the dropdown
  COURSES: [
    "داتا انالسيز",
    "نظام البكالوريا",
    "نظام ال applied ai",
    "برنامج البايثون",
    "برنامج البايثون المتقدم"
  ],

  // Exact 10 columns (100% anonymous — no Trainee Name or PII)
  HEADERS: [
    "Submission ID",
    "Submission Date",
    "Submission Time",
    "Course Name",
    "Course Duration",
    "Positive Feedback",
    "Negative Feedback",
    "Suggested Improvements",
    "Satisfaction Rating",
    "Additional Comments"
  ],

  COLUMN_WIDTHS: [
    170, // A: Submission ID
    130, // B: Submission Date
    120, // C: Submission Time
    260, // D: Course Name
    155, // E: Course Duration
    340, // F: Positive Feedback
    340, // G: Negative Feedback
    340, // H: Suggested Improvements
    150, // I: Satisfaction Rating
    300  // J: Additional Comments
  ]
};

/**
 * Serves the Web App HTML and seamlessly inlines style.html and script.html.
 */
function doGet() {
  var html = HtmlService.createHtmlOutputFromFile("index").getContent();

  try {
    var css = HtmlService.createHtmlOutputFromFile("style").getContent();
    css = css.replace(/^\s*<style[^>]*>/i, "").replace(/<\/style>\s*$/i, "");
    html = html.replace(
      /<link\s+rel=["']stylesheet["']\s+href=["']style\.css["']\s*\/?>/i,
      "<style>\n" + css + "\n</style>"
    );
  } catch (e) {
    Logger.log("Warning: style file not found to inline: " + e.message);
  }

  try {
    var js = HtmlService.createHtmlOutputFromFile("script").getContent();
    js = js.replace(/^\s*<script[^>]*>/i, "").replace(/<\/script>\s*$/i, "");
    html = html.replace(
      /<script\s+src=["']script\.js["']\s*><\/script>/i,
      "<script>\n" + js + "\n</script>"
    );
  } catch (e) {
    Logger.log("Warning: script file not found to inline: " + e.message);
  }

  return HtmlService.createHtmlOutput(html)
    .setTitle("استبيان تقييم الكورس")
    .addMetaTag("viewport", "width=device-width, initial-scale=1.0")
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/**
 * Optional HTTP POST endpoint for external static hosting integration.
 */
function doPost(e) {
  try {
    var rawBody = e && e.postData && e.postData.contents ? e.postData.contents : "";
    if (!rawBody) {
      return createJsonResponse({
        success: false,
        error: "لم يتم استلام بيانات التقييم."
      });
    }

    var payload = JSON.parse(rawBody);
    var result = submitFeedback(payload);
    return createJsonResponse(result);
  } catch (err) {
    Logger.log("doPost error: " + err.message);
    return createJsonResponse({
      success: false,
      error: "حصل خطأ في معالجة البيانات. من فضلك حاول مرة أخرى."
    });
  }
}

/**
 * Returns the configured list of courses for the frontend dropdown.
 * Contains no private or sensitive information.
 */
function getCourses() {
  return CONFIG.COURSES.slice();
}

/**
 * Admin setup utility — run once from Apps Script editor to verify or create
 * the Drive folder and formatted Google Sheet, and log their links.
 */
function initializeSystem() {
  var sheet = getOrCreateFeedbackSheet();
  var ss = sheet.getParent();
  var folder = getOrCreateFolder();
  Logger.log("Folder Name: " + folder.getName());
  Logger.log("Folder URL: " + folder.getUrl());
  Logger.log("Spreadsheet Name: " + ss.getName());
  Logger.log("Spreadsheet URL: " + ss.getUrl());
  Logger.log("Sheet Name: " + sheet.getName());
  return {
    folderId: folder.getId(),
    folderUrl: folder.getUrl(),
    spreadsheetId: ss.getId(),
    spreadsheetUrl: ss.getUrl(),
    sheetName: sheet.getName()
  };
}

/**
 * Main submission handler called securely via google.script.run.
 * Validates inputs, acquires LockService, prevents duplicates, and appends
 * a new anonymous row to "Feedback Responses".
 *
 * @param {Object} payload
 * @return {Object} { success: boolean, submissionId?: string, error?: string, fieldErrors?: Object }
 */
function submitFeedback(payload) {
  var validation = validatePayload(payload);
  if (!validation.valid) {
    return {
      success: false,
      error: "من فضلك راجع الحقول المطلوبة وحاول تاني.",
      fieldErrors: validation.fieldErrors
    };
  }

  var data = validation.cleanData;
  var lock = LockService.getScriptLock();

  if (!lock.tryLock(CONFIG.LOCK_TIMEOUT_MS)) {
    return {
      success: false,
      error: "النظام مشغول حاليًا باستقبال ردود أخرى. انتظر ثواني واضغط إرسال تاني."
    };
  }

  try {
    var cache = CacheService.getScriptCache();

    // 1. Prevent duplicate submissions by client requestId
    if (data.requestId) {
      var existingByReq = cache.get("req:" + data.requestId);
      if (existingByReq) {
        return {
          success: true,
          submissionId: existingByReq,
          duplicatePrevented: true
        };
      }
    }

    // 2. Prevent accidental rapid identical double-submits by content fingerprint
    var fingerprintKey = "fp:" + computeFingerprint(data);
    var existingByFp = cache.get(fingerprintKey);
    if (existingByFp) {
      return {
        success: true,
        submissionId: existingByFp,
        duplicatePrevented: true
      };
    }

    var sheet = getOrCreateFeedbackSheet();
    var now = new Date();
    var submissionId = generateSubmissionId(now);
    var dateStr = Utilities.formatDate(now, CONFIG.TIMEZONE, "yyyy-MM-dd");
    var timeStr = Utilities.formatDate(now, CONFIG.TIMEZONE, "HH:mm:ss");

    var rowValues = [
      submissionId,
      dateStr,
      timeStr,
      sanitizeCellText(data.courseName),
      sanitizeCellText(data.courseDuration),
      sanitizeCellText(data.positiveFeedback),
      sanitizeCellText(data.negativeFeedback),
      sanitizeCellText(data.suggestedImprovements),
      data.satisfactionRating,
      sanitizeCellText(data.additionalComments)
    ];

    // Append strictly after last row (never overwrite previous responses)
    var nextRow = Math.max(sheet.getLastRow() + 1, 2);
    var rowRange = sheet.getRange(nextRow, 1, 1, CONFIG.HEADERS.length);

    // Ensure text formatting preserves Arabic, leading characters, and line breaks
    sheet.getRange(nextRow, 1).setNumberFormat("@");
    sheet.getRange(nextRow, 2).setNumberFormat("yyyy-mm-dd");
    sheet.getRange(nextRow, 3).setNumberFormat("HH:mm:ss");
    sheet.getRange(nextRow, 4, 1, 5).setNumberFormat("@");
    sheet.getRange(nextRow, 9).setNumberFormat("0");
    sheet.getRange(nextRow, 10).setNumberFormat("@");

    rowRange.setValues([rowValues]);
    formatResponseRow(sheet, nextRow);
    SpreadsheetApp.flush();

    // Record idempotency tokens in cache
    if (data.requestId) {
      cache.put("req:" + data.requestId, submissionId, CONFIG.DUPLICATE_CACHE_SECONDS);
    }
    cache.put(fingerprintKey, submissionId, 120);

    return {
      success: true,
      submissionId: submissionId
    };
  } catch (err) {
    Logger.log("submitFeedback error: " + err.stack || err.message);
    return {
      success: false,
      error: "حصلت مشكلة مؤقتة أثناء حفظ تقييمك. إجاباتك لسه موجودة — حاول تبعتها تاني."
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Validates and normalizes incoming feedback data.
 * Explicitly accepts ONLY anonymous course feedback fields.
 */
function validatePayload(payload) {
  var fieldErrors = {};

  if (!payload || typeof payload !== "object") {
    return {
      valid: false,
      fieldErrors: { courseName: "بيانات النموذج غير صالحة." }
    };
  }

  var courseName = normalizeMultiline(payload.courseName).trim();
  var courseDuration = normalizeMultiline(payload.courseDuration).trim();
  var positiveFeedback = normalizeMultiline(payload.positiveFeedback).trim();
  var negativeFeedback = normalizeMultiline(payload.negativeFeedback).trim();
  var suggestedImprovements = normalizeMultiline(payload.suggestedImprovements).trim();
  var additionalComments = normalizeMultiline(payload.additionalComments).trim();
  var ratingNum = Number(payload.satisfactionRating);
  var requestId = typeof payload.requestId === "string"
    ? payload.requestId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64)
    : "";

  if (!courseName) {
    fieldErrors.courseName = "من فضلك اختار اسم الكورس.";
  } else if (courseName.length > CONFIG.MAX_COURSE_NAME_LENGTH) {
    fieldErrors.courseName = "اسم الكورس أطول من الحد المسموح.";
  }

  if (!courseDuration || CONFIG.ALLOWED_DURATIONS.indexOf(courseDuration) === -1) {
    fieldErrors.courseDuration = "من فضلك اختار مدة حضور الكورس من الاختيارات المتاحة.";
  }

  if (!positiveFeedback) {
    fieldErrors.positiveFeedback = "من فضلك اكتب أكتر حاجة عجبتك في الكورس لحد دلوقتي.";
  } else if (positiveFeedback.length > CONFIG.MAX_TEXT_LENGTH) {
    fieldErrors.positiveFeedback = "النص أطول من الحد المسموح (" + CONFIG.MAX_TEXT_LENGTH + " حرف).";
  }

  if (!negativeFeedback) {
    fieldErrors.negativeFeedback = "من فضلك شاركنا الحاجات اللي حاسس إنها محتاجة تتحسن.";
  } else if (negativeFeedback.length > CONFIG.MAX_TEXT_LENGTH) {
    fieldErrors.negativeFeedback = "النص أطول من الحد المسموح (" + CONFIG.MAX_TEXT_LENGTH + " حرف).";
  }

  if (!suggestedImprovements) {
    fieldErrors.suggestedImprovements = "من فضلك اكتب اقتراحك لتطوير الكورس.";
  } else if (suggestedImprovements.length > CONFIG.MAX_TEXT_LENGTH) {
    fieldErrors.suggestedImprovements = "النص أطول من الحد المسموح (" + CONFIG.MAX_TEXT_LENGTH + " حرف).";
  }

  if (!isValidRating(ratingNum)) {
    fieldErrors.satisfactionRating = "من فضلك اختار تقييمك العام من 1 إلى 5.";
  }

  if (additionalComments.length > CONFIG.MAX_TEXT_LENGTH) {
    fieldErrors.additionalComments = "النص أطول من الحد المسموح (" + CONFIG.MAX_TEXT_LENGTH + " حرف).";
  }

  var hasErrors = Object.keys(fieldErrors).length > 0;
  return {
    valid: !hasErrors,
    fieldErrors: fieldErrors,
    cleanData: {
      requestId: requestId,
      courseName: courseName,
      courseDuration: courseDuration,
      positiveFeedback: positiveFeedback,
      negativeFeedback: negativeFeedback,
      suggestedImprovements: suggestedImprovements,
      satisfactionRating: ratingNum,
      additionalComments: additionalComments
    }
  };
}

/**
 * Finds or creates the dedicated Google Drive folder "Course Feedback System".
 */
function getOrCreateFolder() {
  var props = PropertiesService.getScriptProperties();
  var savedFolderId = props.getProperty("FOLDER_ID") || CONFIG.DEFAULT_FOLDER_ID;

  if (savedFolderId) {
    try {
      var existingById = DriveApp.getFolderById(savedFolderId);
      if (existingById && !existingById.isTrashed()) {
        props.setProperty("FOLDER_ID", existingById.getId());
        return existingById;
      }
    } catch (_ignored) {
      // Fall through to search by name
    }
  }

  var folders = DriveApp.getFoldersByName(CONFIG.FOLDER_NAME);
  while (folders.hasNext()) {
    var folder = folders.next();
    if (!folder.isTrashed()) {
      props.setProperty("FOLDER_ID", folder.getId());
      return folder;
    }
  }

  var createdFolder = DriveApp.createFolder(CONFIG.FOLDER_NAME);
  props.setProperty("FOLDER_ID", createdFolder.getId());
  return createdFolder;
}

/**
 * Finds or creates the Spreadsheet inside "Course Feedback System"
 * and ensures the "Feedback Responses" sheet is formatted and ready.
 */
function getOrCreateFeedbackSheet() {
  var props = PropertiesService.getScriptProperties();
  var ss = null;

  // 1. Try stored or configured Spreadsheet ID
  var savedSpreadsheetId = props.getProperty("SPREADSHEET_ID") || CONFIG.DEFAULT_SPREADSHEET_ID;
  if (savedSpreadsheetId) {
    try {
      var file = DriveApp.getFileById(savedSpreadsheetId);
      if (file && !file.isTrashed()) {
        ss = SpreadsheetApp.openById(savedSpreadsheetId);
      }
    } catch (_ignored) {
      ss = null;
    }
  }

  // 2. Search inside the "Course Feedback System" folder
  var folder = getOrCreateFolder();
  if (!ss) {
    var files = folder.getFilesByName(CONFIG.SPREADSHEET_NAME);
    while (files.hasNext()) {
      var candidate = files.next();
      if (!candidate.isTrashed() && candidate.getMimeType() === MimeType.GOOGLE_SHEETS) {
        ss = SpreadsheetApp.openById(candidate.getId());
        break;
      }
    }
  }

  // 3. Create new Spreadsheet inside the folder automatically if not found
  if (!ss) {
    ss = SpreadsheetApp.create(CONFIG.SPREADSHEET_NAME);
    ss.setSpreadsheetTimeZone(CONFIG.TIMEZONE);
    var newFile = DriveApp.getFileById(ss.getId());
    newFile.moveTo(folder);
  }

  props.setProperty("SPREADSHEET_ID", ss.getId());

  // 4. Get or create the "Feedback Responses" tab
  var sheet = ss.getSheetByName(CONFIG.SHEET_NAME);
  if (!sheet) {
    var firstSheet = ss.getSheets()[0];
    if (firstSheet && firstSheet.getLastRow() === 0 && firstSheet.getName() !== CONFIG.SHEET_NAME) {
      firstSheet.setName(CONFIG.SHEET_NAME);
      sheet = firstSheet;
    } else {
      sheet = ss.insertSheet(CONFIG.SHEET_NAME);
    }
  }

  // 5. Apply headers and admin formatting if uninitialized
  ensureSheetStructure(sheet);
  return sheet;
}

/**
 * Initializes headers, frozen row, filters, column widths, text wrapping,
 * date/time formats, data validation, and conditional formatting.
 */
function ensureSheetStructure(sheet) {
  var numCols = CONFIG.HEADERS.length;
  var currentHeaders = sheet.getRange(1, 1, 1, numCols).getValues()[0];
  var needsSetup = false;

  for (var i = 0; i < numCols; i++) {
    if (String(currentHeaders[i]).trim() !== CONFIG.HEADERS[i]) {
      needsSetup = true;
      break;
    }
  }

  if (needsSetup) {
    var headerRange = sheet.getRange(1, 1, 1, numCols);
    headerRange.setValues([CONFIG.HEADERS]);
    headerRange
      .setBackground("#0F766E")
      .setFontColor("#FFFFFF")
      .setFontWeight("bold")
      .setFontFamily("Cairo")
      .setFontSize(11)
      .setHorizontalAlignment("center")
      .setVerticalAlignment("middle")
      .setWrapStrategy(SpreadsheetApp.WrapStrategy.WRAP);

    sheet.setRowHeight(1, 40);
    sheet.setFrozenRows(1);

    // Column widths
    for (var col = 0; col < CONFIG.COLUMN_WIDTHS.length; col++) {
      sheet.setColumnWidth(col + 1, CONFIG.COLUMN_WIDTHS[col]);
    }

    // Ensure at least 1000 rows exist for formatting rules
    if (sheet.getMaxRows() < 1000) {
      sheet.insertRowsAfter(sheet.getMaxRows(), 1000 - sheet.getMaxRows());
    }

    // Wrap text and set formats across data region
    var dataRows = sheet.getMaxRows() - 1;
    sheet.getRange(2, 1, dataRows, numCols)
      .setFontFamily("Cairo")
      .setFontSize(10)
      .setVerticalAlignment("top")
      .setWrapStrategy(SpreadsheetApp.WrapStrategy.WRAP);

    sheet.getRange(2, 1, dataRows, 3).setHorizontalAlignment("center");
    sheet.getRange(2, 2, dataRows, 1).setNumberFormat("yyyy-mm-dd");
    sheet.getRange(2, 3, dataRows, 1).setNumberFormat("HH:mm:ss");
    sheet.getRange(2, 5, dataRows, 1).setHorizontalAlignment("center");
    sheet.getRange(2, 9, dataRows, 1)
      .setHorizontalAlignment("center")
      .setNumberFormat("0")
      .setFontWeight("bold");

    // Basic filter on header row
    if (!sheet.getFilter()) {
      sheet.getRange(1, 1, 1, numCols).createFilter();
    }

    // Data validation for Satisfaction Rating (1-5) and Course Duration
    var ratingValidation = SpreadsheetApp.newDataValidation()
      .requireNumberBetween(1, 5)
      .setAllowInvalid(false)
      .setHelpText("Satisfaction Rating must be an integer between 1 and 5.")
      .build();
    sheet.getRange(2, 9, dataRows, 1).setDataValidation(ratingValidation);

    var durationValidation = SpreadsheetApp.newDataValidation()
      .requireValueInList(CONFIG.ALLOWED_DURATIONS, true)
      .setAllowInvalid(false)
      .build();
    sheet.getRange(2, 5, dataRows, 1).setDataValidation(durationValidation);

    // Conditional formatting for Satisfaction Rating (Column I)
    applyRatingConditionalFormatting(sheet, dataRows);
  }
}

/**
 * Applies color-coded conditional formatting rules to Satisfaction Rating (1-5).
 */
function applyRatingConditionalFormatting(sheet, dataRows) {
  var ratingRange = sheet.getRange(2, 9, dataRows, 1);

  var palette = [
    { value: 1, bg: "#FEE2E2", fg: "#991B1B" },
    { value: 2, bg: "#FFEDD5", fg: "#9A3412" },
    { value: 3, bg: "#FEF3C7", fg: "#92400E" },
    { value: 4, bg: "#CCFBF1", fg: "#115E59" },
    { value: 5, bg: "#D1FAE5", fg: "#065F46" }
  ];

  var rules = [];
  for (var i = 0; i < palette.length; i++) {
    var rule = SpreadsheetApp.newConditionalFormatRule()
      .whenNumberEqualTo(palette[i].value)
      .setBackground(palette[i].bg)
      .setFontColor(palette[i].fg)
      .setBold(true)
      .setRanges([ratingRange])
      .build();
    rules.push(rule);
  }

  sheet.setConditionalFormatRules(rules);
}

/**
 * Formats each newly appended response row for readability.
 */
function formatResponseRow(sheet, rowIndex) {
  var numCols = CONFIG.HEADERS.length;
  var rowRange = sheet.getRange(rowIndex, 1, 1, numCols);

  rowRange
    .setFontFamily("Cairo")
    .setFontSize(10)
    .setVerticalAlignment("top")
    .setWrapStrategy(SpreadsheetApp.WrapStrategy.WRAP);

  // Subtle zebra shading for non-rating cells
  var rowBg = rowIndex % 2 === 0 ? "#FFFFFF" : "#F8FAFC";
  sheet.getRange(rowIndex, 1, 1, 8).setBackground(rowBg);
  sheet.getRange(rowIndex, 10, 1, 1).setBackground(rowBg);

  sheet.getRange(rowIndex, 1, 1, 3).setHorizontalAlignment("center");
  sheet.getRange(rowIndex, 4, 1, 1).setHorizontalAlignment("right");
  sheet.getRange(rowIndex, 5, 1, 1).setHorizontalAlignment("center");
  sheet.getRange(rowIndex, 6, 1, 3).setHorizontalAlignment("right");
  sheet.getRange(rowIndex, 9, 1, 1).setHorizontalAlignment("center").setFontWeight("bold");
  sheet.getRange(rowIndex, 10, 1, 1).setHorizontalAlignment("right");

  // Clean subtle bottom border
  rowRange.setBorder(null, null, true, null, null, null, "#E2E8F0", SpreadsheetApp.BorderStyle.SOLID);
}

/**
 * Generates a unique, human-readable anonymous Submission ID (e.g. FB-20261204-A7K9M2).
 */
function generateSubmissionId(dateObj) {
  var datePart = Utilities.formatDate(dateObj, CONFIG.TIMEZONE, "yyyyMMdd");
  var uuidPart = Utilities.getUuid().replace(/-/g, "").toUpperCase().slice(0, 6);
  return "FB-" + datePart + "-" + uuidPart;
}

/**
 * Normalizes line breaks while keeping full multiline Arabic content intact.
 */
function normalizeMultiline(value) {
  if (value === null || typeof value === "undefined") return "";
  return String(value).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

/**
 * Guards against Google Sheets formula injection while preserving Arabic text.
 */
function sanitizeCellText(text) {
  if (!text) return "";
  if (/^[=+\-@]/.test(text)) {
    return "'" + text;
  }
  return text;
}

/**
 * Validates that rating is an integer from 1 to 5.
 */
function isValidRating(num) {
  return typeof num === "number" && isFinite(num) && Math.floor(num) === num && num >= 1 && num <= 5;
}

/**
 * Computes a short SHA-256 fingerprint for duplicate submission protection.
 */
function computeFingerprint(data) {
  var raw = [
    data.courseName,
    data.courseDuration,
    data.positiveFeedback,
    data.negativeFeedback,
    data.suggestedImprovements,
    String(data.satisfactionRating),
    data.additionalComments
  ].join("||");

  var digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    raw,
    Utilities.Charset.UTF_8
  );

  var hex = [];
  for (var i = 0; i < digest.length; i++) {
    var b = (digest[i] + 256) % 256;
    hex.push((b < 16 ? "0" : "") + b.toString(16));
  }
  return hex.join("").slice(0, 32);
}

/**
 * Helper to build a UTF-8 JSON ContentService response for doPost.
 */
function createJsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
